import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from './config';
import { loadConfig } from './config';
import { createDb, type DbHandle } from './db/client';
import { runMigrations } from './db/migrations';
import { sounds, users, type SoundRow, type UserRow } from './db/schema';

export const TEST_ADMIN_ID = '111111111111111111';
export const TEST_USER_ID = '222222222222222222';
export const TEST_OTHER_ID = '333333333333333333';

export function makeTempDir(prefix = 'soundboard-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function testConfig(
  dataDir: string,
  overrides: Record<string, string> = {},
): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    PORT: '3000',
    DATA_DIR: dataDir,
    PUBLIC_ORIGIN: 'http://localhost:3000',
    DISCORD_CLIENT_ID: 'test-client-id',
    DISCORD_CLIENT_SECRET: 'test-client-secret',
    DISCORD_REDIRECT_URI: 'http://localhost:3000/api/auth/callback',
    ALLOWED_GUILD_ID: '393139532138283009',
    ADMIN_DISCORD_IDS: TEST_ADMIN_ID,
    APP_SECRET: 'test-secret-that-is-long-enough-for-validation',
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'false',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

export async function setupDb(config: AppConfig): Promise<DbHandle> {
  fs.mkdirSync(config.soundsDir, { recursive: true });
  fs.mkdirSync(config.tmpDir, { recursive: true });
  fs.mkdirSync(config.backupsDir, { recursive: true });

  const handle = createDb(config.dataDir);
  await runMigrations(handle, config.backupsDir);
  return handle;
}

export function insertUser(
  handle: DbHandle,
  id: string,
  username = `user-${id.slice(-4)}`,
): UserRow {
  const now = Date.now();
  const row: UserRow = {
    id,
    username,
    globalName: username,
    avatarHash: null,
    createdAt: now,
    lastLoginAt: now,
  };
  handle.db.insert(users).values(row).run();
  return row;
}

export function insertSound(
  handle: DbHandle,
  config: AppConfig,
  options: {
    id?: string;
    name?: string;
    createdBy: string;
    contents?: Buffer;
  },
): SoundRow {
  const id = options.id ?? crypto.randomUUID();
  const fileName = `${id}.mp3`;
  const contents = options.contents ?? Buffer.from(`fake-mp3-${id}`);
  fs.writeFileSync(path.join(config.soundsDir, fileName), contents);

  const now = Date.now();
  const row: SoundRow = {
    id,
    name: options.name ?? 'Test sound',
    fileName,
    durationMs: 4200,
    sizeBytes: contents.length,
    createdBy: options.createdBy,
    createdAt: now,
    updatedAt: now,
    playCount: 0,
  };
  handle.db.insert(sounds).values(row).run();
  return row;
}
