import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { BACKUP_FORMAT_VERSION } from '../../shared/constants';

export interface BackupManifest {
  formatVersion: number;
  appVersion: string;
  exportedAt: string;
  counts: {
    users: number;
    sounds: number;
  };
  files: Record<string, string>;
}

export function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);

    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function isBackupManifest(value: unknown): value is BackupManifest {
  if (!value || typeof value !== 'object') return false;
  const manifest = value as Partial<BackupManifest>;
  return (
    manifest.formatVersion === BACKUP_FORMAT_VERSION &&
    typeof manifest.appVersion === 'string' &&
    typeof manifest.exportedAt === 'string' &&
    typeof manifest.counts === 'object' &&
    manifest.counts !== null &&
    typeof manifest.files === 'object' &&
    manifest.files !== null
  );
}
