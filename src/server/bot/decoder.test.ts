import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDecoderArgs, createPcmDecoder } from './audio/decoder';
import { makeTempDir } from '../test-utils';

function hasFfmpeg(): boolean {
  return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
}

function createWavFile(filePath: string): void {
  // 0.1 seconds of a 441 Hz sine wave: 22.05 kHz mono signed 16-bit PCM.
  const sampleRate = 22_050;
  const sampleCount = Math.round(sampleRate * 0.1);
  const dataBytes = sampleCount * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    const value = Math.round(
      Math.sin((2 * Math.PI * 441 * index) / sampleRate) * 12_000,
    );
    wav.writeInt16LE(value, 44 + index * 2);
  }
  fs.writeFileSync(filePath, wav);
}


describe('Discord PCM decoder arguments', () => {
  it('decodes to 48 kHz stereo signed 16-bit little-endian PCM', () => {
    const args = buildDecoderArgs('/data/sounds/test.mp3');
    expect(args.join(' ')).toContain('-f s16le');
    expect(args.join(' ')).toContain('-acodec pcm_s16le');
    expect(args.join(' ')).toContain('-ac 2');
    expect(args.join(' ')).toContain('-ar 48000');
    expect(args[args.length - 1]).toBe('pipe:1');
  });
});

describe.skipIf(!hasFfmpeg())('Discord PCM decoder with real ffmpeg', () => {
  it('decodes audio to non-silent 48 kHz stereo s16le PCM', async () => {
    const filePath = path.join(makeTempDir(), 'tone.wav');
    createWavFile(filePath);
    const decoder = createPcmDecoder(filePath);
    const chunks: Buffer[] = [];
    decoder.stream.on('data', (chunk: Buffer) => chunks.push(chunk));

    await new Promise<void>((resolve, reject) => {
      decoder.stream.once('end', resolve);
      decoder.stream.once('error', reject);
    });

    const pcm = Buffer.concat(chunks);
    // 0.1 s at 48 kHz stereo s16le is 19,200 bytes; allow for resampler edge frames.
    expect(pcm.length).toBeGreaterThan(16_000);
    expect(pcm.length).toBeLessThan(24_000);
    expect(pcm.length % 4).toBe(0);

    let nonZeroSamples = 0;
    for (let offset = 0; offset < pcm.length; offset += 2) {
      if (pcm.readInt16LE(offset) !== 0) nonZeroSamples += 1;
    }
    expect(nonZeroSamples).toBeGreaterThan(1_000);
  });
});
