import { describe, expect, it } from 'vitest';
import {
  normalizeSoundName,
  validateBoostMultiplier,
  validateClipRange,
  validateClipSegments,
  validateEqGainsDb,
  validateSoundName,
} from './upload';
import { AppError } from '../http/errors';
import {
  EQ_BANDS,
  EQ_MAX_GAIN_DB,
  EQ_MIN_GAIN_DB,
  MAX_BOOST_MULTIPLIER,
  MIN_BOOST_MULTIPLIER,
} from '../../shared/types';

describe('sound naming', () => {
  it('defaults to the file name without its extension', () => {
    expect(normalizeSoundName(undefined, 'Air Horn.MP3')).toBe('Air Horn');
    expect(normalizeSoundName('   ', '/tmp/My Clip.wav')).toBe('My Clip');
  });

  it('prefers the requested name and collapses whitespace', () => {
    expect(normalizeSoundName('  Big   Boom  ', 'file.mp3')).toBe('Big Boom');
  });

  it('falls back to Untitled and caps the length', () => {
    expect(normalizeSoundName(undefined, '')).toBe('Untitled');
    expect(normalizeSoundName('x'.repeat(200), 'file.mp3')).toHaveLength(100);
  });

  it('validates explicit renames', () => {
    expect(validateSoundName('  Hello   world ')).toBe('Hello world');
    expect(() => validateSoundName('   ')).toThrow(AppError);
    expect(() => validateSoundName('x'.repeat(101))).toThrow(AppError);
  });
});

describe('clip range validation', () => {
  it('accepts a range within the source and output limit', () => {
    expect(validateClipRange(10, 25, 120, 45)).toEqual({
      startSeconds: 10,
      endSeconds: 25,
    });
  });

  it('clamps the end to the source duration', () => {
    expect(validateClipRange(100, 150, 120, 45)).toEqual({
      startSeconds: 100,
      endSeconds: 120,
    });
  });

  it('rejects inverted, negative, and too-long ranges', () => {
    expect(() => validateClipRange(20, 10, 120, 45)).toThrow(AppError);
    expect(() => validateClipRange(-1, 10, 120, 45)).toThrow(AppError);
    expect(() => validateClipRange(0, 46, 120, 45)).toThrow(AppError);
  });

  it('allows clipping an entire very short source', () => {
    expect(validateClipRange(0, 0.05, 0.05, 45)).toEqual({
      startSeconds: 0,
      endSeconds: 0.05,
    });
  });
});

describe('boost validation', () => {
  it('defaults to no boost and accepts values within the limit', () => {
    expect(validateBoostMultiplier(undefined)).toBe(1);
    expect(validateBoostMultiplier(1)).toBe(1);
    expect(validateBoostMultiplier(2.5)).toBe(2.5);
    expect(validateBoostMultiplier(MIN_BOOST_MULTIPLIER)).toBe(
      MIN_BOOST_MULTIPLIER,
    );
    expect(validateBoostMultiplier(MAX_BOOST_MULTIPLIER)).toBe(
      MAX_BOOST_MULTIPLIER,
    );
  });

  it('rejects out-of-range or non-finite multipliers', () => {
    expect(() => validateBoostMultiplier(0)).toThrow(AppError);
    expect(() => validateBoostMultiplier(MIN_BOOST_MULTIPLIER - 0.1)).toThrow(
      AppError,
    );
    expect(() => validateBoostMultiplier(MAX_BOOST_MULTIPLIER + 0.1)).toThrow(
      AppError,
    );
    expect(() => validateBoostMultiplier(Number.NaN)).toThrow(AppError);
    expect(() => validateBoostMultiplier(Number.POSITIVE_INFINITY)).toThrow(
      AppError,
    );
  });

  it('rounds to two decimal places', () => {
    expect(validateBoostMultiplier(1.23456)).toBe(1.23);
  });
});

describe('frequency curve validation', () => {
  it('defaults to a flat curve when no gains are provided', () => {
    expect(validateEqGainsDb(undefined)).toEqual(EQ_BANDS.map(() => 0));
  });

  it('accepts a gain for every band within the allowed range', () => {
    const gains = EQ_BANDS.map((_, index) => (index % 2 === 0 ? -12 : 6));
    expect(validateEqGainsDb(gains)).toEqual(gains);
    expect(validateEqGainsDb(EQ_BANDS.map(() => EQ_MIN_GAIN_DB))).toEqual(
      EQ_BANDS.map(() => EQ_MIN_GAIN_DB),
    );
    expect(validateEqGainsDb(EQ_BANDS.map(() => EQ_MAX_GAIN_DB))).toEqual(
      EQ_BANDS.map(() => EQ_MAX_GAIN_DB),
    );
  });

  it('rejects missing bands, out-of-range gains, and non-finite values', () => {
    expect(() => validateEqGainsDb([0])).toThrow(AppError);
    expect(() =>
      validateEqGainsDb(EQ_BANDS.map((_, index) => (index === 0 ? EQ_MIN_GAIN_DB - 1 : 0))),
    ).toThrow(AppError);
    expect(() =>
      validateEqGainsDb(EQ_BANDS.map((_, index) => (index === 0 ? EQ_MAX_GAIN_DB + 1 : 0))),
    ).toThrow(AppError);
    expect(() =>
      validateEqGainsDb(EQ_BANDS.map((_, index) => (index === 0 ? Number.NaN : 0))),
    ).toThrow(AppError);
  });
});

describe('clip segment validation', () => {
  it('accepts sorted non-overlapping segments within the limits', () => {
    expect(
      validateClipSegments(
        [
          { startSeconds: 20, endSeconds: 30 },
          { startSeconds: 2, endSeconds: 10 },
        ],
        120,
        45,
      ),
    ).toEqual([
      { startSeconds: 2, endSeconds: 10 },
      { startSeconds: 20, endSeconds: 30 },
    ]);
  });

  it('rejects empty, overlapping, or too-long segments', () => {
    expect(() => validateClipSegments([], 120, 45)).toThrow(AppError);
    expect(() =>
      validateClipSegments(
        [
          { startSeconds: 0, endSeconds: 10 },
          { startSeconds: 5, endSeconds: 15 },
        ],
        120,
        45,
      ),
    ).toThrow(AppError);
    expect(() =>
      validateClipSegments(
        [
          { startSeconds: 0, endSeconds: 25 },
          { startSeconds: 30, endSeconds: 55 },
        ],
        120,
        45,
      ),
    ).toThrow(AppError);
  });
});
