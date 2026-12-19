import { Readable } from 'node:stream';

export const DISCORD_SAMPLE_RATE = 48_000;
export const DISCORD_CHANNELS = 2;
export const DISCORD_FRAME_SAMPLES = 960; // 20 ms at 48 kHz
export const DISCORD_FRAME_BYTES =
  DISCORD_FRAME_SAMPLES * DISCORD_CHANNELS * 2; // s16le stereo = 3840 bytes

const SAMPLE_COUNT = DISCORD_FRAME_SAMPLES * DISCORD_CHANNELS;
const MAX_BUFFER_BYTES = 192_000; // ~1 second of decoded PCM per voice
const LOW_WATER_BYTES = 64_000;

export interface VoiceSource {
  /** Raw 48 kHz stereo s16le PCM bytes. */
  stream: Readable;
  stop: () => void;
}

export type AddVoiceResult =
  | { ok: true }
  | { ok: false; reason: 'full' };

interface VoiceState {
  soundId: string;
  source: VoiceSource;
  chunks: Buffer[];
  headIndex: number;
  headOffset: number;
  bufferedBytes: number;
  ended: boolean;
  finished: boolean;
  paused: boolean;
  onData: (chunk: Buffer) => void;
  onEnd: () => void;
  onError: () => void;
  onClose: () => void;
}

/**
 * Mixes any number of raw 48 kHz stereo s16le PCM streams into a single PCM
 * stream at unity gain. Voices are keyed by soundId: replaying the same sound
 * replaces/restarts it, while different sounds overlap.
 */
export class PcmMixer {
  private readonly voices = new Map<string, VoiceState>();
  private readonly accumulator = new Int32Array(SAMPLE_COUNT);

  constructor(private readonly maxVoices: number) {}

  get activeVoices(): number {
    return this.voices.size;
  }

  hasCapacityFor(soundId: string): boolean {
    return this.voices.has(soundId) || this.voices.size < this.maxVoices;
  }

  addVoice(soundId: string, source: VoiceSource): AddVoiceResult {
    const existing = this.voices.get(soundId);
    if (!existing && this.voices.size >= this.maxVoices) {
      return { ok: false, reason: 'full' };
    }

    if (existing) {
      this.disposeVoice(existing);
      this.voices.delete(soundId);
    }

    const voice: VoiceState = {
      soundId,
      source,
      chunks: [],
      headIndex: 0,
      headOffset: 0,
      bufferedBytes: 0,
      ended: false,
      finished: false,
      paused: false,
      onData: () => undefined,
      onEnd: () => undefined,
      onError: () => undefined,
      onClose: () => undefined,
    };

    voice.onData = (chunk: Buffer) => {
      if (voice.finished) return;
      if (chunk.length > 0) {
        voice.chunks.push(chunk);
        voice.bufferedBytes += chunk.length;
      }
      if (!voice.paused && voice.bufferedBytes >= MAX_BUFFER_BYTES) {
        voice.paused = true;
        voice.source.stream.pause();
      }
    };
    const markEnded = (): void => {
      voice.ended = true;
    };
    voice.onEnd = markEnded;
    voice.onError = markEnded;
    voice.onClose = markEnded;
    if (source.stream.readableEnded || source.stream.destroyed) {
      voice.ended = true;
    }

    source.stream.on('data', voice.onData);
    source.stream.once('end', voice.onEnd);
    source.stream.once('error', voice.onError);
    source.stream.once('close', voice.onClose);

    this.voices.set(soundId, voice);
    return { ok: true };
  }

  removeVoice(soundId: string): boolean {
    const voice = this.voices.get(soundId);
    if (!voice) return false;
    this.disposeVoice(voice);
    this.voices.delete(soundId);
    return true;
  }

  clear(): void {
    for (const voice of this.voices.values()) this.disposeVoice(voice);
    this.voices.clear();
  }

  createStream(): MixerStream {
    return new MixerStream(this);
  }

  /**
   * Produces the next 20 ms mixed frame, or null when no voices remain.
   * A voice that has not delivered a full frame yet contributes silence for
   * that frame rather than stalling the Discord audio clock.
   */
  produceFrame(): Buffer | null {
    if (this.voices.size === 0) return null;

    const accumulator = this.accumulator;
    accumulator.fill(0);
    let outputNeeded = false;

    for (const voice of Array.from(this.voices.values())) {
      if (voice.finished) {
        this.voices.delete(voice.soundId);
        continue;
      }

      let frameData: Buffer | null = null;

      if (voice.bufferedBytes >= DISCORD_FRAME_BYTES) {
        frameData = this.consumeBytes(voice, DISCORD_FRAME_BYTES);
        outputNeeded = true;
      } else if (voice.ended) {
        const remaining = voice.bufferedBytes;
        if (remaining > 0) {
          const partial = this.consumeBytes(voice, remaining);
          frameData = Buffer.alloc(DISCORD_FRAME_BYTES);
          partial.copy(frameData);
          outputNeeded = true;
        }
        this.disposeVoice(voice);
        this.voices.delete(voice.soundId);
      } else {
        // The decoder is still warming up; keep the stream alive with silence.
        outputNeeded = true;
      }

      if (frameData) {
        for (let offset = 0; offset < frameData.length; offset += 2) {
          const index = offset >> 1;
          accumulator[index] =
            (accumulator[index] ?? 0) + frameData.readInt16LE(offset);
        }
      }
    }

    if (!outputNeeded) return null;

    const output = Buffer.allocUnsafe(DISCORD_FRAME_BYTES);
    for (let index = 0; index < SAMPLE_COUNT; index += 1) {
      let sample = accumulator[index] ?? 0;
      if (sample > 32_767) sample = 32_767;
      else if (sample < -32_768) sample = -32_768;
      output.writeInt16LE(sample, index * 2);
    }

    return output;
  }

  private consumeBytes(voice: VoiceState, count: number): Buffer {
    const output = Buffer.allocUnsafe(count);
    let written = 0;

    while (written < count) {
      const chunk = voice.chunks[voice.headIndex];
      if (!chunk) break;

      const available = chunk.length - voice.headOffset;
      const take = Math.min(available, count - written);
      chunk.copy(output, written, voice.headOffset, voice.headOffset + take);
      written += take;
      voice.headOffset += take;
      voice.bufferedBytes -= take;

      if (voice.headOffset >= chunk.length) {
        voice.headIndex += 1;
        voice.headOffset = 0;
      }
    }

    if (voice.headIndex >= 64) {
      voice.chunks = voice.chunks.slice(voice.headIndex);
      voice.headIndex = 0;
    }
    if (voice.bufferedBytes === 0) {
      voice.chunks = [];
      voice.headIndex = 0;
      voice.headOffset = 0;
    }

    if (
      voice.paused &&
      voice.bufferedBytes <= LOW_WATER_BYTES &&
      !voice.ended &&
      !voice.finished
    ) {
      voice.paused = false;
      voice.source.stream.resume();
    }

    return output;
  }

  private disposeVoice(voice: VoiceState): void {
    if (voice.finished) return;
    voice.finished = true;
    voice.source.stream.off('data', voice.onData);
    voice.source.stream.off('end', voice.onEnd);
    voice.source.stream.off('error', voice.onError);
    voice.source.stream.off('close', voice.onClose);
    voice.chunks = [];
    voice.bufferedBytes = 0;
    try {
      voice.source.stop();
    } catch {
      // Ignore cleanup errors from an already-closed source.
    }
  }
}

export class MixerStream extends Readable {
  private finished = false;

  constructor(private readonly mixer: PcmMixer) {
    super({ highWaterMark: DISCORD_FRAME_BYTES * 4 });
  }

  get isFinished(): boolean {
    return this.finished;
  }

  override _read(): void {
    if (this.finished || this.destroyed) return;

    while (true) {
      const frame = this.mixer.produceFrame();
      if (!frame) {
        this.finished = true;
        this.push(null);
        return;
      }
      if (!this.push(frame)) return;
    }
  }

  override _destroy(
    error: Error | null,
    callback: (error?: Error | null) => void,
  ): void {
    this.finished = true;
    callback(error);
  }
}
