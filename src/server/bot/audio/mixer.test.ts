import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  DISCORD_FRAME_BYTES,
  PcmMixer,
  type VoiceSource,
} from './mixer';

function makeFilledFrame(sampleValue: number): Buffer {
  const frame = Buffer.alloc(DISCORD_FRAME_BYTES);
  for (let offset = 0; offset < frame.length; offset += 2) {
    frame.writeInt16LE(sampleValue, offset);
  }
  return frame;
}

function makeVoice(chunks: Buffer[]): {
  source: VoiceSource;
  wasStopped: () => boolean;
} {
  const passThrough = new PassThrough();
  let stopped = false;
  const source: VoiceSource = {
    stream: passThrough,
    stop: () => {
      stopped = true;
      passThrough.destroy();
    },
  };
  for (const chunk of chunks) passThrough.write(chunk);
  passThrough.end();
  return { source, wasStopped: () => stopped };
}

function flushEvents(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function collectFrames(mixer: PcmMixer): Promise<Buffer[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of mixer.createStream()) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  const all = Buffer.concat(chunks);
  const frames: Buffer[] = [];
  for (let offset = 0; offset + DISCORD_FRAME_BYTES <= all.length; offset += DISCORD_FRAME_BYTES) {
    frames.push(all.subarray(offset, offset + DISCORD_FRAME_BYTES));
  }
  return frames;
}

describe('PcmMixer', () => {
  it('mixes different sounds simultaneously, clamping overflow', async () => {
    const mixer = new PcmMixer(4);
    const first = makeVoice([makeFilledFrame(25_000)]);
    const second = makeVoice([makeFilledFrame(25_000)]);
    expect(mixer.addVoice('a', first.source)).toEqual({ ok: true });
    expect(mixer.addVoice('b', second.source)).toEqual({ ok: true });
    await flushEvents();

    const frames = await collectFrames(mixer);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toHaveLength(DISCORD_FRAME_BYTES);
    expect(frames[0]!.readInt16LE(0)).toBe(32_767);
    expect(frames[0]!.readInt16LE(frames[0]!.length - 2)).toBe(32_767);
  });

  it('clamps negative overflow as well', async () => {
    const mixer = new PcmMixer(4);
    const first = makeVoice([makeFilledFrame(-25_000)]);
    const second = makeVoice([makeFilledFrame(-25_000)]);
    mixer.addVoice('a', first.source);
    mixer.addVoice('b', second.source);
    await flushEvents();

    const frames = await collectFrames(mixer);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.readInt16LE(0)).toBe(-32_768);
  });

  it('restarts the same soundId instead of layering copies', async () => {
    const mixer = new PcmMixer(4);
    const first = makeVoice([makeFilledFrame(1_000)]);
    const second = makeVoice([makeFilledFrame(5_000)]);
    mixer.addVoice('same', first.source);
    await flushEvents();
    expect(first.wasStopped()).toBe(false);

    expect(mixer.addVoice('same', second.source)).toEqual({ ok: true });
    expect(first.wasStopped()).toBe(true);
    await flushEvents();

    const frames = await collectFrames(mixer);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.readInt16LE(0)).toBe(5_000);
  });

  it('mixes overlapping sounds when one restarts while another continues', async () => {
    const mixer = new PcmMixer(4);
    const longA = makeVoice([makeFilledFrame(1_000), makeFilledFrame(1_000)]);
    const longB = makeVoice([makeFilledFrame(2_000), makeFilledFrame(2_000)]);
    mixer.addVoice('a', longA.source);
    mixer.addVoice('b', longB.source);
    await flushEvents();

    // Replace A with a louder copy before consuming any frames.
    const restartedA = makeVoice([makeFilledFrame(4_000)]);
    mixer.addVoice('a', restartedA.source);
    await flushEvents();

    const frames = await collectFrames(mixer);
    expect(frames).toHaveLength(2);
    expect(frames[0]!.readInt16LE(0)).toBe(6_000);
    expect(frames[1]!.readInt16LE(0)).toBe(2_000);
  });

  it('pads a short final frame and then ends the stream', async () => {
    const mixer = new PcmMixer(4);
    const partial = Buffer.alloc(4);
    partial.writeInt16LE(1_234, 0);
    partial.writeInt16LE(-1_234, 2);
    const voice = makeVoice([partial]);
    mixer.addVoice('short', voice.source);
    await flushEvents();

    const frames = await collectFrames(mixer);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.readInt16LE(0)).toBe(1_234);
    expect(frames[0]!.readInt16LE(2)).toBe(-1_234);
    expect(frames[0]!.readInt16LE(4)).toBe(0);
    expect(frames[0]!.readInt16LE(DISCORD_FRAME_BYTES - 2)).toBe(0);
  });

  it('enforces the max voice cap while allowing a retrigger', () => {
    const mixer = new PcmMixer(1);
    const first = makeVoice([makeFilledFrame(100)]);
    const second = makeVoice([makeFilledFrame(200)]);
    const replacement = makeVoice([makeFilledFrame(300)]);

    expect(mixer.addVoice('a', first.source)).toEqual({ ok: true });
    expect(mixer.addVoice('b', second.source)).toEqual({
      ok: false,
      reason: 'full',
    });
    expect(mixer.addVoice('a', replacement.source)).toEqual({ ok: true });
    expect(mixer.activeVoices).toBe(1);
    expect(first.wasStopped()).toBe(true);
  });

  it('removeVoice and clear stop sources and drop active voices', () => {
    const mixer = new PcmMixer(4);
    const first = makeVoice([makeFilledFrame(100)]);
    const second = makeVoice([makeFilledFrame(200)]);
    mixer.addVoice('a', first.source);
    mixer.addVoice('b', second.source);

    expect(mixer.removeVoice('a')).toBe(true);
    expect(first.wasStopped()).toBe(true);
    expect(mixer.activeVoices).toBe(1);

    mixer.clear();
    expect(second.wasStopped()).toBe(true);
    expect(mixer.activeVoices).toBe(0);
    expect(mixer.produceFrame()).toBeNull();
  });
});
