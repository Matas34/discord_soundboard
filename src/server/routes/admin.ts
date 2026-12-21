import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { sounds, users } from '../db/schema';
import { avatarUrl, toSoundDto } from '../dto';
import { getTagsForSound } from '../services/tags';
import { badRequest, conflict, locked } from '../http/errors';
import { ByteLimitTransform } from '../http/byte-limit';
import { requireAdmin } from '../auth/guards';
import type { DataLock } from '../services/data-lock';
import type { RealtimeService } from '../services/realtime';
import { createBackup } from '../backup/export';
import { importBackup } from '../backup/import';
import type { AdminOverview, AdminUserSummary } from '../../shared/types';

export interface AdminRoutesOptions {
  config: AppConfig;
  db: AppDatabase;
  sqlite: Database.Database;
  realtime: RealtimeService;
  dataLock: DataLock;
}

interface UserStatsRow {
  id: string;
  username: string;
  global_name: string | null;
  avatar_hash: string | null;
  last_login_at: number;
  sound_count: number;
}

export const adminRoutes: FastifyPluginAsync<AdminRoutesOptions> = async (app, options) => {
  const { config, db, sqlite, realtime, dataLock } = options;

  app.addHook('preHandler', requireAdmin);

  app.get('/api/admin/overview', async (): Promise<AdminOverview> => {
    const userCount = (
      sqlite.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }
    ).count;
    const soundStats = sqlite
      .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes FROM sounds')
      .get() as { count: number; bytes: number };

    const rows = sqlite
      .prepare(
        `SELECT u.id, u.username, u.global_name, u.avatar_hash, u.last_login_at,
                COUNT(s.id) AS sound_count
         FROM users u
         LEFT JOIN sounds s ON s.created_by = u.id
         GROUP BY u.id
         ORDER BY u.last_login_at DESC`,
      )
      .all() as UserStatsRow[];

    const usersList: AdminUserSummary[] = rows.map((row) => ({
      id: row.id,
      username: row.username,
      displayName: row.global_name?.trim() || row.username,
      avatarUrl: avatarUrl({ id: row.id, avatarHash: row.avatar_hash }),
      soundCount: row.sound_count,
      lastLoginAt: row.last_login_at,
    }));

    return {
      userCount,
      soundCount: soundStats.count,
      totalBytes: soundStats.bytes,
      users: usersList,
    };
  });

  app.get('/api/admin/export', async (request, reply) => {
    if (!dataLock.tryAcquire('A backup is being exported.')) {
      throw conflict('Another data operation is already in progress.');
    }

    let backup: Awaited<ReturnType<typeof createBackup>> | undefined;

    try {
      backup = await createBackup(config, sqlite, path.join(config.dataDir, 'app.db'));
      const stats = await fs.stat(backup.zipPath);

      reply
        .header('Content-Type', 'application/zip')
        .header('Content-Disposition', `attachment; filename="${backup.downloadName}"`)
        .header('Content-Length', String(stats.size));

      reply.raw.on('close', () => {
        void backup?.cleanup();
        dataLock.release();
      });

      return reply.send(createReadStream(backup.zipPath));
    } catch (error) {
      await backup?.cleanup();
      dataLock.release();
      request.log.error({ err: error }, 'Backup export failed');
      throw error;
    }
  });

  app.post(
    '/api/admin/import',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (request) => {
      if (!dataLock.tryAcquire('A backup is being imported.')) {
        throw locked('Another data operation is already in progress.');
      }

      let zipPath: string | undefined;

      try {
        await fs.mkdir(config.tmpDir, { recursive: true });
        const parts = request.parts();
        let fileName: string | undefined;

        for await (const part of parts) {
          if (part.type === 'field') continue;
          if (fileName) {
            part.file.resume();
            throw badRequest('Only one backup file can be uploaded at a time.');
          }

          fileName = part.filename;
          if (path.extname(part.filename).toLowerCase() !== '.zip') {
            part.file.resume();
            throw badRequest('The backup must be a .zip file.', 'INVALID_BACKUP');
          }

          zipPath = path.join(config.tmpDir, `import-${randomUUID()}.zip`);
          await pipeline(
            part.file,
            new ByteLimitTransform(config.maxImportBytes, 'Backup'),
            createWriteStream(zipPath),
          );
        }

        if (!zipPath || !fileName) throw badRequest('No backup file was uploaded.');

        const result = await importBackup(config, sqlite, zipPath);
        zipPath = undefined;

        for (const soundId of result.addedSoundIds) {
          const row = db
            .select({ sound: sounds, uploader: users })
            .from(sounds)
            .innerJoin(users, eq(sounds.createdBy, users.id))
            .where(eq(sounds.id, soundId))
            .get();
          if (row) {
            realtime.emitSoundCreated(
              toSoundDto(row.sound, row.uploader, getTagsForSound(db, row.sound.id)),
            );
          }
        }

        request.log.info(result.summary, 'Backup import completed');
        return result.summary;
      } finally {
        if (zipPath) await fs.rm(zipPath, { force: true }).catch(() => undefined);
        dataLock.release();
      }
    },
  );
};
