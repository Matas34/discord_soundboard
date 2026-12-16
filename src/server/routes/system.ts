import type { FastifyPluginAsync } from 'fastify';
import type Database from 'better-sqlite3';

export interface SystemRoutesOptions {
  sqlite: Database.Database;
}

export const systemRoutes: FastifyPluginAsync<SystemRoutesOptions> = async (app, options) => {
  app.get('/health', async (_request, reply) => {
    try {
      options.sqlite.prepare('SELECT 1').get();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
};
