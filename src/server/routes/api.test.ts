import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../app';
import { createSession } from '../auth/session';
import type { DbHandle } from '../db/client';
import { DisabledBotService } from '../bot/service';
import { DataLock } from '../services/data-lock';
import { RealtimeService } from '../services/realtime';
import { TokenBucketLimiter } from '../services/token-bucket';
import type { AppConfig } from '../config';
import {
  insertSound,
  insertUser,
  makeTempDir,
  setupDb,
  TEST_ADMIN_ID,
  TEST_OTHER_ID,
  TEST_USER_ID,
  testConfig,
} from '../test-utils';

let app: FastifyInstance | undefined;
let handle: DbHandle | undefined;

afterEach(async () => {
  if (app) await app.close();
  app = undefined;
  if (handle) handle.sqlite.close();
  handle = undefined;
});

async function setup(): Promise<{
  app: FastifyInstance;
  config: AppConfig;
  handle: DbHandle;
  tokens: { owner: string; other: string; admin: string };
}> {
  const config = testConfig(makeTempDir());
  const dbHandle = await setupDb(config);
  handle = dbHandle;

  insertUser(dbHandle, TEST_USER_ID, 'owner');
  insertUser(dbHandle, TEST_OTHER_ID, 'other');
  insertUser(dbHandle, TEST_ADMIN_ID, 'admin');

  const tokens = {
    owner: createSession(dbHandle.db, TEST_USER_ID, 30).token,
    other: createSession(dbHandle.db, TEST_OTHER_ID, 30).token,
    admin: createSession(dbHandle.db, TEST_ADMIN_ID, 30).token,
  };

  app = await createApp({
    config,
    db: dbHandle.db,
    sqlite: dbHandle.sqlite,
    realtime: new RealtimeService(),
    bot: new DisabledBotService(),
    dataLock: new DataLock(),
    uploadLimiter: new TokenBucketLimiter(10, 10 / 3600),
  });

  return { app, config, handle: dbHandle, tokens };
}

describe('HTTP API permissions and auth', () => {
  it('reports health without a session and rejects protected routes', async () => {
    const { app: server } = await setup();

    const health = await server.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });

    const me = await server.inject({ method: 'GET', url: '/api/me' });
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('UNAUTHORIZED');

    const sounds = await server.inject({ method: 'GET', url: '/api/sounds' });
    expect(sounds.statusCode).toBe(401);
  });

  it('enforces owner/admin rules for rename and delete', async () => {
    const { app: server, config, handle: dbHandle, tokens } = await setup();
    const sound = insertSound(dbHandle, config, {
      createdBy: TEST_USER_ID,
      name: 'Airhorn',
    });

    const asOther = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${sound.id}`,
      headers: { cookie: `sid=${tokens.other}` },
      payload: { name: 'Hijacked' },
    });
    expect(asOther.statusCode).toBe(403);

    const asOwner = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${sound.id}`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { name: 'Renamed' },
    });
    expect(asOwner.statusCode).toBe(200);
    expect(asOwner.json().sound.name).toBe('Renamed');

    const asAdmin = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${sound.id}`,
      headers: { cookie: `sid=${tokens.admin}` },
      payload: { name: 'Admin Rename' },
    });
    expect(asAdmin.statusCode).toBe(200);
    expect(asAdmin.json().sound.uploader.id).toBe(TEST_USER_ID);

    const list = await server.inject({
      method: 'GET',
      url: '/api/sounds',
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().sounds).toHaveLength(1);
    expect(list.json().sounds[0].name).toBe('Admin Rename');

    const deleteByOther = await server.inject({
      method: 'DELETE',
      url: `/api/sounds/${sound.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(deleteByOther.statusCode).toBe(403);

    const deleteByAdmin = await server.inject({
      method: 'DELETE',
      url: `/api/sounds/${sound.id}`,
      headers: { cookie: `sid=${tokens.admin}` },
    });
    expect(deleteByAdmin.statusCode).toBe(204);
    expect(fs.existsSync(path.join(config.soundsDir, sound.fileName))).toBe(false);
  });

  it('streams audio only to authenticated users and supports ranges', async () => {
    const { app: server, config, handle: dbHandle, tokens } = await setup();
    const sound = insertSound(dbHandle, config, {
      createdBy: TEST_USER_ID,
      contents: Buffer.from('0123456789abcdef'),
    });

    const unauthorized = await server.inject({
      method: 'GET',
      url: `/api/sounds/${sound.id}/audio`,
    });
    expect(unauthorized.statusCode).toBe(401);

    const full = await server.inject({
      method: 'GET',
      url: `/api/sounds/${sound.id}/audio`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toContain('audio/mpeg');
    expect(full.rawPayload.toString()).toBe('0123456789abcdef');

    const range = await server.inject({
      method: 'GET',
      url: `/api/sounds/${sound.id}/audio`,
      headers: { cookie: `sid=${tokens.other}`, range: 'bytes=2-5' },
    });
    expect(range.statusCode).toBe(206);
    expect(range.headers['content-range']).toBe('bytes 2-5/16');
    expect(range.rawPayload.toString()).toBe('2345');
  });

  it('restricts admin overview to admins', async () => {
    const { app: server, tokens } = await setup();

    const forbidden = await server.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { cookie: `sid=${tokens.owner}` },
    });
    expect(forbidden.statusCode).toBe(403);

    const allowed = await server.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { cookie: `sid=${tokens.admin}` },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().userCount).toBe(3);
  });

  it('logs out by deleting the session', async () => {
    const { app: server, tokens } = await setup();

    const logout = await server.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `sid=${tokens.owner}` },
    });
    expect(logout.statusCode).toBe(204);

    const me = await server.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: `sid=${tokens.owner}` },
    });
    expect(me.statusCode).toBe(401);
  });
});
