import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/server/config';
import { createDb } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { createBackup } from '../src/server/backup/export';

async function main(): Promise<void> {
  const config = loadConfig();
  await fs.mkdir(config.soundsDir, { recursive: true });
  await fs.mkdir(config.tmpDir, { recursive: true });
  await fs.mkdir(config.backupsDir, { recursive: true });

  const handle = createDb(config.dataDir);
  await runMigrations(handle, config.backupsDir);

  const backup = await createBackup(config, handle.sqlite, handle.dbPath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destination = path.join(
    config.backupsDir,
    backup.downloadName.replace('.zip', `-${stamp}.zip`),
  );

  try {
    await fs.copyFile(backup.zipPath, destination);
    console.log(`Backup written to ${destination}`);
    console.log(`Users: ${backup.counts.users}, sounds: ${backup.counts.sounds}`);
  } finally {
    await backup.cleanup();
    handle.sqlite.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
