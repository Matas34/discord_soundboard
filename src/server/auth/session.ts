import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { parse as parseCookie } from 'cookie';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import { isAdmin } from '../config';
import type { AppDatabase } from '../db/client';
import { sessions, users, type SessionRow, type UserRow } from '../db/schema';
import { SOUND_COOKIE } from '../../shared/constants';

export interface AuthContext {
  user: UserRow;
  session: SessionRow;
  isAdmin: boolean;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(
  db: AppDatabase,
  userId: string,
  ttlDays: number,
): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = now + ttlDays * 24 * 60 * 60 * 1000;

  db.insert(sessions)
    .values({
      tokenHash: hashToken(token),
      userId,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
    })
    .run();

  return { token, expiresAt };
}

export function getAuthContext(
  db: AppDatabase,
  config: AppConfig,
  token: string | undefined,
): AuthContext | null {
  if (!token) return null;

  const tokenHash = hashToken(token);
  const now = Date.now();

  const row = db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .get();

  if (!row) return null;

  if (now - row.session.lastSeenAt > 5 * 60 * 1000) {
    db.update(sessions)
      .set({ lastSeenAt: now })
      .where(eq(sessions.tokenHash, tokenHash))
      .run();
  }

  return {
    session: row.session,
    user: row.user,
    isAdmin: isAdmin(config, row.user.id),
  };
}

export function deleteSession(db: AppDatabase, token: string | undefined): void {
  if (!token) return;
  db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
}

export function cleanupExpiredSessions(db: AppDatabase): void {
  db.delete(sessions).where(lte(sessions.expiresAt, Date.now())).run();
}

export function parseSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const cookies = parseCookie(cookieHeader);
  return cookies[SOUND_COOKIE];
}

export function getRequestSessionToken(request: FastifyRequest): string | undefined {
  return request.cookies[SOUND_COOKIE];
}

export function tokensEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
