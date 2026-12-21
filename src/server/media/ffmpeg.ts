import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError, unprocessable } from '../http/errors';
import type { ClipSegment } from '../../shared/types';

const execFileAsync = promisify(execFile);

const FFMPEG_TIMEOUT_MS = 120_000;
const WAVEFORM_SAMPLE_RATE = 8_000;

interface FfprobeStream {
  codec_type?: string;
  duration?: string;
}

interface FfprobeResult {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
  };
}

export interface ProbeResult {
  durationSeconds: number;
}

export async function probeMedia(filePath: string): Promise<ProbeResult> {
  let stdout: string;

  try {
    const result = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-show_entries',
        'stream=codec_type,duration:format=duration',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 },
    );
    stdout = result.stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AppError(500, 'MEDIA_TOOL_MISSING', 'ffprobe is not installed.');
    }
    throw unprocessable('Could not read the uploaded media file.', 'INVALID_MEDIA');
  }

  let parsed: FfprobeResult;
  try {
    parsed = JSON.parse(stdout) as FfprobeResult;
  } catch {
    throw unprocessable('Could not read the uploaded media file.', 'INVALID_MEDIA');
  }

  const audioStreams = (parsed.streams ?? []).filter(
    (stream) => stream.codec_type === 'audio',
  );

  if (audioStreams.length === 0) {
    throw unprocessable('The file has no audio track.', 'NO_AUDIO');
  }

  const durationCandidates = [
    parsed.format?.duration,
    ...audioStreams.map((stream) => stream.duration),
  ]
    .map((value) => (value ? Number.parseFloat(value) : Number.NaN))
    .filter((value) => Number.isFinite(value) && value > 0);

  if (durationCandidates.length === 0) {
    throw unprocessable('Could not determine the audio duration.', 'UNKNOWN_DURATION');
  }

  return {
    durationSeconds: Math.max(...durationCandidates),
  };
}

function runFfmpeg(args: string[], failureMessage = 'The audio could not be converted.'): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });

    let stderr = '';
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };

    timeout = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new AppError(422, 'PROCESSING_TIMEOUT', 'Media processing timed out.'));
    }, FFMPEG_TIMEOUT_MS);

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_000) {
        stderr += chunk.toString('utf8').slice(0, 16_000 - stderr.length);
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(new AppError(500, 'MEDIA_TOOL_MISSING', 'ffmpeg is not installed.'));
        return;
      }
      finish(new AppError(500, 'MEDIA_PROCESSING_FAILED', 'Media processing failed.'));
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      console.error('ffmpeg failed:', stderr);
      finish(new AppError(422, 'MEDIA_PROCESSING_FAILED', failureMessage));
    });
  });
}

export function transcodeToMp3(
  inputPath: string,
  outputPath: string,
  maxDurationSeconds: number,
): Promise<void> {
  return runFfmpeg([
    '-hide_banner',
    '-nostdin',
    '-y',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-i',
    inputPath,
    '-map',
    '0:a:0',
    '-vn',
    '-map_metadata',
    '-1',
    '-t',
    String(maxDurationSeconds),
    '-ac',
    '2',
    '-ar',
    '48000',
    '-af',
    'loudnorm=I=-16:TP=-1.5:LRA=11',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '160k',
    '-f',
    'mp3',
    outputPath,
  ]);
}

/**
 * Cuts one or more sections out of an already-normalized MP3 and joins the
 * kept sections in order. Re-encoding keeps the cuts frame-accurate; no extra
 * loudness pass is applied so the saved clip matches the preview the user heard.
 */
export function clipMp3Segments(
  inputPath: string,
  outputPath: string,
  segments: ClipSegment[],
): Promise<void> {
  const filters = segments.map(
    (segment, index) =>
      `[0:a]atrim=start=${segment.startSeconds}:end=${segment.endSeconds},asetpts=PTS-STARTPTS[a${index}]`,
  );
  const labels = segments.map((_, index) => `[a${index}]`).join('');
  const filterComplex = `${filters.join(';')};${labels}concat=n=${segments.length}:v=0:a=1[out]`;

  return runFfmpeg([
    '-hide_banner',
    '-nostdin',
    '-y',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-i',
    inputPath,
    '-filter_complex',
    filterComplex,
    '-map',
    '[out]',
    '-vn',
    '-map_metadata',
    '-1',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '160k',
    '-f',
    'mp3',
    outputPath,
  ]);
}

function computePeaks(buffer: Buffer, buckets: number): number[] {
  const sampleCount = Math.floor(buffer.length / 2);
  if (sampleCount === 0 || buckets <= 0) return [];

  const bucketSize = Math.max(1, Math.ceil(sampleCount / buckets));
  const peaks: number[] = [];

  for (let start = 0; start < sampleCount; start += bucketSize) {
    const end = Math.min(sampleCount, start + bucketSize);
    let max = 0;

    for (let index = start; index < end; index += 1) {
      const sample = Math.abs(buffer.readInt16LE(index * 2)) / 32768;
      if (sample > max) max = sample;
    }

    peaks.push(Math.round(max * 1000) / 1000);
  }

  return peaks;
}

/**
 * Decodes the draft to mono 8 kHz PCM and returns normalized peak levels for a
 * compact waveform. This stays on the server so the browser never has to hold
 * a full decoded audio buffer in memory.
 */
export function extractWaveform(
  inputPath: string,
  buckets: number,
  maxDurationSeconds: number,
): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-i',
        inputPath,
        '-map',
        '0:a:0',
        '-vn',
        '-t',
        String(maxDurationSeconds),
        '-ac',
        '1',
        '-ar',
        String(WAVEFORM_SAMPLE_RATE),
        '-f',
        's16le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let stderr = '';
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;

    const maxBytes = WAVEFORM_SAMPLE_RATE * 2 * maxDurationSeconds + 1024;

    const finish = (error?: Error, peaks?: number[]): void => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (error) reject(error);
      else resolve(peaks ?? []);
    };

    timeout = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new AppError(422, 'PROCESSING_TIMEOUT', 'Media processing timed out.'));
    }, FFMPEG_TIMEOUT_MS);

    child.stdout?.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        child.kill('SIGKILL');
        finish(new AppError(500, 'MEDIA_PROCESSING_FAILED', 'Could not read the audio levels.'));
        return;
      }
      chunks.push(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_000) {
        stderr += chunk.toString('utf8').slice(0, 16_000 - stderr.length);
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(new AppError(500, 'MEDIA_TOOL_MISSING', 'ffmpeg is not installed.'));
        return;
      }
      finish(new AppError(500, 'MEDIA_PROCESSING_FAILED', 'Media processing failed.'));
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish(undefined, computePeaks(Buffer.concat(chunks), buckets));
        return;
      }
      console.error('ffmpeg waveform extraction failed:', stderr);
      finish(new AppError(422, 'MEDIA_PROCESSING_FAILED', 'Could not read the audio levels.'));
    });
  });
}
