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

describe('Discord bot config defaults', () => {
  it('disables the bot without a token and uses sensible mixer defaults', () => {
    const config = testConfig(makeTempDir());

    expect(config.discordBotToken).toBeNull();
    expect(config.botMaxVoices).toBe(16);
    expect(config.botEmptyChannelGraceSeconds).toBe(10);
  });

  it('treats a blank token as disabled and trims a real token', () => {
    const blank = testConfig(makeTempDir(), { DISCORD_BOT_TOKEN: '   ' });
    expect(blank.discordBotToken).toBeNull();

    const enabled = testConfig(makeTempDir(), {
      DISCORD_BOT_TOKEN: '  test-token  ',
    });
    expect(enabled.discordBotToken).toBe('test-token');
  });

  it('rejects out-of-range bot settings', () => {
    expect(() =>
      testConfig(makeTempDir(), { DISCORD_BOT_MAX_VOICES: '0' }),
    ).toThrow();
    expect(() =>
      testConfig(makeTempDir(), { DISCORD_BOT_EMPTY_CHANNEL_GRACE_SECONDS: '-1' }),
    ).toThrow();
  });
});
