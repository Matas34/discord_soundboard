import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../db/client';
import { requireAuth } from '../auth/guards';
import type { RealtimeService } from '../services/realtime';
import { createTag, deleteTag, listTags, renameTag } from '../services/tags';

export interface TagRoutesOptions {
  db: AppDatabase;
  realtime: RealtimeService;
}

const tagNameBodySchema = z.object({
  name: z.string(),
});

export const tagRoutes: FastifyPluginAsync<TagRoutesOptions> = async (app, options) => {
  const { db, realtime } = options;

  app.addHook('preHandler', requireAuth);

  app.get('/api/tags', async () => {
    return { tags: listTags(db) };
  });

  app.post('/api/tags', async (request, reply) => {
    const body = tagNameBodySchema.parse(request.body);
    const tag = createTag(db, body.name);
    realtime.emitTagsChanged();
    return reply.code(201).send({ tag });
  });

  app.patch<{ Params: { id: string } }>('/api/tags/:id', async (request) => {
    const body = tagNameBodySchema.parse(request.body);
    const tag = renameTag(db, request.params.id, body.name);
    realtime.emitTagsChanged();
    return { tag };
  });

  app.delete<{ Params: { id: string } }>('/api/tags/:id', async (request, reply) => {
    deleteTag(db, request.params.id);
    realtime.emitTagsChanged();
    return reply.code(204).send();
  });
};
