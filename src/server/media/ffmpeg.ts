import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError, unprocessable } from '../http/errors';
import { EQ_BANDS, TARGET_LUFS, type ClipSegment } from '../../shared/types';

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

function runFfmpeg(args: string[], failureMessage = 'The audio could not be converted.'): Promise<string> {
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
      else resolve(stderr);
    };

    timeout = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new AppError(422, 'PROCESSING_TIMEOUT', 'Media processing timed out.'));
    }, FFMPEG_TIMEOUT_MS);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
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
): Promise<string> {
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
    `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11`,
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
 * Builds the filter chain that trims the kept sections, joins them in order,
 * and applies the frequency curve. The returned string has no output label, so
 * callers can append loudness/boost filters and label the result.
 */
function buildClipFilter(segments: ClipSegment[], eqGainsDb: number[]): string {
  const filters = segments.map(
    (segment, index) =>
      `[0:a]atrim=start=${segment.startSeconds}:end=${segment.endSeconds},asetpts=PTS-STARTPTS[a${index}]`,
  );
  const labels = segments.map((_, index) => `[a${index}]`).join('');
  const eqFilter = EQ_BANDS.map((band, index) => {
    const gainDb = eqGainsDb[index] ?? 0;
    return gainDb === 0
      ? ''
      : `,equalizer=f=${band.frequency}:width_type=q:width=${band.q}:g=${gainDb}`;
  }).join('');
  return `${filters.join(';')};${labels}concat=n=${segments.length}:v=0:a=1${eqFilter}`;
}

/**
 * Cuts one or more sections out of an already-normalized MP3 and joins the
 * kept sections in order. Re-encoding keeps the cuts frame-accurate; no extra
 * loudness pass is applied so the saved clip matches the preview the user
 * heard. The optional frequency curve shapes background noise and the optional
 * multiplier boosts quiet clips; a limiter guards against hard clipping.
 */
export function clipMp3Segments(
  inputPath: string,
  outputPath: string,
  segments: ClipSegment[],
  boostMultiplier = 1,
  eqGainsDb: number[] = [],
): Promise<string> {
  const clipFilter = buildClipFilter(segments, eqGainsDb);
  const needsLimiter =
    boostMultiplier > 1 || eqGainsDb.some((gainDb) => gainDb > 0);
  const boostFilter =
    (boostMultiplier !== 1 ? `,volume=${boostMultiplier}` : '') +
    (needsLimiter ? ',alimiter=limit=0.95:level=false:latency=true' : '');
  const filterComplex = `${clipFilter}${boostFilter}[out]`;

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

export interface ClipLoudness {
  lufs: number | null;
  truePeakDb: number | null;
}

interface LoudnormResult {
  input_i?: string;
  input_tp?: string;
}

function parseLoudnormJson(stderr: string): LoudnormResult | null {
  const marker = stderr.lastIndexOf('"input_i"');
  if (marker === -1) return null;

  const start = stderr.lastIndexOf('{', marker);
  const end = stderr.indexOf('}', marker);
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    return JSON.parse(stderr.slice(start, end + 1)) as LoudnormResult;
  } catch {
    return null;
  }
}

/**
 * Measures the integrated loudness (LUFS) of the selected sections after the
 * frequency curve is applied, without the boost multiplier. The client adds
 * the multiplier in dB (20 * log10) so it can update the readout live without
 * another server round trip.
 */
export async function measureClipLoudness(
  inputPath: string,
  segments: ClipSegment[],
  eqGainsDb: number[] = [],
): Promise<ClipLoudness> {
  const clipFilter = buildClipFilter(segments, eqGainsDb);
  const filterComplex = `${clipFilter},loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11:print_format=json[out]`;

  const stderr = await runFfmpeg(
    [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-loglevel',
      'info',
      '-protocol_whitelist',
      'file,pipe',
      '-i',
      inputPath,
      '-filter_complex',
      filterComplex,
      '-map',
      '[out]',
      '-f',
      'null',
      '-',
    ],
    'Could not measure the clip loudness.',
  );

  const parsed = parseLoudnormJson(stderr);
  if (!parsed) return { lufs: null, truePeakDb: null };

  const lufs = Number.parseFloat(parsed.input_i ?? '');
  const truePeakDb = Number.parseFloat(parsed.input_tp ?? '');
  return {
    lufs: Number.isFinite(lufs) ? Math.round(lufs * 10) / 10 : null,
    truePeakDb: Number.isFinite(truePeakDb) ? Math.round(truePeakDb * 10) / 10 : null,
  };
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
