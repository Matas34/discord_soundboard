import fs from 'node:fs';
import path from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { DbHandle } from './client';

export function migrationsFolder(): string {
  return path.resolve(process.cwd(), 'drizzle');
}

async function backupBeforeMigration(handle: DbHandle, backupsDir: string): Promise<void> {
  if (handle.dbPath === ':memory:') return;

  const initialized = handle.sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sounds'")
    .get();

  if (!initialized) return;

  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(backupsDir, `pre-migrate-${stamp}.db`);
  await handle.sqlite.backup(target);

  const backups = fs
    .readdirSync(backupsDir)
    .filter((name) => name.startsWith('pre-migrate-') && name.endsWith('.db'))
    .sort();

  for (const old of backups.slice(0, Math.max(0, backups.length - 5))) {
    fs.rmSync(path.join(backupsDir, old), { force: true });
  }
}

export async function runMigrations(
  handle: DbHandle,
  backupsDir: string,
  folder = migrationsFolder(),
): Promise<void> {
  await backupBeforeMigration(handle, backupsDir);
  migrate(handle.db, { migrationsFolder: folder });
}
