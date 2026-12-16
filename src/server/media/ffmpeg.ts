import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError, unprocessable } from '../http/errors';

const execFileAsync = promisify(execFile);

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

export function transcodeToMp3(
  inputPath: string,
  outputPath: string,
  maxDurationSeconds: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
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
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );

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
    }, 120_000);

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
      finish(
        new AppError(
          422,
          'MEDIA_PROCESSING_FAILED',
          'The audio could not be converted.',
        ),
      );
    });
  });
}
