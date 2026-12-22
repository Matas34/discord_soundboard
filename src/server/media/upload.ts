import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { sounds, type SoundRow } from '../db/schema';
import { badRequest, unprocessable } from '../http/errors';
import {
  EQ_BANDS,
  EQ_MAX_GAIN_DB,
  EQ_MIN_GAIN_DB,
  MAX_BOOST_MULTIPLIER,
  MIN_BOOST_MULTIPLIER,
  type ClipSegment,
} from '../../shared/types';
import type { SoundDraft } from './drafts';
import {
  clipMp3Segments,
  measureClipLoudness,
  probeMedia,
  transcodeToMp3,
  type ClipLoudness,
} from './ffmpeg';

export const ALLOWED_EXTENSIONS = new Set([
  '.mp3',
  '.mp4',
  '.m4a',
  '.wav',
  '.ogg',
  '.opus',
  '.webm',
]);

export const MIN_CLIP_DURATION_SECONDS = 0.2;

export function normalizeSoundName(raw: string | undefined, fallbackFile: string): string {
  const withoutExtension = path.basename(fallbackFile, path.extname(fallbackFile));
  const candidate = (raw ?? '').trim() || withoutExtension.trim() || 'Untitled';
  const collapsed = candidate.replace(/\s+/g, ' ');
  return collapsed.slice(0, 100);
}

export function validateSoundName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) throw badRequest('Sound name cannot be empty.', 'INVALID_NAME');
  if (name.length > 100) throw badRequest('Sound name must be 100 characters or less.', 'INVALID_NAME');
  return name;
}

export interface CreateDraftInput {
  config: AppConfig;
  inputPath: string;
  originalFileName: string;
  requestedName?: string;
  userId: string;
}

/**
 * Converts the uploaded file to a normalized MP3 and keeps it in the temporary
 * directory. Nothing is added to the library until the user confirms a clip.
 */
export async function createDraftFromUpload(input: CreateDraftInput): Promise<SoundDraft> {
  const { config, inputPath, originalFileName, requestedName, userId } = input;
  const probe = await probeMedia(inputPath);

  if (probe.durationSeconds > config.maxSourceDurationSeconds + 0.05) {
    throw unprocessable(
      `Files must be ${config.maxSourceDurationSeconds} seconds or shorter.`,
      'TOO_LONG',
    );
  }

  const id = randomUUID();
  const draftPath = path.join(config.tmpDir, `draft-${id}.mp3`);

  try {
    await transcodeToMp3(inputPath, draftPath, config.maxSourceDurationSeconds);
    const outputProbe = await probeMedia(draftPath);

    if (outputProbe.durationSeconds > config.maxSourceDurationSeconds + 0.5) {
      throw unprocessable(
        `Files must be ${config.maxSourceDurationSeconds} seconds or shorter.`,
        'TOO_LONG',
      );
    }

    return {
      id,
      userId,
      filePath: draftPath,
      name: normalizeSoundName(requestedName, originalFileName),
      originalFileName,
      durationMs: Math.max(1, Math.round(outputProbe.durationSeconds * 1000)),
      createdAt: Date.now(),
    };
  } catch (error) {
    await fs.rm(draftPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export interface ValidatedClipRange {
  startSeconds: number;
  endSeconds: number;
}

export function validateClipRange(
  startSeconds: number,
  endSeconds: number,
  sourceDurationSeconds: number,
  maxDurationSeconds: number,
): ValidatedClipRange {
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) {
    throw badRequest('Choose a valid clip range.', 'INVALID_CLIP');
  }

  if (startSeconds < 0) {
    throw badRequest('The clip must start at or after 0 seconds.', 'INVALID_CLIP');
  }

  if (endSeconds <= startSeconds) {
    throw badRequest('The clip must end after it starts.', 'INVALID_CLIP');
  }

  const sourceEnd = Math.max(0, sourceDurationSeconds);
  const start = Math.min(startSeconds, sourceEnd);
  const end = Math.min(endSeconds, sourceEnd);
  const length = end - start;
  const minLength = Math.min(MIN_CLIP_DURATION_SECONDS, sourceEnd);

  if (length < minLength) {
    throw badRequest(
      `The clip must be at least ${MIN_CLIP_DURATION_SECONDS} seconds long.`,
      'INVALID_CLIP',
    );
  }

  if (length > maxDurationSeconds + 0.05) {
    throw unprocessable(
      `Clips must be ${maxDurationSeconds} seconds or shorter.`,
      'TOO_LONG',
    );
  }

  return { startSeconds: start, endSeconds: end };
}

export function validateClipSegments(
  segments: ClipSegment[],
  sourceDurationSeconds: number,
  maxDurationSeconds: number,
): ClipSegment[] {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw badRequest('Choose at least one part to keep.', 'INVALID_CLIP');
  }

  if (segments.length > 50) {
    throw badRequest('Too many kept sections.', 'INVALID_CLIP');
  }

  const normalized = segments
    .map((segment) =>
      validateClipRange(
        segment.startSeconds,
        segment.endSeconds,
        sourceDurationSeconds,
        maxDurationSeconds,
      ),
    )
    .sort((a, b) => a.startSeconds - b.startSeconds);

  for (let index = 1; index < normalized.length; index += 1) {
    const previous = normalized[index - 1]!;
    const current = normalized[index]!;
    if (current.startSeconds < previous.endSeconds - 0.001) {
      throw badRequest('Kept sections cannot overlap.', 'INVALID_CLIP');
    }
  }

  const totalSeconds = normalized.reduce(
    (sum, segment) => sum + (segment.endSeconds - segment.startSeconds),
    0,
  );
  if (totalSeconds > maxDurationSeconds + 0.05) {
    throw unprocessable(
      `Clips must be ${maxDurationSeconds} seconds or shorter.`,
      'TOO_LONG',
    );
  }

  return normalized;
}

export function validateBoostMultiplier(multiplier: number | undefined): number {
  const value = multiplier ?? 1;
  if (
    !Number.isFinite(value) ||
    value < MIN_BOOST_MULTIPLIER ||
    value > MAX_BOOST_MULTIPLIER
  ) {
    throw badRequest(
      `Volume multiplier must be between ${MIN_BOOST_MULTIPLIER}× and ${MAX_BOOST_MULTIPLIER}×.`,
      'INVALID_BOOST',
    );
  }
  return Math.round(value * 100) / 100;
}

export function validateEqGainsDb(eqGainsDb: number[] | undefined): number[] {
  if (eqGainsDb === undefined) return EQ_BANDS.map(() => 0);

  if (!Array.isArray(eqGainsDb) || eqGainsDb.length !== EQ_BANDS.length) {
    throw badRequest(
      'The frequency curve must provide a gain for each frequency band.',
      'INVALID_EQ',
    );
  }

  return eqGainsDb.map((gainDb) => {
    if (
      !Number.isFinite(gainDb) ||
      gainDb < EQ_MIN_GAIN_DB ||
      gainDb > EQ_MAX_GAIN_DB
    ) {
      throw badRequest(
        `Frequency curve gains must be between ${EQ_MIN_GAIN_DB} and ${EQ_MAX_GAIN_DB} dB.`,
        'INVALID_EQ',
      );
    }
    return Math.round(gainDb * 10) / 10;
  });
}

export interface MeasureDraftLoudnessInput {
  config: AppConfig;
  draft: SoundDraft;
  segments: ClipSegment[];
  eqGainsDb?: number[];
}

/**
 * Measures the loudness of the selected draft sections with the frequency
 * curve applied. The boost multiplier is intentionally left out so the UI can
 * show the effect of changing it immediately.
 */
export async function measureDraftLoudness(
  input: MeasureDraftLoudnessInput,
): Promise<ClipLoudness> {
  const { config, draft, segments, eqGainsDb } = input;
  const probe = await probeMedia(draft.filePath);
  const validatedSegments = validateClipSegments(
    segments,
    probe.durationSeconds,
    config.maxOutputDurationSeconds,
  );
  const validatedEqGainsDb = validateEqGainsDb(eqGainsDb);
  return measureClipLoudness(draft.filePath, validatedSegments, validatedEqGainsDb);
}

export interface FinalizeDraftInput {
  db: AppDatabase;
  config: AppConfig;
  draft: SoundDraft;
  requestedName?: string;
  segments: ClipSegment[];
  boostMultiplier?: number;
  eqGainsDb?: number[];
}

/**
 * Cuts the requested sections out of a draft, joins the kept parts, applies
 * the requested frequency curve and volume multiplier, stores the result as a
 * sound, and returns the new library row. The draft itself is removed by the
 * route after success.
 */
export async function finalizeDraft(input: FinalizeDraftInput): Promise<SoundRow> {
  const { db, config, draft, requestedName, segments, boostMultiplier, eqGainsDb } =
    input;
  const probe = await probeMedia(draft.filePath);
  const validatedSegments = validateClipSegments(
    segments,
    probe.durationSeconds,
    config.maxOutputDurationSeconds,
  );
  const validatedBoostMultiplier = validateBoostMultiplier(boostMultiplier);
  const validatedEqGainsDb = validateEqGainsDb(eqGainsDb);

  const soundId = randomUUID();
  const tempOutput = path.join(config.tmpDir, `${soundId}.mp3`);
  const finalPath = path.join(config.soundsDir, `${soundId}.mp3`);

  try {
    await clipMp3Segments(
      draft.filePath,
      tempOutput,
      validatedSegments,
      validatedBoostMultiplier,
      validatedEqGainsDb,
    );

    const outputProbe = await probeMedia(tempOutput);

    if (outputProbe.durationSeconds > config.maxOutputDurationSeconds + 0.5) {
      throw unprocessable(
        `Clips must be ${config.maxOutputDurationSeconds} seconds or shorter.`,
        'TOO_LONG',
      );
    }

    const stats = await fs.stat(tempOutput);
    await fs.rename(tempOutput, finalPath);

    const now = Date.now();
    const row: SoundRow = {
      id: soundId,
      name: normalizeSoundName(requestedName ?? draft.name, draft.originalFileName),
      fileName: `${soundId}.mp3`,
      durationMs: Math.max(1, Math.round(outputProbe.durationSeconds * 1000)),
      sizeBytes: stats.size,
      createdBy: draft.userId,
      createdAt: now,
      updatedAt: now,
      playCount: 0,
    };

    try {
      db.insert(sounds).values(row).run();
    } catch (error) {
      await fs.rm(finalPath, { force: true });
      throw error;
    }

    return row;
  } catch (error) {
    await fs.rm(tempOutput, { force: true }).catch(() => undefined);
    throw error;
  }
}

export interface UpdateSoundFromDraftInput {
  db: AppDatabase;
  config: AppConfig;
  draft: SoundDraft;
  sound: SoundRow;
  requestedName?: string;
  segments: ClipSegment[];
  boostMultiplier?: number;
  eqGainsDb?: number[];
}

function isUnchangedClip(
  segments: ClipSegment[],
  sourceDurationSeconds: number,
  boostMultiplier: number,
  eqGainsDb: number[],
): boolean {
  if (boostMultiplier !== 1) return false;
  if (eqGainsDb.some((gainDb) => gainDb !== 0)) return false;
  if (segments.length !== 1) return false;
  const segment = segments[0];
  if (!segment) return false;
  return (
    Math.abs(segment.startSeconds) <= 0.01 &&
    Math.abs(segment.endSeconds - sourceDurationSeconds) <= 0.05
  );
}

/**
 * Re-processes a draft copied from an existing sound and writes the result back
 * onto that sound. When the clip, frequency curve, and multiplier are untouched
 * the audio file is kept as-is, so renaming or retagging does not re-encode.
 */
export async function updateSoundFromDraft(
  input: UpdateSoundFromDraftInput,
): Promise<SoundRow> {
  const {
    db,
    config,
    draft,
    sound,
    requestedName,
    segments,
    boostMultiplier,
    eqGainsDb,
  } = input;
  const probe = await probeMedia(draft.filePath);
  const validatedSegments = validateClipSegments(
    segments,
    probe.durationSeconds,
    config.maxOutputDurationSeconds,
  );
  const validatedBoostMultiplier = validateBoostMultiplier(boostMultiplier);
  const validatedEqGainsDb = validateEqGainsDb(eqGainsDb);
  const name = validateSoundName(requestedName ?? sound.name);
  const now = Date.now();

  if (
    isUnchangedClip(
      validatedSegments,
      probe.durationSeconds,
      validatedBoostMultiplier,
      validatedEqGainsDb,
    )
  ) {
    db.update(sounds)
      .set({ name, updatedAt: now })
      .where(eq(sounds.id, sound.id))
      .run();
    return { ...sound, name, updatedAt: now };
  }

  const newFileId = randomUUID();
  const tempOutput = path.join(config.tmpDir, `${newFileId}.mp3`);
  const newFileName = `${newFileId}.mp3`;
  const newPath = path.join(config.soundsDir, newFileName);

  try {
    await clipMp3Segments(
      draft.filePath,
      tempOutput,
      validatedSegments,
      validatedBoostMultiplier,
      validatedEqGainsDb,
    );

    const outputProbe = await probeMedia(tempOutput);

    if (outputProbe.durationSeconds > config.maxOutputDurationSeconds + 0.5) {
      throw unprocessable(
        `Clips must be ${config.maxOutputDurationSeconds} seconds or shorter.`,
        'TOO_LONG',
      );
    }

    const stats = await fs.stat(tempOutput);
    const durationMs = Math.max(1, Math.round(outputProbe.durationSeconds * 1000));
    const sizeBytes = stats.size;
    await fs.rename(tempOutput, newPath);

    const updatedRow: SoundRow = {
      ...sound,
      name,
      fileName: newFileName,
      durationMs,
      sizeBytes,
      updatedAt: now,
    };

    try {
      db.update(sounds)
        .set({ name, fileName: newFileName, durationMs, sizeBytes, updatedAt: now })
        .where(eq(sounds.id, sound.id))
        .run();
    } catch (error) {
      await fs.rm(newPath, { force: true });
      throw error;
    }

    await fs
      .rm(path.join(config.soundsDir, path.basename(sound.fileName)), { force: true })
      .catch(() => undefined);

    return updatedRow;
  } catch (error) {
    await fs.rm(tempOutput, { force: true }).catch(() => undefined);
    throw error;
  }
}
