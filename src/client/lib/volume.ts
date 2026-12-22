export const DEFAULT_VOLUME_POSITION = 0.5;

export interface AudioPreferences {
  volume: number;
  muted: boolean;
}

const PREFS_KEY = 'soundboard-audio-prefs';
const LEGACY_VOLUME_KEY = 'soundboard-volume';

export function clampVolumePosition(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VOLUME_POSITION;
  return Math.min(1, Math.max(0, value));
}

/**
 * Maps the slider position to actual audio gain using a perceptual curve.
 * The top of the slider still reaches full volume, while the lower half has a
 * wider, quieter range so normal listening levels sit farther from the minimum.
 */
export function volumeToGain(position: number): number {
  const clamped = clampVolumePosition(position);
  return clamped * clamped;
}

/** Inverse of volumeToGain, used to migrate legacy linear volume values. */
export function gainToVolumePosition(gain: number): number {
  if (!Number.isFinite(gain)) return DEFAULT_VOLUME_POSITION;
  const clamped = Math.min(1, Math.max(0, gain));
  return Math.sqrt(clamped);
}

export function loadAudioPreferences(): AudioPreferences {
  try {
    const stored = localStorage.getItem(PREFS_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<AudioPreferences>;
      if (typeof parsed.volume === 'number') {
        return {
          volume: clampVolumePosition(parsed.volume),
          muted: parsed.muted === true,
        };
      }
    }

    const legacy = localStorage.getItem(LEGACY_VOLUME_KEY);
    if (legacy !== null) {
      const legacyGain = Number.parseFloat(legacy);
      if (Number.isFinite(legacyGain)) {
        return {
          volume: gainToVolumePosition(legacyGain),
          muted: false,
        };
      }
    }
  } catch {
    // Ignore unavailable or malformed storage and fall back to defaults.
  }

  return { volume: DEFAULT_VOLUME_POSITION, muted: false };
}

export function saveAudioPreferences(preferences: AudioPreferences): void {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        volume: clampVolumePosition(preferences.volume),
        muted: preferences.muted,
      }),
    );
    localStorage.removeItem(LEGACY_VOLUME_KEY);
  } catch {
    // Storage may be unavailable in private browsing; in-memory state still works.
  }
}
