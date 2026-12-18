import { describe, expect, it } from 'vitest';
import { makeTempDir, testConfig } from './test-utils';

describe('upload config defaults', () => {
  it('defaults to a 100 MB input, 10 minute source, and 45 second output limit', () => {
    const config = testConfig(makeTempDir());

    expect(config.maxUploadBytes).toBe(100 * 1024 * 1024);
    expect(config.maxSourceDurationSeconds).toBe(600);
    expect(config.maxOutputDurationSeconds).toBe(45);
  });
});
