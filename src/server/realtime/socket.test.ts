import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { createSession } from '../auth/session';
import type { AppConfig } from '../config';
import type { DbHandle } from '../db/client';
import { sounds } from '../db/schema';
import { eq } from 'drizzle-orm';
import type { BotService } from '../bot/service';
import type {
  BotPlayInput,
  BotPlayResult,
  BotStatus,
  UserVoiceChannel,
} from '../bot/types';
import { DataLock } from '../services/data-lock';
import { RealtimeService, type AppSocketServer, type SocketData } from '../services/realtime';
import { TokenBucketLimiter } from '../services/token-bucket';
import { setupRealtime } from './socket';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SoundPlayResult,
} from '../../shared/realtime';
import {
  insertSound,
  insertUser,
  makeTempDir,
  setupDb,
  TEST_USER_ID,
  testConfig,
} from '../test-utils';

class FakeBot implements BotService {
  readonly enabled = true;
  ready = true;
  channelId: string | null = null;
  channelName: string | null = null;
  activeVoices = 0;
  users = new Map<string, UserVoiceChannel>();
  result: BotPlayResult = { ok: true };
  played: BotPlayInput[] = [];
  stoppedSounds: string[] = [];
  stopAllCount = 0;

  start(): void {}
  isReady(): boolean {
    return this.ready;
  }
  getStatus(): BotStatus {
    return {
      enabled: this.enabled,
      ready: this.ready,
      channelId: this.channelId,
      channelName: this.channelName,
      activeVoices: this.activeVoices,
    };
  }
  getUserVoiceChannel(userId: string): UserVoiceChannel | null {
    return this.users.get(userId) ?? null;
  }
  async playSound(input: BotPlayInput): Promise<BotPlayResult> {
    this.played.push(input);
    return this.result;
  }
  stopSound(soundId: string): void {
    this.stoppedSounds.push(soundId);
  }
  stopAll(): void {
    this.stopAllCount += 1;
  }
  destroy(): void {}
}

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

interface TestContext {
  app: FastifyInstance;
  io: AppSocketServer;
  config: AppConfig;
  handle: DbHandle;
  bot: FakeBot;
  token: string;
  soundId: string;
}

let context: TestContext | undefined;
let client: TestSocket | undefined;

afterEach(async () => {
  if (client) {
    client.disconnect();
    client = undefined;
  }
  if (context) {
    context.io.close();
    await context.app.close();
    context.handle.sqlite.close();
    context = undefined;
  }
});

async function setup(): Promise<TestContext> {
  const config = testConfig(makeTempDir());
  const handle = await setupDb(config);
  insertUser(handle, TEST_USER_ID, 'owner');
  const token = createSession(handle.db, TEST_USER_ID, 30).token;
  const sound = insertSound(handle, config, {
    createdBy: TEST_USER_ID,
    name: 'Airhorn',
  });
  const bot = new FakeBot();

  const app = await createApp({
    config,
    db: handle.db,
    sqlite: handle.sqlite,
    realtime: new RealtimeService(),
    bot,
    dataLock: new DataLock(),
    uploadLimiter: new TokenBucketLimiter(10, 10 / 3600),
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
  }) as AppSocketServer;

  setupRealtime(io, {
    config,
    db: handle.db,
    bot,
    playLimiter: new TokenBucketLimiter(10, 5),
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  context = {
    app,
    io,
    config,
    handle,
    bot,
    token,
    soundId: sound.id,
  };
  return context;
}

function connect(ctx: TestContext): Promise<TestSocket> {
  const port = (ctx.app.server.address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const socket: TestSocket = createClient(
      `http://127.0.0.1:${port}`,
      {
        path: '/socket.io',
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { Cookie: `sid=${ctx.token}` },
      },
    );
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function play(
  socket: TestSocket,
  soundId: string,
): Promise<SoundPlayResult> {
  return new Promise((resolve) => {
    socket.emit(
      'sound:play',
      { soundId, clientEventId: randomUUID() },
      (result) => resolve(result),
    );
  });
}

function playCount(ctx: TestContext, soundId: string): number {
  const row = ctx.handle.db
    .select({ playCount: sounds.playCount })
    .from(sounds)
    .where(eq(sounds.id, soundId))
    .get();
  return row?.playCount ?? -1;
}

describe('sound:play routing', () => {
  it('plays locally when the user is not in a voice channel', async () => {
    const ctx = await setup();
    client = await connect(ctx);

    const result = await play(client, ctx.soundId);
    expect(result).toEqual({ ok: true, mode: 'local' });
    expect(ctx.bot.played).toHaveLength(0);
    expect(playCount(ctx, ctx.soundId)).toBe(1);
  });

  it('routes to Discord when the user is in a voice channel', async () => {
    const ctx = await setup();
    ctx.bot.users.set(TEST_USER_ID, { id: 'voice-1', name: 'music' });
    client = await connect(ctx);

    const result = await play(client, ctx.soundId);
    expect(result).toEqual({ ok: true, mode: 'discord' });
    expect(ctx.bot.played).toHaveLength(1);
    expect(ctx.bot.played[0]).toMatchObject({
      userId: TEST_USER_ID,
      soundId: ctx.soundId,
    });
    expect(ctx.bot.played[0]!.filePath.endsWith(`${ctx.soundId}.mp3`)).toBe(true);
    expect(playCount(ctx, ctx.soundId)).toBe(1);
  });

  it('passes bot errors through and does not count the play', async () => {
    const ctx = await setup();
    ctx.bot.users.set(TEST_USER_ID, { id: 'voice-2', name: 'other' });
    ctx.bot.result = {
      ok: false,
      code: 'BOT_IN_OTHER_CHANNEL',
      message: 'The bot is currently playing in #music.',
    };
    client = await connect(ctx);

    const result = await play(client, ctx.soundId);
    expect(result).toEqual(ctx.bot.result);
    expect(ctx.bot.played).toHaveLength(1);
    expect(playCount(ctx, ctx.soundId)).toBe(0);
  });

  it('falls back to local playback with a warning while the bot is not ready', async () => {
    const ctx = await setup();
    ctx.bot.ready = false;
    client = await connect(ctx);

    const result = await play(client, ctx.soundId);
    expect(result).toMatchObject({ ok: true, mode: 'local' });
    if (result.ok) {
      expect(result.warning).toContain('playing locally');
    }
    expect(ctx.bot.played).toHaveLength(0);
    expect(playCount(ctx, ctx.soundId)).toBe(1);
  });


  it('rejects invalid payloads and missing sounds without counting plays', async () => {
    const ctx = await setup();
    client = await connect(ctx);

    const invalid = await play(client, 'not-a-uuid');
    expect(invalid).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });

    const missing = await play(client, randomUUID());
    expect(missing).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(playCount(ctx, ctx.soundId)).toBe(0);
  });

  it('stops bot audio only when the user is in the bot channel', async () => {
    const ctx = await setup();
    ctx.bot.channelId = 'voice-1';
    ctx.bot.channelName = 'music';
    ctx.bot.users.set(TEST_USER_ID, { id: 'voice-1', name: 'music' });
    client = await connect(ctx);

    client.emit('sound:stop-all');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(ctx.bot.stopAllCount).toBe(1);

    ctx.bot.users.set(TEST_USER_ID, { id: 'voice-2', name: 'other' });
    client.emit('sound:stop-all');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(ctx.bot.stopAllCount).toBe(1);
  });
});
