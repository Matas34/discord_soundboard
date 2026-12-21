import { describe, expect, it } from 'vitest';
import {
  normalizeSoundName,
  validateClipRange,
  validateClipSegments,
  validateSoundName,
} from './upload';
import { AppError } from '../http/errors';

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
