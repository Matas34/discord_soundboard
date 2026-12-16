import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';
import Database from 'better-sqlite3';
import type { AppConfig } from '../config';
import { APP_VERSION, BACKUP_FORMAT_VERSION } from '../../shared/constants';
import { AppError } from '../http/errors';
import { hashFile, type BackupManifest } from './manifest';

export interface BackupResult {
  zipPath: string;
  downloadName: string;
  counts: { users: number; sounds: number };
  cleanup: () => Promise<void>;
}

interface SoundFileRow {
  file_name: string;
}

function backupDownloadName(): string {
  const date = new Date().toISOString().slice(0, 10);
  return `soundboard-backup-${date}.zip`;
}

export async function createBackup(
  config: AppConfig,
  sqlite: Database.Database,
  dbPath: string,
): Promise<BackupResult> {
  if (dbPath === ':memory:') {
    throw new AppError(500, 'BACKUP_FAILED', 'In-memory databases cannot be backed up.');
  }

  const workDir = path.join(config.tmpDir, `export-${randomUUID()}`);
  const dbDir = path.join(workDir, 'db');
  const backupSoundsDir = path.join(workDir, 'sounds');
  const snapshotPath = path.join(dbDir, 'app.db');
  const zipPath = path.join(config.tmpDir, `backup-${randomUUID()}.zip`);

  await fs.mkdir(dbDir, { recursive: true });
  await fs.mkdir(backupSoundsDir, { recursive: true });

  try {
    await sqlite.backup(snapshotPath);
    const snapshot = new Database(snapshotPath);
    let counts: { users: number; sounds: number };
    let soundRows: SoundFileRow[];

    try {
      snapshot.prepare('DELETE FROM sessions').run();
      counts = {
        users: (snapshot.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count,
        sounds: (snapshot.prepare('SELECT COUNT(*) AS count FROM sounds').get() as { count: number }).count,
      };
      soundRows = snapshot
        .prepare('SELECT file_name FROM sounds ORDER BY created_at ASC')
        .all() as SoundFileRow[];
    } finally {
      snapshot.close();
    }

    const files: Record<string, string> = {};
    files['db/app.db'] = await hashFile(snapshotPath);

    for (const row of soundRows) {
      const safeName = path.basename(row.file_name);
      const source = path.join(config.soundsDir, safeName);
      const destination = path.join(backupSoundsDir, safeName);

      try {
        await fs.copyFile(source, destination);
      } catch {
        throw new AppError(
          500,
          'BACKUP_FAILED',
          `The audio file for ${safeName} is missing.`,
        );
      }

      files[`sounds/${safeName}`] = await hashFile(destination);
    }

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      counts,
      files,
    };

    await fs.writeFile(
      path.join(workDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );

    await zipDirectory(workDir, zipPath);

    return {
      zipPath,
      downloadName: backupDownloadName(),
      counts,
      cleanup: async () => {
        await fs.rm(workDir, { recursive: true, force: true });
        await fs.rm(zipPath, { force: true });
      },
    };
  } catch (error) {
    await fs.rm(workDir, { recursive: true, force: true });
    await fs.rm(zipPath, { force: true });
    throw error;
  }
}

function zipDirectory(sourceDir: string, zipPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = archiver('zip', { store: true });

    output.on('close', () => resolve());
    output.on('error', reject);
    archive.on('error', reject);

    archive.pipe(output);
    archive.directory(sourceDir, false);
    void archive.finalize();
  });
}
