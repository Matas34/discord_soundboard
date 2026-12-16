import type { AuthContext } from './auth/session';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}
