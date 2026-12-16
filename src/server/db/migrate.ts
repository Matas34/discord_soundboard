import fs from 'node:fs';
import { loadConfig } from '../config';
import { createDb } from './client';
import { runMigrations } from './migrations';

async function main(): Promise<void> {
  const config = loadConfig();
  fs.mkdirSync(config.dataDir, { recursive: true });
  const handle = createDb(config.dataDir);
  await runMigrations(handle, config.backupsDir);
  handle.sqlite.close();
  console.log(`Database migrated at ${handle.dbPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
