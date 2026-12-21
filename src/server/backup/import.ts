import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import yauzl from 'yauzl';
import type { AppConfig } from '../config';
import type { ImportSummary } from '../../shared/types';
import { AppError } from '../http/errors';
import { hashFile, isBackupManifest, type BackupManifest } from './manifest';

interface ImportedUser {
  id: string;
  username: string;
  global_name: string | null;
  avatar_hash: string | null;
  created_at: number;
  last_login_at: number;
}

interface ImportedSound {
  id: string;
  name: string;
  file_name: string;
  duration_ms: number;
  size_bytes: number;
  created_by: string;
  created_at: number;
  updated_at: number;
  play_count: number;
}

interface ImportedTag {
  id: string;
  name: string;
  created_at: number;
}

interface ImportedSoundTag {
  sound_id: string;
  tag_id: string;
}

export interface ImportResult {
  summary: ImportSummary;
  addedSoundIds: string[];
}

export async function importBackup(
  config: AppConfig,
  sqlite: Database.Database,
  zipPath: string,
): Promise<ImportResult> {
  const extractDir = path.join(config.tmpDir, `import-${randomUUID()}`);

  try {
    await fs.mkdir(extractDir, { recursive: true });
    await extractZip(zipPath, extractDir, config.maxImportUncompressedBytes);

    const manifestPath = path.join(extractDir, 'manifest.json');
    let parsedManifest: unknown;
    try {
      parsedManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch {
      throw new AppError(422, 'INVALID_BACKUP', 'Backup manifest is missing or invalid.');
    }

    if (!isBackupManifest(parsedManifest)) {
      throw new AppError(422, 'INVALID_BACKUP', 'Unsupported backup format.');
    }

    const manifest: BackupManifest = parsedManifest;
    await verifyManifestFiles(extractDir, manifest);

    const importedDbPath = path.join(extractDir, 'db', 'app.db');
    const importedDb = new Database(importedDbPath, { readonly: true });

    let importedUsers: ImportedUser[];
    let importedSounds: ImportedSound[];
    let importedTags: ImportedTag[] = [];
    let importedSoundTags: ImportedSoundTag[] = [];
    try {
      importedUsers = importedDb
        .prepare(
          'SELECT id, username, global_name, avatar_hash, created_at, last_login_at FROM users',
        )
        .all() as ImportedUser[];
      importedSounds = importedDb
        .prepare(
          'SELECT id, name, file_name, duration_ms, size_bytes, created_by, created_at, updated_at, play_count FROM sounds',
        )
        .all() as ImportedSound[];

      if (tableExists(importedDb, 'tags') && tableExists(importedDb, 'sound_tags')) {
        importedTags = importedDb
          .prepare('SELECT id, name, created_at FROM tags')
          .all() as ImportedTag[];
        importedSoundTags = importedDb
          .prepare('SELECT sound_id, tag_id FROM sound_tags')
          .all() as ImportedSoundTag[];
      }
    } catch {
      throw new AppError(422, 'INVALID_BACKUP', 'The backup database is invalid.');
    } finally {
      importedDb.close();
    }

    const warnings: string[] = [];
    let usersAdded = 0;
    let soundsAdded = 0;
    let soundsSkipped = 0;
    const addedSoundIds: string[] = [];

    const insertUser = sqlite.prepare(`
      INSERT OR IGNORE INTO users
        (id, username, global_name, avatar_hash, created_at, last_login_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const findSound = sqlite.prepare('SELECT id FROM sounds WHERE id = ?');
    const insertSound = sqlite.prepare(`
      INSERT INTO sounds
        (id, name, file_name, duration_ms, size_bytes, created_by, created_at, updated_at, play_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const user of importedUsers) {
      const result = insertUser.run(
        user.id,
        user.username,
        user.global_name,
        user.avatar_hash,
        user.created_at,
        user.last_login_at,
      );
      if (result.changes > 0) usersAdded += 1;
    }

    for (const sound of importedSounds) {
      if (findSound.get(sound.id)) {
        soundsSkipped += 1;
        continue;
      }

      if (!sound.file_name || path.basename(sound.file_name) !== sound.file_name) {
        warnings.push(`Skipped sound ${sound.id}: invalid file name.`);
        soundsSkipped += 1;
        continue;
      }

      const source = path.join(extractDir, 'sounds', sound.file_name);
      try {
        await fs.access(source);
      } catch {
        warnings.push(`Skipped sound ${sound.id}: audio file is missing.`);
        soundsSkipped += 1;
        continue;
      }

      const target = path.join(config.soundsDir, sound.file_name);
      let copied = false;

      try {
        try {
          await fs.access(target);
        } catch {
          await fs.copyFile(source, target);
          copied = true;
        }

        insertSound.run(
          sound.id,
          sound.name,
          sound.file_name,
          sound.duration_ms,
          sound.size_bytes,
          sound.created_by,
          sound.created_at,
          sound.updated_at,
          sound.play_count,
        );
        soundsAdded += 1;
        addedSoundIds.push(sound.id);
      } catch (error) {
        if (copied) await fs.rm(target, { force: true }).catch(() => undefined);
        warnings.push(`Skipped sound ${sound.id}: could not insert metadata.`);
        soundsSkipped += 1;
      }
    }

    if (importedTags.length > 0) {
      const findTagById = sqlite.prepare('SELECT id FROM tags WHERE id = ?');
      const findTagByName = sqlite.prepare(
        'SELECT id FROM tags WHERE lower(name) = lower(?)',
      );
      const insertTag = sqlite.prepare(
        'INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)',
      );
      const insertSoundTag = sqlite.prepare(
        'INSERT OR IGNORE INTO sound_tags (sound_id, tag_id) VALUES (?, ?)',
      );

      const tagIdMap = new Map<string, string>();
      for (const tag of importedTags) {
        if (!tag.id || typeof tag.name !== 'string') continue;
        const name = tag.name.trim();
        if (!name) continue;

        const existingById = findTagById.get(tag.id) as { id: string } | undefined;
        if (existingById) {
          tagIdMap.set(tag.id, existingById.id);
          continue;
        }

        const existingByName = findTagByName.get(name) as { id: string } | undefined;
        if (existingByName) {
          tagIdMap.set(tag.id, existingByName.id);
          continue;
        }

        insertTag.run(tag.id, name, tag.created_at ?? Date.now());
        tagIdMap.set(tag.id, tag.id);
      }

      const addedSoundSet = new Set(addedSoundIds);
      for (const soundTag of importedSoundTags) {
        if (!addedSoundSet.has(soundTag.sound_id)) continue;
        const mappedTagId = tagIdMap.get(soundTag.tag_id);
        if (!mappedTagId) continue;
        try {
          insertSoundTag.run(soundTag.sound_id, mappedTagId);
        } catch {
          // Ignore associations that cannot be inserted.
        }
      }
    }

    return {
      summary: {
        usersAdded,
        soundsAdded,
        soundsSkipped,
        warnings,
      },
      addedSoundIds,
    };
  } finally {
    await fs.rm(extractDir, { recursive: true, force: true });
    await fs.rm(zipPath, { force: true });
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

async function verifyManifestFiles(
  extractDir: string,
  manifest: BackupManifest,
): Promise<void> {
  for (const [relativePath, expectedHash] of Object.entries(manifest.files)) {
    if (
      relativePath.startsWith('/') ||
      relativePath.includes('..') ||
      relativePath.includes('\\')
    ) {
      throw new AppError(422, 'INVALID_BACKUP', 'Backup contains an unsafe path.');
    }

    const filePath = path.join(extractDir, relativePath);
    if (!filePath.startsWith(extractDir + path.sep)) {
      throw new AppError(422, 'INVALID_BACKUP', 'Backup contains an unsafe path.');
    }

    let actualHash: string;
    try {
      actualHash = await hashFile(filePath);
    } catch {
      throw new AppError(422, 'INVALID_BACKUP', `Backup file is missing: ${relativePath}`);
    }

    if (actualHash !== expectedHash) {
      throw new AppError(422, 'INVALID_BACKUP', `Checksum failed: ${relativePath}`);
    }
  }
}

function extractZip(
  zipPath: string,
  destination: string,
  maxUncompressedBytes: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let totalBytes = 0;
    let entryCount = 0;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    yauzl.open(
      zipPath,
      { lazyEntries: true, autoClose: true, decodeStrings: true },
      (openError, zipFile) => {
        if (openError || !zipFile) {
          fail(new AppError(422, 'INVALID_BACKUP', 'Could not open the backup archive.'));
          return;
        }

        zipFile.on('error', fail);
        zipFile.on('end', () => {
          if (settled) return;
          settled = true;
          resolve();
        });

        zipFile.on('entry', (entry) => {
          const normalized = entry.fileName.replace(/\\/g, '/');
          entryCount += 1;

          if (entryCount > 20_000) {
            fail(new AppError(422, 'INVALID_BACKUP', 'Backup contains too many files.'));
            zipFile.close();
            return;
          }

          if (
            normalized.startsWith('/') ||
            normalized.split('/').includes('..') ||
            normalized.includes('\0')
          ) {
            fail(new AppError(422, 'INVALID_BACKUP', 'Backup contains an unsafe path.'));
            zipFile.close();
            return;
          }

          totalBytes += entry.uncompressedSize;
          if (totalBytes > maxUncompressedBytes) {
            fail(new AppError(422, 'INVALID_BACKUP', 'Backup expands beyond the size limit.'));
            zipFile.close();
            return;
          }

          const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (mode === 0o120000) {
            fail(new AppError(422, 'INVALID_BACKUP', 'Backup contains a symlink.'));
            zipFile.close();
            return;
          }

          const target = path.join(destination, normalized);
          if (!target.startsWith(destination + path.sep)) {
            fail(new AppError(422, 'INVALID_BACKUP', 'Backup contains an unsafe path.'));
            zipFile.close();
            return;
          }

          if (normalized.endsWith('/')) {
            fs.mkdir(target, { recursive: true })
              .then(() => zipFile.readEntry())
              .catch(fail);
            return;
          }

          void fs
            .mkdir(path.dirname(target), { recursive: true })
            .then(
              () =>
                new Promise<void>((streamResolve, streamReject) => {
                  zipFile.openReadStream(entry, (streamError, stream) => {
                    if (streamError || !stream) {
                      streamReject(streamError ?? new Error('Could not read zip entry.'));
                      return;
                    }
                    pipeline(stream, createWriteStream(target))
                      .then(() => streamResolve())
                      .catch(streamReject);
                  });
                }),
            )
            .then(() => zipFile.readEntry())
            .catch(fail);
        });

        zipFile.readEntry();
      },
    );
  });
}
