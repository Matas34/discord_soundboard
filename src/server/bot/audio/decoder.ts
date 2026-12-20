import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';

export interface PcmDecoder {
  /** Raw 48 kHz stereo s16le PCM bytes. */
  stream: Readable;
  stop: () => void;
}

export interface DecoderLogger {
  warn: (meta: object, message: string) => void;
}

export function buildDecoderArgs(filePath: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-i',
    filePath,
    '-vn',
    '-map',
    '0:a:0',
    '-f',
    's16le',
    '-acodec',
    'pcm_s16le',
    '-ac',
    '2',
    '-ar',
    '48000',
    'pipe:1',
  ];
}

/**
 * Spawns ffmpeg to decode a normalized sound file into a stream of 48 kHz
 * stereo signed 16-bit little-endian PCM, which is what Discord expects.
 */
export function createPcmDecoder(
  filePath: string,
  logger?: DecoderLogger,
): PcmDecoder {
  const args = buildDecoderArgs(filePath);
  let child: ChildProcess;

  try {
    child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    logger?.warn({ err: error, filePath }, 'Could not spawn ffmpeg for Discord playback');
    throw error;
  }

  const stdout = child.stdout;
  if (!stdout) {
    child.kill('SIGKILL');
    throw new Error('ffmpeg did not expose a stdout stream.');
  }

  let stopped = false;
  let stderr = '';
  let spawnError: Error | null = null;

  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length >= 16_000) return;
    stderr += chunk.toString('utf8').slice(0, 16_000 - stderr.length);
  });

  child.on('error', (error: NodeJS.ErrnoException) => {
    spawnError = error;
    logger?.warn({ err: error, filePath }, 'ffmpeg decoder failed');
    stdout.destroy();
  });

  child.on('close', (code, signal) => {
    if (stopped || code === 0 || signal === 'SIGKILL') return;
    logger?.warn(
      { code, signal, filePath, stderr: stderr.trim().slice(0, 2000) },
      'ffmpeg decoder exited abnormally',
    );
  });

  const stop = (): void => {
    if (stopped) return;
    stopped = true;

    try {
      stdout.destroy();
    } catch {
      // Ignore cleanup errors.
    }

    try {
      if (spawnError === null && child.exitCode === null && !child.killed) {
        child.kill('SIGKILL');
      }
    } catch {
      // The process may already have exited.
    }
  };

  return { stream: stdout, stop };
}
