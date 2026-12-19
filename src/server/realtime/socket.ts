import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { sounds } from '../db/schema';
import { parseSessionCookie, getAuthContext } from '../auth/session';
import type { AppSocketServer } from '../services/realtime';
import type { TokenBucketLimiter } from '../services/token-bucket';
import type { BotService } from '../bot/service';
import type { SoundPlayResult } from '../../shared/realtime';

export interface RealtimeDeps {
  config: AppConfig;
  db: AppDatabase;
  bot: BotService;
  playLimiter: TokenBucketLimiter;
}

const playPayloadSchema = z.object({
  soundId: z.string().uuid(),
  clientEventId: z.string().max(100).optional(),
});

export function setupRealtime(io: AppSocketServer, deps: RealtimeDeps): void {
  const { config, db, bot, playLimiter } = deps;

  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin && origin !== config.publicOrigin) {
      next(new Error('origin not allowed'));
      return;
    }

    const token = parseSessionCookie(socket.handshake.headers.cookie);
    const auth = getAuthContext(db, config, token);
    if (!auth) {
      next(new Error('unauthorized'));
      return;
    }

    socket.data.auth = auth;
    next();
  });

  io.on('connection', (socket) => {
    socket.on('sound:play', async (rawPayload, callback) => {
      const reply =
        typeof callback === 'function'
          ? callback
          : (_result: SoundPlayResult): void => undefined;

      const parsed = playPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        reply({
          ok: false,
          code: 'INVALID_PAYLOAD',
          message: 'Invalid sound request.',
        });
        return;
      }

      const auth = socket.data.auth;
      if (!playLimiter.take(auth.user.id)) {
        reply({
          ok: false,
          code: 'RATE_LIMITED',
          message: 'Slow down a little.',
        });
        return;
      }

      const row = db
        .select()
        .from(sounds)
        .where(eq(sounds.id, parsed.data.soundId))
        .get();

      if (!row) {
        reply({
          ok: false,
          code: 'NOT_FOUND',
          message: 'That sound no longer exists.',
        });
        return;
      }

      // The Discord bot is used when it is configured and ready and the user
      // is currently in a voice channel in the allowed guild. Otherwise the
      // browser plays the sound locally.
      if (!bot.enabled) {
        incrementPlayCount(db, row.id);
        reply({ ok: true, mode: 'local' });
        return;
      }

      if (!bot.isReady()) {
        incrementPlayCount(db, row.id);
        reply({
          ok: true,
          mode: 'local',
          warning: 'Discord bot is not connected right now — playing locally.',
        });
        return;
      }

      const voiceChannel = bot.getUserVoiceChannel(auth.user.id);
      if (!voiceChannel) {
        incrementPlayCount(db, row.id);
        reply({ ok: true, mode: 'local' });
        return;
      }

      const filePath = path.join(
        config.soundsDir,
        path.basename(row.fileName),
      );

      try {
        const result = await bot.playSound({
          userId: auth.user.id,
          soundId: row.id,
          filePath,
        });

        if (!result.ok) {
          reply(result);
          return;
        }

        incrementPlayCount(db, row.id);
        reply({ ok: true, mode: 'discord' });
      } catch (error) {
        console.error('Discord playback failed:', error);
        reply({
          ok: false,
          code: 'SOUND_PLAY_FAILED',
          message: 'Could not play the sound in Discord.',
        });
      }
    });

    socket.on('sound:stop-all', () => {
      const auth = socket.data.auth;
      if (!bot.enabled || !bot.isReady()) return;
      const status = bot.getStatus();
      const userChannel = bot.getUserVoiceChannel(auth.user.id);
      if (status.channelId && userChannel?.id === status.channelId) {
        bot.stopAll();
      }
    });
  });
}

function incrementPlayCount(db: AppDatabase, soundId: string): void {
  db.update(sounds)
    .set({ playCount: sql`${sounds.playCount} + 1` })
    .where(eq(sounds.id, soundId))
    .run();
}
