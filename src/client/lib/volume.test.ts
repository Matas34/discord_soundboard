import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOLUME_POSITION,
  gainToVolumePosition,
  volumeToGain,
} from './volume';

describe('volume curve', () => {
  it('keeps full volume at the top and silence at the bottom', () => {
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(0.5)).toBe(0.25);
    expect(volumeToGain(1)).toBe(1);
  });

  it('clamps out-of-range and invalid positions', () => {
    expect(volumeToGain(-1)).toBe(0);
    expect(volumeToGain(2)).toBe(1);
    expect(volumeToGain(Number.NaN)).toBe(
      volumeToGain(DEFAULT_VOLUME_POSITION),
    );
  });

  it('round-trips a legacy linear gain through the slider position', () => {
    for (const gain of [0, 0.1, 0.25, 0.8, 1]) {
      expect(volumeToGain(gainToVolumePosition(gain))).toBeCloseTo(gain, 6);
    }
  });

  it('places normal listening levels farther from the minimum', () => {
    expect(gainToVolumePosition(0.2)).toBeGreaterThan(0.4);
    expect(volumeToGain(0.5)).toBeLessThan(0.5);
  });
});
