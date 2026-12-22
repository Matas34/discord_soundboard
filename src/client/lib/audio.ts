import { DEFAULT_VOLUME_POSITION, volumeToGain } from './volume';

class AudioEngine {
  private volume = volumeToGain(DEFAULT_VOLUME_POSITION);
  private active = new Map<string, HTMLAudioElement>();

  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    for (const audio of this.active.values()) audio.volume = this.volume;
  }

  getVolume(): number {
    return this.volume;
  }

  async play(soundId: string, version?: number): Promise<void> {
    // Re-triggering the same sound restarts it instead of layering copies.
    const existing = this.active.get(soundId);
    if (existing) {
      this.active.delete(soundId);
      existing.pause();
      existing.currentTime = 0;
      existing.removeAttribute('src');
      existing.load();
    }

    const query = version !== undefined ? `?v=${version}` : '';
    const audio = new Audio(`/api/sounds/${encodeURIComponent(soundId)}/audio${query}`);
    audio.preload = 'auto';
    audio.volume = this.volume;
    this.active.set(soundId, audio);

    const cleanup = (): void => {
      if (this.active.get(soundId) === audio) this.active.delete(soundId);
      audio.removeAttribute('src');
    };

    audio.addEventListener('ended', cleanup, { once: true });
    audio.addEventListener('error', cleanup, { once: true });

    try {
      await audio.play();
    } catch (error) {
      const superseded = this.active.get(soundId) !== audio;
      cleanup();
      // A newer play/restart interrupted this one; that is expected, not an error.
      if (superseded) return;
      throw error;
    }
  }
}

export const audioEngine = new AudioEngine();
