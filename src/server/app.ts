import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type Database from 'better-sqlite3';
import type { AppConfig } from './config';
import type { AppDatabase } from './db/client';
import { getAuthContext, getRequestSessionToken } from './auth/session';
import { authRoutes } from './auth/routes';
import { soundRoutes } from './routes/sounds';
import { tagRoutes } from './routes/tags';
import { cleanupOrphanedDrafts } from './media/drafts';
import { adminRoutes } from './routes/admin';
import { systemRoutes } from './routes/system';
import type { RealtimeService } from './services/realtime';
import type { DataLock } from './services/data-lock';
import type { TokenBucketLimiter } from './services/token-bucket';
import type { BotService } from './bot/service';
import { AppError } from './http/errors';

export interface AppDependencies {
  config: AppConfig;
  db: AppDatabase;
  sqlite: Database.Database;
  realtime: RealtimeService;
  bot: BotService;
  dataLock: DataLock;
  uploadLimiter: TokenBucketLimiter;
}

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export async function createApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { config, db, sqlite, realtime, bot, dataLock, uploadLimiter } = deps;

  fs.mkdirSync(config.soundsDir, { recursive: true });
  fs.mkdirSync(config.tmpDir, { recursive: true });
  fs.mkdirSync(config.backupsDir, { recursive: true });
  await cleanupOrphanedDrafts(config.tmpDir);

  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
  });

  app.decorateRequest('auth', null);

  await app.register(cookie, { secret: config.appSecret });

  const wsOrigin = config.publicOrigin.replace(/^http/, 'ws');
  await app.register(helmet, {
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'https://cdn.discordapp.com', 'data:'],
        mediaSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", wsOrigin],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  });

  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
  });

  await app.register(multipart, {
    limits: {
      fieldNameSize: 100,
      fieldSize: 1024 * 1024,
      fields: 10,
      fileSize: config.maxImportBytes,
      files: 1,
    },
    throwFileSizeLimit: true,
  });

  // Provides reply.sendFile() for audio streaming. The client build is served
  // separately below, also through reply.sendFile().
  await app.register(fastifyStatic, {
    root: config.soundsDir,
    serve: false,
    decorateReply: true,
  });

  app.addHook('onRequest', async (request, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      const origin = request.headers.origin;
      if (origin && origin !== config.publicOrigin) {
        return reply.code(403).send(errorBody('FORBIDDEN', 'Invalid request origin.'));
      }
    }
    return undefined;
  });

  app.addHook('onRequest', async (request) => {
    const token = getRequestSessionToken(request);
    request.auth = getAuthContext(db, config, token);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send(errorBody(error.code, error.message));
    }

    if (error instanceof ZodError) {
      const first = error.issues[0];
      return reply
        .code(400)
        .send(errorBody('VALIDATION_ERROR', first?.message ?? 'Invalid request.'));
    }

    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT') {
      return reply.code(413).send(errorBody('PAYLOAD_TOO_LARGE', 'The uploaded file is too large.'));
    }

    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send(errorBody('UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type.'));
    }

    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode === 429) {
      return reply
        .code(429)
        .send(errorBody('RATE_LIMITED', 'Too many requests. Try again later.'));
    }
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      const message = error instanceof Error ? error.message : 'Bad request.';
      return reply.code(statusCode).send(errorBody('BAD_REQUEST', message));
    }

    request.log.error({ err: error }, 'Unhandled request error');
    return reply.code(500).send(errorBody('INTERNAL_ERROR', 'Something went wrong.'));
  });

  const clientDir = path.resolve(process.cwd(), 'dist/client');
  const hasClient = config.isProduction && fs.existsSync(path.join(clientDir, 'index.html'));

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '';
    if (
      url.startsWith('/api/') ||
      url.startsWith('/socket.io') ||
      request.method !== 'GET'
    ) {
      return reply.code(404).send(errorBody('NOT_FOUND', 'Not found.'));
    }

    if (hasClient) {
      return reply.type('text/html').sendFile('index.html', clientDir);
    }

    return reply.code(404).send(errorBody('NOT_FOUND', 'Not found.'));
  });

  if (config.isProduction && hasClient) {
    await app.register(fastifyStatic, {
      root: clientDir,
      prefix: '/',
      decorateReply: false,
    });
  }

  await app.register(systemRoutes, { sqlite });
  await app.register(authRoutes, { config, db });
  await app.register(tagRoutes, { db, realtime });
  await app.register(soundRoutes, {
    config,
    db,
    realtime,
    bot,
    dataLock,
    uploadLimiter,
  });
  await app.register(adminRoutes, {
    config,
    db,
    sqlite,
    realtime,
    dataLock,
  });

  return app;
}
