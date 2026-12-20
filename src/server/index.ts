import fs from 'node:fs/promises';
import path from 'node:path';
import { Server } from 'socket.io';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { runMigrations } from './db/migrations';
import { cleanupExpiredSessions } from './auth/session';
import { createApp } from './app';
import { setupRealtime } from './realtime/socket';
import { RealtimeService, type AppSocketServer, type SocketData } from './services/realtime';
import { DataLock } from './services/data-lock';
import { TokenBucketLimiter } from './services/token-bucket';
import { createBotService } from './bot/service';
import type { ClientToServerEvents, ServerToClientEvents } from '../shared/realtime';

async function cleanupOldTempFiles(tmpDir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(tmpDir);
  } catch {
    return;
  }

  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  await Promise.all(
    entries.map(async (entry) => {
      const target = path.join(tmpDir, entry);
      try {
        const stats = await fs.stat(target);
        if (stats.mtimeMs < cutoff) {
          await fs.rm(target, { recursive: true, force: true });
        }
      } catch {
        // Ignore files that disappeared or cannot be inspected.
      }
    }),
  );
}

async function main(): Promise<void> {
  const config = loadConfig();
  await fs.mkdir(config.soundsDir, { recursive: true });
  await fs.mkdir(config.tmpDir, { recursive: true });
  await fs.mkdir(config.backupsDir, { recursive: true });

  const { sqlite, db, dbPath } = createDb(config.dataDir);
  await runMigrations({ sqlite, db, dbPath }, config.backupsDir);
  cleanupExpiredSessions(db);
  await cleanupOldTempFiles(config.tmpDir);

  const realtime = new RealtimeService();
  const bot = createBotService(config);
  const dataLock = new DataLock();
  const uploadLimiter = new TokenBucketLimiter(
    config.uploadRateLimitPerHour,
    config.uploadRateLimitPerHour / 3600,
  );
  const playLimiter = new TokenBucketLimiter(
    config.playRateBurst,
    config.playRateRefillPerSecond,
  );

  const app = await createApp({
    config,
    db,
    sqlite,
    realtime,
    bot,
    dataLock,
    uploadLimiter,
  });

  const io = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >(app.server, {
    path: '/socket.io',
    serveClient: false,
    transports: ['websocket'],
    maxHttpBufferSize: 1_000_000,
    allowRequest: (request, callback) => {
      const origin = request.headers.origin;
      if (origin && origin !== config.publicOrigin) {
        callback('origin not allowed', false);
        return;
      }
      callback(null, true);
    },
  }) as AppSocketServer;

  setupRealtime(io, { config, db, bot, playLimiter });
  realtime.attach(io);
  bot.start(app.log);

  const host = config.isProduction ? '0.0.0.0' : '127.0.0.1';
  await app.listen({ host, port: config.port });
  app.log.info({ host, port: config.port, dataDir: config.dataDir }, 'Soundboard started');

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down');
    io.close();
    bot.destroy();
    await app.close().catch(() => undefined);
    sqlite.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
