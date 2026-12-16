import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client';
import {
  insertSound,
  insertUser,
  makeTempDir,
  setupDb,
  TEST_USER_ID,
  testConfig,
} from '../test-utils';
import { createBackup } from './export';
import { importBackup } from './import';

const handles: DbHandle[] = [];

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.sqlite.close();
    } catch {
      // Already closed.
    }
  }
});

describe('backup export and additive import', () => {
  it('round-trips users, sounds, and audio files into an empty instance', async () => {
    const sourceConfig = testConfig(makeTempDir('soundboard-src-'));
    const source = await setupDb(sourceConfig);
    handles.push(source);

    insertUser(source, TEST_USER_ID, 'matas');
    const contents = Buffer.from('fake mp3 contents for backup test');
    const sound = insertSound(source, sourceConfig, {
      createdBy: TEST_USER_ID,
      name: 'Airhorn',
      contents,
    });

    const backup = await createBackup(sourceConfig, source.sqlite, source.dbPath);
    expect(backup.counts).toEqual({ users: 1, sounds: 1 });
    expect(fs.existsSync(backup.zipPath)).toBe(true);

    const targetConfig = testConfig(makeTempDir('soundboard-dst-'));
    const target = await setupDb(targetConfig);
    handles.push(target);

    const zipForImport = path.join(targetConfig.tmpDir, 'backup.zip');
    await fs.promises.copyFile(backup.zipPath, zipForImport);
    await backup.cleanup();

    const result = await importBackup(targetConfig, target.sqlite, zipForImport);
    expect(result.summary).toEqual({
      usersAdded: 1,
      soundsAdded: 1,
      soundsSkipped: 0,
      warnings: [],
    });
    expect(result.addedSoundIds).toEqual([sound.id]);

    const importedSound = target.sqlite
      .prepare('SELECT id, name, file_name, created_by FROM sounds WHERE id = ?')
      .get(sound.id) as
      | { id: string; name: string; file_name: string; created_by: string }
      | undefined;
    expect(importedSound).toEqual({
      id: sound.id,
      name: 'Airhorn',
      file_name: `${sound.id}.mp3`,
      created_by: TEST_USER_ID,
    });

    const importedFile = fs.readFileSync(
      path.join(targetConfig.soundsDir, `${sound.id}.mp3`),
    );
    expect(importedFile.equals(contents)).toBe(true);
    expect(fs.existsSync(zipForImport)).toBe(false);
  });

  it('skips sounds that already exist and never overwrites them', async () => {
    const sourceConfig = testConfig(makeTempDir('soundboard-src-'));
    const source = await setupDb(sourceConfig);
    handles.push(source);

    insertUser(source, TEST_USER_ID, 'matas');
    insertSound(source, sourceConfig, { createdBy: TEST_USER_ID, name: 'Original' });

    const targetConfig = testConfig(makeTempDir('soundboard-dst-'));
    const target = await setupDb(targetConfig);
    handles.push(target);

    const first = await createBackup(sourceConfig, source.sqlite, source.dbPath);
    const firstCopy = path.join(targetConfig.tmpDir, 'first.zip');
    await fs.promises.copyFile(first.zipPath, firstCopy);
    await first.cleanup();
    await importBackup(targetConfig, target.sqlite, firstCopy);

    const second = await createBackup(sourceConfig, source.sqlite, source.dbPath);
    const secondCopy = path.join(targetConfig.tmpDir, 'second.zip');
    await fs.promises.copyFile(second.zipPath, secondCopy);
    await second.cleanup();

    const result = await importBackup(targetConfig, target.sqlite, secondCopy);
    expect(result.summary.usersAdded).toBe(0);
    expect(result.summary.soundsAdded).toBe(0);
    expect(result.summary.soundsSkipped).toBe(1);
    expect(result.addedSoundIds).toEqual([]);

    const total = target.sqlite
      .prepare('SELECT COUNT(*) AS count FROM sounds')
      .get() as { count: number };
    expect(total.count).toBe(1);
  });

  it('rejects archives with an invalid manifest', async () => {
    const config = testConfig(makeTempDir());
    const handle = await setupDb(config);
    handles.push(handle);

    const notAZip = path.join(config.tmpDir, 'bad.zip');
    await fs.promises.writeFile(notAZip, 'not a zip file');

    await expect(importBackup(config, handle.sqlite, notAZip)).rejects.toMatchObject({
      code: 'INVALID_BACKUP',
    });
  });
});
