import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { sounds, users } from '../db/schema';
import { toUserSummary } from '../dto';
import { parseSessionCookie, getAuthContext } from '../auth/session';
import type { AppSocketServer } from '../services/realtime';
import type { TokenBucketLimiter } from '../services/token-bucket';
import { ROOM_NAME } from '../../shared/constants';
import type { RoomManager } from './room';

export interface RealtimeDeps {
  config: AppConfig;
  db: AppDatabase;
  room: RoomManager;
  playLimiter: TokenBucketLimiter;
}

const playPayloadSchema = z.object({
  soundId: z.string().uuid(),
  clientEventId: z.string().max(100).optional(),
});

export function setupRealtime(io: AppSocketServer, deps: RealtimeDeps): void {
  const { config, db, room, playLimiter } = deps;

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
    socket.data.joinedRoom = false;
    room.add(socket.id, toUserSummary(auth.user));
    next();
  });

  const broadcastState = (): void => {
    io.to(ROOM_NAME).emit('room:state', {
      participants: room.getParticipants(),
    });
  };

  io.on('connection', (socket) => {
    socket.on('room:join', async () => {
      if (!room.isJoined(socket.id)) {
        room.setJoined(socket.id, true);
        await socket.join(ROOM_NAME);
      }
      socket.emit('room:state', { participants: room.getParticipants() });
      broadcastState();
    });

    socket.on('room:leave', async () => {
      room.setJoined(socket.id, false);
      await socket.leave(ROOM_NAME);
      broadcastState();
      socket.emit('room:state', { participants: [] });
    });

    socket.on('sound:play', (rawPayload) => {
      if (!room.isJoined(socket.id)) {
        socket.emit('sound:error', {
          code: 'NOT_IN_ROOM',
          message: 'Join the room before playing sounds for everyone.',
        });
        return;
      }

      const parsed = playPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('sound:error', {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid sound request.',
        });
        return;
      }

      const auth = socket.data.auth;
      if (!playLimiter.take(auth.user.id)) {
        socket.emit('sound:error', {
          code: 'RATE_LIMITED',
          message: 'Slow down a little.',
        });
        return;
      }

      const row = db
        .select({ sound: sounds, uploader: users })
        .from(sounds)
        .innerJoin(users, eq(sounds.createdBy, users.id))
        .where(eq(sounds.id, parsed.data.soundId))
        .get();

      if (!row) {
        socket.emit('sound:error', {
          code: 'NOT_FOUND',
          message: 'That sound no longer exists.',
        });
        return;
      }

      db.update(sounds)
        .set({ playCount: sql`${sounds.playCount} + 1` })
        .where(eq(sounds.id, row.sound.id))
        .run();

      const playedBy = toUserSummary(auth.user);
      io.to(ROOM_NAME).emit('sound:play', {
        eventId: randomUUID(),
        soundId: row.sound.id,
        soundName: row.sound.name,
        durationMs: row.sound.durationMs,
        playedBy,
        playedAt: Date.now(),
      });
    });

    socket.on('disconnect', () => {
      const wasJoined = room.remove(socket.id);
      if (wasJoined) broadcastState();
    });
  });
}
