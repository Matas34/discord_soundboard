import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { createApp } from '../app';
import { createSession } from '../auth/session';
import type { DbHandle } from '../db/client';
import { sounds } from '../db/schema';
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

  it('edits existing sounds through edit drafts with owner/admin rules', async () => {
    const { app: server, config, handle: dbHandle, tokens } = await setup();
    const mp3Path = path.join(config.tmpDir, 'source.mp3');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '64k',
        mp3Path,
      ],
      { stdio: 'ignore' },
    );
    const sound = insertSound(dbHandle, config, {
      createdBy: TEST_USER_ID,
      name: 'Old name',
      contents: fs.readFileSync(mp3Path),
    });

    const tagResponse = await server.inject({
      method: 'POST',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { name: 'Keep' },
    });
    expect(tagResponse.statusCode).toBe(201);
    const tagId = tagResponse.json().tag.id as string;

    const forbiddenDraft = await server.inject({
      method: 'POST',
      url: `/api/sounds/${sound.id}/draft`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(forbiddenDraft.statusCode).toBe(403);

    const draftResponse = await server.inject({
      method: 'POST',
      url: `/api/sounds/${sound.id}/draft`,
      headers: { cookie: `sid=${tokens.owner}` },
    });
    expect(draftResponse.statusCode).toBe(201);
    const draft = draftResponse.json().draft as { id: string; durationMs: number };

    const finalizeEditDraft = await server.inject({
      method: 'POST',
      url: `/api/sounds/drafts/${draft.id}/finalize`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: {
        name: 'Should fail',
        segments: [{ startSeconds: 0, endSeconds: draft.durationMs / 1000 }],
      },
    });
    expect(finalizeEditDraft.statusCode).toBe(400);

    const fullClip = [{ startSeconds: 0, endSeconds: draft.durationMs / 1000 }];
    const metadataOnly = await server.inject({
      method: 'POST',
      url: `/api/sounds/${sound.id}/update`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: {
        draftId: draft.id,
        name: 'New name',
        segments: fullClip,
        tagIds: [tagId],
      },
    });
    expect(metadataOnly.statusCode).toBe(200);
    expect(metadataOnly.json().sound.name).toBe('New name');
    expect(metadataOnly.json().sound.id).toBe(sound.id);
    expect(metadataOnly.json().sound.tags.map((tag: { id: string }) => tag.id)).toEqual([
      tagId,
    ]);
    expect(
      dbHandle.db
        .select()
        .from(sounds)
        .where(eq(sounds.id, sound.id))
        .get()?.fileName,
    ).toBe(sound.fileName);
    expect(fs.existsSync(path.join(config.soundsDir, sound.fileName))).toBe(true);

    const reusedDraft = await server.inject({
      method: 'POST',
      url: `/api/sounds/${sound.id}/update`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: {
        draftId: draft.id,
        name: 'Again',
        segments: fullClip,
      },
    });
    expect(reusedDraft.statusCode).toBe(404);

    const secondDraftResponse = await server.inject({
      method: 'POST',
      url: `/api/sounds/${sound.id}/draft`,
      headers: { cookie: `sid=${tokens.admin}` },
    });
    expect(secondDraftResponse.statusCode).toBe(201);
    const secondDraft = secondDraftResponse.json().draft as {
      id: string;
      durationMs: number;
    };

    const audioUpdate = await server.inject({
      method: 'POST',
      url: `/api/sounds/${sound.id}/update`,
      headers: { cookie: `sid=${tokens.admin}` },
      payload: {
        draftId: secondDraft.id,
        name: 'Boosted',
        segments: [{ startSeconds: 0, endSeconds: secondDraft.durationMs / 1000 }],
        boostMultiplier: 2,
        tagIds: [],
      },
    });
    expect(audioUpdate.statusCode).toBe(200);
    expect(audioUpdate.json().sound.name).toBe('Boosted');
    expect(audioUpdate.json().sound.tags).toEqual([]);

    const updatedRow = dbHandle.db
      .select()
      .from(sounds)
      .where(eq(sounds.id, sound.id))
      .get();
    expect(updatedRow?.fileName).not.toBe(sound.fileName);
    expect(fs.existsSync(path.join(config.soundsDir, sound.fileName))).toBe(false);
    expect(fs.existsSync(path.join(config.soundsDir, updatedRow!.fileName))).toBe(true);
  });

  it('creates, lists, and deletes tags for any authenticated user', async () => {
    const { app: server, tokens } = await setup();

    const unauthorized = await server.inject({
      method: 'GET',
      url: '/api/tags',
    });
    expect(unauthorized.statusCode).toBe(401);

    const create = await server.inject({
      method: 'POST',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { name: '  Funny  ' },
    });
    expect(create.statusCode).toBe(201);
    const funny = create.json().tag as { id: string; name: string };
    expect(funny.name).toBe('Funny');

    const duplicate = await server.inject({
      method: 'POST',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.other}` },
      payload: { name: 'funny' },
    });
    expect(duplicate.statusCode).toBe(409);

    const empty = await server.inject({
      method: 'POST',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { name: '   ' },
    });
    expect(empty.statusCode).toBe(400);

    const second = await server.inject({
      method: 'POST',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.other}` },
      payload: { name: 'Loud' },
    });
    expect(second.statusCode).toBe(201);

    const list = await server.inject({
      method: 'GET',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.owner}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().tags.map((tag: { name: string }) => tag.name)).toEqual([
      'Funny',
      'Loud',
    ]);

    const rename = await server.inject({
      method: 'PATCH',
      url: `/api/tags/${funny.id}`,
      headers: { cookie: `sid=${tokens.other}` },
      payload: { name: 'Hilarious' },
    });
    expect(rename.statusCode).toBe(200);
    expect(rename.json().tag).toEqual({ id: funny.id, name: 'Hilarious' });

    const renameDuplicate = await server.inject({
      method: 'PATCH',
      url: `/api/tags/${second.json().tag.id}`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { name: 'hilarious' },
    });
    expect(renameDuplicate.statusCode).toBe(409);

    const renameEmpty = await server.inject({
      method: 'PATCH',
      url: `/api/tags/${funny.id}`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { name: '  ' },
    });
    expect(renameEmpty.statusCode).toBe(400);

    const remove = await server.inject({
      method: 'DELETE',
      url: `/api/tags/${funny.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(remove.statusCode).toBe(204);

    const after = await server.inject({
      method: 'GET',
      url: '/api/tags',
      headers: { cookie: `sid=${tokens.owner}` },
    });
    expect(after.json().tags.map((tag: { name: string }) => tag.name)).toEqual(['Loud']);
  });

  it('applies tags to sounds and filters by tag', async () => {
    const { app: server, config, handle: dbHandle, tokens } = await setup();
    const airhorn = insertSound(dbHandle, config, {
      createdBy: TEST_USER_ID,
      name: 'Airhorn',
    });
    const boom = insertSound(dbHandle, config, {
      createdBy: TEST_USER_ID,
      name: 'Boom',
    });

    const createTag = async (name: string): Promise<{ id: string; name: string }> => {
      const response = await server.inject({
        method: 'POST',
        url: '/api/tags',
        headers: { cookie: `sid=${tokens.owner}` },
        payload: { name },
      });
      expect(response.statusCode).toBe(201);
      return response.json().tag;
    };
    const funny = await createTag('Funny');
    const loud = await createTag('Loud');

    const forbidden = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${airhorn.id}`,
      headers: { cookie: `sid=${tokens.other}` },
      payload: { tagIds: [funny.id] },
    });
    expect(forbidden.statusCode).toBe(403);

    const invalid = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${airhorn.id}`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { tagIds: ['00000000-0000-0000-0000-000000000000'] },
    });
    expect(invalid.statusCode).toBe(400);

    const tagAirhorn = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${airhorn.id}`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { tagIds: [funny.id, loud.id] },
    });
    expect(tagAirhorn.statusCode).toBe(200);
    expect(tagAirhorn.json().sound.tags.map((tag: { name: string }) => tag.name)).toEqual([
      'Funny',
      'Loud',
    ]);

    const tagBoom = await server.inject({
      method: 'PATCH',
      url: `/api/sounds/${boom.id}`,
      headers: { cookie: `sid=${tokens.owner}` },
      payload: { tagIds: [loud.id] },
    });
    expect(tagBoom.statusCode).toBe(200);

    const byFunny = await server.inject({
      method: 'GET',
      url: `/api/sounds?tagIds=${funny.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(byFunny.statusCode).toBe(200);
    expect(byFunny.json().sounds.map((sound: { id: string }) => sound.id)).toEqual([
      airhorn.id,
    ]);
    expect(
      byFunny.json().sounds[0].tags.map((tag: { name: string }) => tag.name),
    ).toEqual(['Funny', 'Loud']);

    const byLoud = await server.inject({
      method: 'GET',
      url: `/api/sounds?tagIds=${loud.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(byLoud.json().sounds).toHaveLength(2);

    const byBothTags = await server.inject({
      method: 'GET',
      url: `/api/sounds?tagIds=${funny.id},${loud.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(byBothTags.statusCode).toBe(200);
    expect(byBothTags.json().sounds.map((sound: { id: string }) => sound.id)).toEqual([
      airhorn.id,
    ]);

    const searchAndTag = await server.inject({
      method: 'GET',
      url: `/api/sounds?search=Boom&tagIds=${funny.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(searchAndTag.json().sounds).toEqual([]);

    const removeTag = await server.inject({
      method: 'DELETE',
      url: `/api/tags/${funny.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(removeTag.statusCode).toBe(204);

    const afterDelete = await server.inject({
      method: 'GET',
      url: `/api/sounds?tagIds=${loud.id}`,
      headers: { cookie: `sid=${tokens.other}` },
    });
    expect(afterDelete.json().sounds).toHaveLength(2);
    expect(
      afterDelete.json().sounds[0].tags.map((tag: { name: string }) => tag.name),
    ).toEqual(['Loud']);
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
