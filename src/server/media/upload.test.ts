import { describe, expect, it } from 'vitest';
import { normalizeSoundName, validateSoundName } from './upload';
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
