import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AppConfig } from '../config';
import type { AppDatabase } from '../db/client';
import { users } from '../db/schema';
import { OAUTH_STATE_COOKIE, OAUTH_VERIFIER_COOKIE, SOUND_COOKIE } from '../../shared/constants';
import { toUserSummary } from '../dto';
import { AppError, unauthorized } from '../http/errors';
import {
  buildAuthorizeUrl,
  exchangeCode,
  fetchDiscordUser,
  isGuildMember,
} from './discord';
import {
  cleanupExpiredSessions,
  createSession,
  deleteSession,
  getRequestSessionToken,
} from './session';
import { requireAuth } from './guards';

export interface AuthRoutesOptions {
  config: AppConfig;
  db: AppDatabase;
}

function redirect(reply: FastifyReply, location: string): void {
  reply.code(302).header('Location', location).send();
}

function oauthCookieOptions(config: AppConfig) {
  return {
    path: '/api/auth',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
    maxAge: 10 * 60,
  };
}

function sessionCookieOptions(config: AppConfig) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
    maxAge: config.sessionTtlDays * 24 * 60 * 60,
  };
}

export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (app, options) => {
  const { config, db } = options;

  app.get(
    '/api/auth/discord',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      const state = randomBytes(24).toString('base64url');
      const verifier = randomBytes(40).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');

      reply.setCookie(OAUTH_STATE_COOKIE, state, {
        ...oauthCookieOptions(config),
        signed: true,
      });
      reply.setCookie(OAUTH_VERIFIER_COOKIE, verifier, {
        ...oauthCookieOptions(config),
        signed: true,
      });

      redirect(reply, buildAuthorizeUrl(config, state, challenge));
    },
  );

  app.get<{
    Querystring: { code?: string; state?: string; error?: string };
  }>(
    '/api/auth/callback',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const stateCookie = request.cookies[OAUTH_STATE_COOKIE];
      const verifierCookie = request.cookies[OAUTH_VERIFIER_COOKIE];
      const unsignedState = stateCookie ? request.unsignCookie(stateCookie) : null;
      const unsignedVerifier = verifierCookie ? request.unsignCookie(verifierCookie) : null;

      reply.clearCookie(OAUTH_STATE_COOKIE, { path: '/api/auth' });
      reply.clearCookie(OAUTH_VERIFIER_COOKIE, { path: '/api/auth' });

      if (request.query.error) {
        redirect(reply, '/?error=access_denied');
        return;
      }

      if (
        !request.query.code ||
        !request.query.state ||
        !unsignedState?.valid ||
        !unsignedState.value ||
        !unsignedVerifier?.valid ||
        !unsignedVerifier.value ||
        unsignedState.value.length !== request.query.state.length ||
        !timingSafeEqual(
          Buffer.from(unsignedState.value),
          Buffer.from(request.query.state),
        )
      ) {
        redirect(reply, '/?error=oauth_failed');
        return;
      }

      try {
        const accessToken = await exchangeCode(
          config,
          request.query.code,
          unsignedVerifier.value,
        );

        const discordUser = await fetchDiscordUser(accessToken);

        if (!(await isGuildMember(accessToken, config.allowedGuildId))) {
          redirect(reply, '/?error=not_member');
          return;
        }

        const now = Date.now();
        db.insert(users)
          .values({
            id: discordUser.id,
            username: discordUser.username,
            globalName: discordUser.global_name,
            avatarHash: discordUser.avatar,
            createdAt: now,
            lastLoginAt: now,
          })
          .onConflictDoUpdate({
            target: users.id,
            set: {
              username: discordUser.username,
              globalName: discordUser.global_name,
              avatarHash: discordUser.avatar,
              lastLoginAt: now,
            },
          })
          .run();

        cleanupExpiredSessions(db);
        const session = createSession(db, discordUser.id, config.sessionTtlDays);
        reply.setCookie(SOUND_COOKIE, session.token, sessionCookieOptions(config));
        redirect(reply, '/');
      } catch (error) {
        request.log.error({ err: error }, 'Discord OAuth callback failed');
        if (error instanceof AppError) {
          redirect(reply, '/?error=oauth_failed');
          return;
        }
        throw error;
      }
    },
  );

  app.get('/api/me', { preHandler: requireAuth }, async (request) => {
    if (!request.auth) throw unauthorized();
    return {
      user: toUserSummary(request.auth.user),
      isAdmin: request.auth.isAdmin,
    };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = getRequestSessionToken(request);
    deleteSession(db, token);
    reply.clearCookie(SOUND_COOKIE, { path: '/' });
    reply.code(204).send();
  });
};
