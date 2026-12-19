import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

// Local development reads `.env.development` first, then `.env`. Production
// containers receive configuration through Docker env files, and dotenv files
// are excluded from the image.
dotenv.config({
  path: process.env.NODE_ENV === 'production' ? '.env' : '.env.development',
});
dotenv.config();

const boolString = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const snowflake = z.string().regex(/^\d{17,20}$/, 'Expected a Discord snowflake');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATA_DIR: z.string().min(1).default('./data'),

  PUBLIC_ORIGIN: z.string().url(),
  DISCORD_CLIENT_ID: z.string().min(1),
  DISCORD_CLIENT_SECRET: z.string().min(1),
  DISCORD_REDIRECT_URI: z.string().url(),
  DISCORD_BOT_TOKEN: z.string().optional(),
  DISCORD_BOT_MAX_VOICES: z.coerce.number().int().min(1).max(64).default(16),
  DISCORD_BOT_EMPTY_CHANNEL_GRACE_SECONDS: z.coerce
    .number()
    .int()
    .min(0)
    .max(300)
    .default(10),
  ALLOWED_GUILD_ID: snowflake,
  ADMIN_DISCORD_IDS: z.string().default(''),
  APP_SECRET: z.string().min(32),

  COOKIE_SECURE: boolString.optional(),
  TRUST_PROXY: boolString.optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),

  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(100 * 1024 * 1024),
  MAX_SOURCE_DURATION_SECONDS: z.coerce.number().positive().default(600),
  MAX_OUTPUT_DURATION_SECONDS: z.coerce.number().positive().default(45),
  UPLOAD_RATE_LIMIT_PER_HOUR: z.coerce.number().positive().default(10),

  MAX_IMPORT_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024 * 1024),
  MAX_IMPORT_UNCOMPRESSED_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(4 * 1024 * 1024 * 1024),

  PLAY_RATE_BURST: z.coerce.number().positive().default(10),
  PLAY_RATE_REFILL_PER_SECOND: z.coerce.number().positive().default(5),

  LOG_LEVEL: z.string().default('info'),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  dataDir: string;
  soundsDir: string;
  tmpDir: string;
  backupsDir: string;
  publicOrigin: string;
  discordClientId: string;
  discordClientSecret: string;
  discordRedirectUri: string;
  discordBotToken: string | null;
  botMaxVoices: number;
  botEmptyChannelGraceSeconds: number;
  allowedGuildId: string;
  adminDiscordIds: string[];
  appSecret: string;
  cookieSecure: boolean;
  trustProxy: boolean;
  sessionTtlDays: number;
  maxUploadBytes: number;
  maxSourceDurationSeconds: number;
  maxOutputDurationSeconds: number;
  uploadRateLimitPerHour: number;
  maxImportBytes: number;
  maxImportUncompressedBytes: number;
  playRateBurst: number;
  playRateRefillPerSecond: number;
  logLevel: string;
}

function parseAdminIds(raw: string): string[] {
  const ids = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  for (const id of ids) {
    if (!/^\d{17,20}$/.test(id)) {
      throw new Error(`Invalid Discord ID in ADMIN_DISCORD_IDS: ${id}`);
    }
  }

  return [...new Set(ids)];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const publicOrigin = parsed.PUBLIC_ORIGIN.replace(/\/+$/, '');
  const dataDir = path.resolve(parsed.DATA_DIR);
  const isProduction = parsed.NODE_ENV === 'production';

  return {
    nodeEnv: parsed.NODE_ENV,
    isProduction,
    port: parsed.PORT,
    dataDir,
    soundsDir: path.join(dataDir, 'sounds'),
    tmpDir: path.join(dataDir, 'tmp'),
    backupsDir: path.join(dataDir, 'backups'),
    publicOrigin,
    discordClientId: parsed.DISCORD_CLIENT_ID,
    discordClientSecret: parsed.DISCORD_CLIENT_SECRET,
    discordRedirectUri: parsed.DISCORD_REDIRECT_URI,
    discordBotToken: parsed.DISCORD_BOT_TOKEN?.trim() || null,
    botMaxVoices: parsed.DISCORD_BOT_MAX_VOICES,
    botEmptyChannelGraceSeconds: parsed.DISCORD_BOT_EMPTY_CHANNEL_GRACE_SECONDS,
    allowedGuildId: parsed.ALLOWED_GUILD_ID,
    adminDiscordIds: parseAdminIds(parsed.ADMIN_DISCORD_IDS),
    appSecret: parsed.APP_SECRET,
    cookieSecure: parsed.COOKIE_SECURE ?? publicOrigin.startsWith('https://'),
    trustProxy: parsed.TRUST_PROXY ?? isProduction,
    sessionTtlDays: parsed.SESSION_TTL_DAYS,
    maxUploadBytes: parsed.MAX_UPLOAD_BYTES,
    maxSourceDurationSeconds: parsed.MAX_SOURCE_DURATION_SECONDS,
    maxOutputDurationSeconds: parsed.MAX_OUTPUT_DURATION_SECONDS,
    uploadRateLimitPerHour: parsed.UPLOAD_RATE_LIMIT_PER_HOUR,
    maxImportBytes: parsed.MAX_IMPORT_BYTES,
    maxImportUncompressedBytes: parsed.MAX_IMPORT_UNCOMPRESSED_BYTES,
    playRateBurst: parsed.PLAY_RATE_BURST,
    playRateRefillPerSecond: parsed.PLAY_RATE_REFILL_PER_SECOND,
    logLevel: parsed.LOG_LEVEL,
  };
}

export function isAdmin(config: AppConfig, userId: string): boolean {
  return config.adminDiscordIds.includes(userId);
}
