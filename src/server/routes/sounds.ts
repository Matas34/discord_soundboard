import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { and, asc, desc, eq, inArray, like, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { soundTags, sounds, users } from '../db/schema';
import { toSoundDraftDto, toSoundDto } from '../dto';
import { AppError, badRequest, forbidden, locked, notFound, tooLarge } from '../http/errors';
import { ByteLimitTransform } from '../http/byte-limit';
import { DraftStore, type SoundDraft } from '../media/drafts';
import { extractWaveform, probeMedia } from '../media/ffmpeg';
import {
  createDraftFromUpload,
  finalizeDraft,
  measureDraftLoudness,
  updateSoundFromDraft,
  ALLOWED_EXTENSIONS,
  validateSoundName,
} from '../media/upload';
import type { DataLock } from '../services/data-lock';
import type { RealtimeService } from '../services/realtime';
import type { TokenBucketLimiter } from '../services/token-bucket';
import type { BotService } from '../bot/service';
import { requireAuth } from '../auth/guards';
import {
  assertTagsExist,
  getTagsForSound,
  getTagsForSounds,
  setSoundTags,
} from '../services/tags';
import {
  EQ_BANDS,
  EQ_MAX_GAIN_DB,
  EQ_MIN_GAIN_DB,
  MAX_BOOST_MULTIPLIER,
  MIN_BOOST_MULTIPLIER,
  type SoundSort,
} from '../../shared/types';

export interface SoundRoutesOptions {
  config: AppConfig;
  db: AppDatabase;
  realtime: RealtimeService;
  bot: BotService;
  dataLock: DataLock;
  uploadLimiter: TokenBucketLimiter;
}

const listQuerySchema = z.object({
  search: z.string().trim().max(100).optional().default(''),
  sort: z.enum(['newest', 'name', 'plays']).optional().default('newest'),
  tagIds: z.string().trim().max(2000).optional(),
});

const patchSoundBodySchema = z.object({
  name: z.string().optional(),
  tagIds: z.array(z.string()).max(50).optional(),
});

const clipSegmentSchema = z.object({
  startSeconds: z.number().finite(),
  endSeconds: z.number().finite(),
});

const eqGainsSchema = z
  .array(z.number().finite().min(EQ_MIN_GAIN_DB).max(EQ_MAX_GAIN_DB))
  .length(EQ_BANDS.length)
  .optional();

const finalizeDraftBodySchema = z.object({
  name: z.string().max(100).optional(),
  segments: z.array(clipSegmentSchema).min(1).max(50),
  boostMultiplier: z
    .number()
    .finite()
    .min(MIN_BOOST_MULTIPLIER)
    .max(MAX_BOOST_MULTIPLIER)
    .optional()
    .default(1),
  eqGainsDb: eqGainsSchema,
  tagIds: z.array(z.string()).max(50).optional(),
});

const measureLoudnessBodySchema = z.object({
  segments: z.array(clipSegmentSchema).min(1).max(50),
  eqGainsDb: eqGainsSchema,
});

const updateSoundFromDraftBodySchema = z.object({
  draftId: z.string().min(1),
  name: z.string().max(100).optional(),
  segments: z.array(clipSegmentSchema).min(1).max(50),
  boostMultiplier: z
    .number()
    .finite()
    .min(MIN_BOOST_MULTIPLIER)
    .max(MAX_BOOST_MULTIPLIER)
    .optional()
    .default(1),
  eqGainsDb: eqGainsSchema,
  tagIds: z.array(z.string()).max(50).optional(),
});

function canModify(
  userId: string,
  isAdminUser: boolean,
  createdBy: string,
): boolean {
  return isAdminUser || userId === createdBy;
}

function parseRange(
  rangeHeader: string,
  size: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  let start = rawStart ? Number.parseInt(rawStart, 10) : Number.NaN;
  let end = rawEnd ? Number.parseInt(rawEnd, 10) : Number.NaN;

  if (Number.isNaN(start) && Number.isNaN(end)) return null;

  if (Number.isNaN(start)) {
    const suffixLength = end;
    if (suffixLength <= 0) return null;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    if (Number.isNaN(end)) end = size - 1;
    end = Math.min(end, size - 1);
  }

  if (start < 0 || start >= size || start > end) return null;
  return { start, end };
}

function sendAudio(
  reply: FastifyReply,
  filePath: string,
  size: number,
  etag: string,
  rangeHeader: string | undefined,
): FastifyReply {
  const baseHeaders = {
    'Accept-Ranges': 'bytes',
    'Content-Type': 'audio/mpeg',
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: etag,
  };

  if (!rangeHeader) {
    return reply
      .headers({ ...baseHeaders, 'Content-Length': String(size) })
      .send(createReadStream(filePath));
  }

  const range = parseRange(rangeHeader, size);
  if (!range) {
    return reply
      .code(416)
      .header('Content-Range', `bytes */${size}`)
      .send();
  }

  return reply
    .code(206)
    .headers({
      ...baseHeaders,
      'Content-Length': String(range.end - range.start + 1),
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
    })
    .send(createReadStream(filePath, { start: range.start, end: range.end }));
}

export const soundRoutes: FastifyPluginAsync<SoundRoutesOptions> = async (app, options) => {
  const { config, db, realtime, bot, dataLock, uploadLimiter } = options;
  const activeUploads = new Set<string>();
  const drafts = new DraftStore();

  app.addHook('preHandler', requireAuth);
  app.addHook('onClose', async () => {
    await drafts.close();
  });

  function getOwnedDraft(id: string, userId: string): SoundDraft {
    const draft = drafts.get(id);
    if (!draft || draft.userId !== userId) {
      throw notFound('Upload not found or expired.');
    }
    return draft;
  }

  app.get<{ Querystring: { search?: string; sort?: SoundSort; tagIds?: string } }>(
    '/api/sounds',
    async (request) => {
      const query = listQuerySchema.parse(request.query);
      const tagIds = [
        ...new Set(
          (query.tagIds ?? '')
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean),
        ),
      ];
      const base = db
        .select({ sound: sounds, uploader: users })
        .from(sounds)
        .innerJoin(users, eq(sounds.createdBy, users.id));

      const conditions = [];
      if (query.search) conditions.push(like(sounds.name, `%${query.search}%`));
      if (tagIds.length > 0) {
        conditions.push(
          inArray(
            sounds.id,
            db
              .select({ soundId: soundTags.soundId })
              .from(soundTags)
              .where(inArray(soundTags.tagId, tagIds))
              .groupBy(soundTags.soundId)
              .having(sql`count(distinct ${soundTags.tagId}) = ${tagIds.length}`),
          ),
        );
      }
      const where = conditions.length > 0 ? and(...conditions) : undefined;
      const order =
        query.sort === 'name'
          ? asc(sounds.name)
          : query.sort === 'plays'
            ? desc(sounds.playCount)
            : desc(sounds.createdAt);

      const rows = where ? base.where(where).orderBy(order).all() : base.orderBy(order).all();
      const tagsBySound = getTagsForSounds(
        db,
        rows.map((row) => row.sound.id),
      );
      return {
        sounds: rows.map((row) =>
          toSoundDto(row.sound, row.uploader, tagsBySound.get(row.sound.id) ?? []),
        ),
      };
    },
  );

  app.post('/api/sounds/drafts', async (request, reply) => {
    if (!request.auth) throw forbidden();
    if (dataLock.locked) throw locked(dataLock.currentReason ?? undefined);
    if (activeUploads.has(request.auth.user.id)) {
      throw new AppError(429, 'RATE_LIMITED', 'An upload is already in progress.');
    }
    if (!uploadLimiter.take(request.auth.user.id)) {
      throw new AppError(429, 'RATE_LIMITED', 'Upload limit reached. Try again later.');
    }

    activeUploads.add(request.auth.user.id);
    let tempPath: string | undefined;
    let requestedName: string | undefined;

    try {
      const parts = request.parts();
      let fileName: string | undefined;

      for await (const part of parts) {
        if (part.type === 'field') {
          if (part.fieldname === 'name') requestedName = String(part.value);
          continue;
        }

        if (fileName) {
          part.file.resume();
          throw badRequest('Only one file can be uploaded at a time.');
        }

        fileName = part.filename;
        const extension = path.extname(part.filename).toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(extension)) {
          part.file.resume();
          throw badRequest(
            'Unsupported file type. Use MP3, MP4, M4A, WAV, OGG, OPUS, or WEBM.',
            'UNSUPPORTED_TYPE',
          );
        }

        await fs.mkdir(config.tmpDir, { recursive: true });
        tempPath = path.join(config.tmpDir, `upload-${randomUUID()}${extension}`);

        await pipeline(
          part.file,
          new ByteLimitTransform(config.maxUploadBytes),
          createWriteStream(tempPath),
        );

        if (part.file.truncated) {
          throw tooLarge(`Files must be ${Math.floor(config.maxUploadBytes / 1024 / 1024)} MB or smaller.`);
        }
      }

      if (!tempPath || !fileName) {
        throw badRequest('No file was uploaded.');
      }

      const stats = await fs.stat(tempPath);
      if (stats.size === 0) throw badRequest('The uploaded file is empty.');

      const draft = await createDraftFromUpload({
        config,
        inputPath: tempPath,
        originalFileName: fileName,
        requestedName,
        userId: request.auth.user.id,
      });

      drafts.add(draft);
      return reply.code(201).send({ draft: toSoundDraftDto(draft, config) });
    } finally {
      activeUploads.delete(request.auth.user.id);
      if (tempPath) await fs.rm(tempPath, { force: true }).catch(() => undefined);
    }
  });

  app.get<{ Params: { id: string } }>(
    '/api/sounds/drafts/:id/audio',
    async (request, reply) => {
      if (!request.auth) throw forbidden();
      const draft = getOwnedDraft(request.params.id, request.auth.user.id);

      let stats;
      try {
        stats = await fs.stat(draft.filePath);
      } catch {
        throw notFound('The uploaded audio is missing.');
      }

      if (!stats.isFile()) throw notFound('The uploaded audio is missing.');

      const etag = `"draft-${draft.id}"`;
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).header('ETag', etag).send();
      }

      return sendAudio(reply, draft.filePath, stats.size, etag, request.headers.range);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/sounds/drafts/:id/waveform',
    async (request) => {
      if (!request.auth) throw forbidden();
      const draft = getOwnedDraft(request.params.id, request.auth.user.id);

      if (!draft.waveform) {
        draft.waveform = await extractWaveform(
          draft.filePath,
          320,
          config.maxSourceDurationSeconds,
        );
      }

      return { peaks: draft.waveform, durationMs: draft.durationMs };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/sounds/drafts/:id/loudness',
    async (request) => {
      if (!request.auth) throw forbidden();
      const draft = getOwnedDraft(request.params.id, request.auth.user.id);
      const body = measureLoudnessBodySchema.parse(request.body);

      return measureDraftLoudness({
        config,
        draft,
        segments: body.segments,
        eqGainsDb: body.eqGainsDb,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/sounds/drafts/:id/finalize',
    async (request) => {
      if (!request.auth) throw forbidden();
      if (dataLock.locked) throw locked(dataLock.currentReason ?? undefined);
      const draft = getOwnedDraft(request.params.id, request.auth.user.id);
      if (draft.sourceSoundId) {
        throw badRequest('This draft is for editing an existing sound.');
      }
      const body = finalizeDraftBodySchema.parse(request.body);
      const tagIds = body.tagIds ?? [];
      assertTagsExist(db, tagIds);

      const row = await finalizeDraft({
        db,
        config,
        draft,
        requestedName: body.name,
        segments: body.segments,
        boostMultiplier: body.boostMultiplier,
        eqGainsDb: body.eqGainsDb,
      });

      if (tagIds.length > 0) setSoundTags(db, row.id, tagIds);
      await drafts.remove(draft.id);

      const sound = toSoundDto(row, request.auth.user, getTagsForSound(db, row.id));
      realtime.emitSoundCreated(sound);
      return { sound };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/sounds/drafts/:id',
    async (request, reply) => {
      if (!request.auth) throw forbidden();
      const draft = drafts.get(request.params.id);
      if (draft && draft.userId === request.auth.user.id) {
        await drafts.remove(draft.id);
      }
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>('/api/sounds/:id/draft', async (request, reply) => {
    if (!request.auth) throw forbidden();
    if (dataLock.locked) throw locked(dataLock.currentReason ?? undefined);

    const row = db.select().from(sounds).where(eq(sounds.id, request.params.id)).get();
    if (!row) throw notFound('Sound not found.');
    if (!canModify(request.auth.user.id, request.auth.isAdmin, row.createdBy)) {
      throw forbidden('You can only edit your own sounds.');
    }

    const sourcePath = path.join(config.soundsDir, path.basename(row.fileName));
    let sourceStats;
    try {
      sourceStats = await fs.stat(sourcePath);
    } catch {
      throw notFound('The audio file is missing.');
    }
    if (!sourceStats.isFile()) throw notFound('The audio file is missing.');

    const id = randomUUID();
    await fs.mkdir(config.tmpDir, { recursive: true });
    const draftPath = path.join(config.tmpDir, `draft-${id}.mp3`);

    try {
      await fs.copyFile(sourcePath, draftPath);
      const probe = await probeMedia(draftPath);

      const draft: SoundDraft = {
        id,
        userId: request.auth.user.id,
        filePath: draftPath,
        name: row.name,
        originalFileName: path.basename(row.fileName),
        durationMs: Math.max(1, Math.round(probe.durationSeconds * 1000)),
        createdAt: Date.now(),
        sourceSoundId: row.id,
      };

      drafts.add(draft);
      return reply.code(201).send({ draft: toSoundDraftDto(draft, config) });
    } catch (error) {
      await fs.rm(draftPath, { force: true }).catch(() => undefined);
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>('/api/sounds/:id/update', async (request) => {
    if (!request.auth) throw forbidden();
    if (dataLock.locked) throw locked(dataLock.currentReason ?? undefined);

    const body = updateSoundFromDraftBodySchema.parse(request.body);
    const draft = getOwnedDraft(body.draftId, request.auth.user.id);
    if (draft.sourceSoundId !== request.params.id) {
      throw badRequest('This edit session does not match the sound.');
    }

    const row = db.select().from(sounds).where(eq(sounds.id, request.params.id)).get();
    if (!row) throw notFound('Sound not found.');
    if (!canModify(request.auth.user.id, request.auth.isAdmin, row.createdBy)) {
      throw forbidden('You can only edit your own sounds.');
    }

    const tagIds = body.tagIds !== undefined ? assertTagsExist(db, body.tagIds) : undefined;

    const updated = await updateSoundFromDraft({
      db,
      config,
      draft,
      sound: row,
      requestedName: body.name,
      segments: body.segments,
      boostMultiplier: body.boostMultiplier,
      eqGainsDb: body.eqGainsDb,
    });

    if (tagIds !== undefined) setSoundTags(db, updated.id, tagIds);
    await drafts.remove(draft.id);

    const uploader = db.select().from(users).where(eq(users.id, updated.createdBy)).get();
    if (!uploader) throw notFound('The sound uploader no longer exists.');

    const sound = toSoundDto(updated, uploader, getTagsForSound(db, updated.id));
    realtime.emitSoundUpdated(sound);
    return { sound };
  });

  app.get<{ Params: { id: string } }>('/api/sounds/:id/audio', async (request, reply) => {
    if (!request.auth) throw forbidden();
    const row = db.select().from(sounds).where(eq(sounds.id, request.params.id)).get();
    if (!row) throw notFound('Sound not found.');

    const filePath = path.join(config.soundsDir, path.basename(row.fileName));
    let stats;
    try {
      stats = await fs.stat(filePath);
    } catch {
      throw notFound('The audio file is missing.');
    }

    if (!stats.isFile()) throw notFound('The audio file is missing.');

    const etag = `"sound-${row.id}-${row.updatedAt}"`;
    if (request.headers['if-none-match'] === etag) {
      return reply.code(304).header('ETag', etag).send();
    }

    return sendAudio(reply, filePath, stats.size, etag, request.headers.range);
  });

  app.patch<{ Params: { id: string } }>('/api/sounds/:id', async (request) => {
    if (!request.auth) throw forbidden();
    if (dataLock.locked) throw locked(dataLock.currentReason ?? undefined);

    const body = patchSoundBodySchema.parse(request.body);
    const name = body.name !== undefined ? validateSoundName(body.name) : undefined;
    const tagIds = body.tagIds !== undefined ? assertTagsExist(db, body.tagIds) : undefined;
    const row = db.select().from(sounds).where(eq(sounds.id, request.params.id)).get();
    if (!row) throw notFound('Sound not found.');
    if (!canModify(request.auth.user.id, request.auth.isAdmin, row.createdBy)) {
      throw forbidden('You can only edit your own sounds.');
    }

    const now = Date.now();
    const nextName = name ?? row.name;
    db.update(sounds)
      .set({ name: nextName, updatedAt: now })
      .where(eq(sounds.id, row.id))
      .run();

    if (tagIds !== undefined) setSoundTags(db, row.id, tagIds);

    const uploader = db.select().from(users).where(eq(users.id, row.createdBy)).get();
    if (!uploader) throw notFound('The sound uploader no longer exists.');

    const updated = { ...row, name: nextName, updatedAt: now };
    const sound = toSoundDto(updated, uploader, getTagsForSound(db, row.id));
    realtime.emitSoundUpdated(sound);
    return { sound };
  });

  app.delete<{ Params: { id: string } }>('/api/sounds/:id', async (request, reply) => {
    if (!request.auth) throw forbidden();
    if (dataLock.locked) throw locked(dataLock.currentReason ?? undefined);

    const row = db.select().from(sounds).where(eq(sounds.id, request.params.id)).get();
    if (!row) throw notFound('Sound not found.');
    if (!canModify(request.auth.user.id, request.auth.isAdmin, row.createdBy)) {
      throw forbidden('You can only delete your own sounds.');
    }

    db.delete(sounds).where(eq(sounds.id, row.id)).run();
    bot.stopSound(row.id);
    await fs.rm(path.join(config.soundsDir, path.basename(row.fileName)), { force: true });
    realtime.emitSoundDeleted(row.id);
    return reply.code(204).send();
  });
};
