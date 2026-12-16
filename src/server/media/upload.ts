import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { sounds, type SoundRow } from '../db/schema';
import { badRequest, unprocessable } from '../http/errors';
import { probeMedia, transcodeToMp3 } from './ffmpeg';

export const ALLOWED_EXTENSIONS = new Set([
  '.mp3',
  '.mp4',
  '.m4a',
  '.wav',
  '.ogg',
  '.opus',
  '.webm',
]);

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

export interface CreateSoundInput {
  db: AppDatabase;
  config: AppConfig;
  inputPath: string;
  originalFileName: string;
  requestedName?: string;
  userId: string;
}

export async function createSoundFromUpload(input: CreateSoundInput): Promise<SoundRow> {
  const { db, config, inputPath, originalFileName, requestedName, userId } = input;
  const probe = await probeMedia(inputPath);

  if (probe.durationSeconds > config.maxOutputDurationSeconds + 0.05) {
    throw unprocessable(
      `Sounds must be ${config.maxOutputDurationSeconds} seconds or shorter.`,
      'TOO_LONG',
    );
  }

  const soundId = randomUUID();
  const tempOutput = path.join(config.tmpDir, `${soundId}.mp3`);
  const finalPath = path.join(config.soundsDir, `${soundId}.mp3`);

  try {
    await transcodeToMp3(inputPath, tempOutput, config.maxOutputDurationSeconds);
    const outputProbe = await probeMedia(tempOutput);

    if (outputProbe.durationSeconds > config.maxOutputDurationSeconds + 0.5) {
      throw unprocessable(
        `Sounds must be ${config.maxOutputDurationSeconds} seconds or shorter.`,
        'TOO_LONG',
      );
    }

    const stats = await fs.stat(tempOutput);
    await fs.rename(tempOutput, finalPath);

    const now = Date.now();
    const row: SoundRow = {
      id: soundId,
      name: normalizeSoundName(requestedName, originalFileName),
      fileName: `${soundId}.mp3`,
      durationMs: Math.round(outputProbe.durationSeconds * 1000),
      sizeBytes: stats.size,
      createdBy: userId,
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
    await fs.rm(tempOutput, { force: true });
    throw error;
  }
}
