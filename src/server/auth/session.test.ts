import { afterEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client';
import { sessions } from '../db/schema';
import {
  cleanupExpiredSessions,
  createSession,
  deleteSession,
  getAuthContext,
  hashToken,
} from './session';
import {
  insertUser,
  makeTempDir,
  setupDb,
  TEST_ADMIN_ID,
  TEST_USER_ID,
  testConfig,
} from '../test-utils';

let handle: DbHandle | undefined;

afterEach(() => {
  handle?.sqlite.close();
  handle = undefined;
});

describe('sessions', () => {
  it('stores only a hash of the token and resolves the user', async () => {
    const config = testConfig(makeTempDir());
    handle = await setupDb(config);
    insertUser(handle, TEST_USER_ID, 'matas');

    const { token, expiresAt } = createSession(handle.db, TEST_USER_ID, 30);

    expect(token.length).toBeGreaterThan(20);
    expect(expiresAt).toBeGreaterThan(Date.now());

    const stored = handle.sqlite
      .prepare('SELECT token_hash FROM sessions')
      .get() as { token_hash: string };
    expect(stored.token_hash).toBe(hashToken(token));
    expect(stored.token_hash).not.toBe(token);

    const auth = getAuthContext(handle.db, config, token);
    expect(auth?.user.id).toBe(TEST_USER_ID);
    expect(auth?.isAdmin).toBe(false);
  });

  it('derives the admin flag from the environment list', async () => {
    const config = testConfig(makeTempDir());
    handle = await setupDb(config);
    insertUser(handle, TEST_ADMIN_ID, 'admin');

    const { token } = createSession(handle.db, TEST_ADMIN_ID, 30);
    expect(getAuthContext(handle.db, config, token)?.isAdmin).toBe(true);
  });

  it('rejects expired and deleted sessions', async () => {
    const config = testConfig(makeTempDir());
    handle = await setupDb(config);
    insertUser(handle, TEST_USER_ID);

    const { token } = createSession(handle.db, TEST_USER_ID, 30);

    handle.sqlite
      .prepare('UPDATE sessions SET expires_at = ?')
      .run(Date.now() - 1000);
    expect(getAuthContext(handle.db, config, token)).toBeNull();

    handle.db.delete(sessions).run();
    const fresh = createSession(handle.db, TEST_USER_ID, 30);
    expect(getAuthContext(handle.db, config, fresh.token)).not.toBeNull();
    deleteSession(handle.db, fresh.token);
    expect(getAuthContext(handle.db, config, fresh.token)).toBeNull();
  });

  it('cleans up expired sessions', async () => {
    const config = testConfig(makeTempDir());
    handle = await setupDb(config);
    insertUser(handle, TEST_USER_ID);

    createSession(handle.db, TEST_USER_ID, 30);
    handle.sqlite.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1);
    cleanupExpiredSessions(handle.db);

    const count = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM sessions')
      .get() as { count: number };
    expect(count.count).toBe(0);
  });
});
