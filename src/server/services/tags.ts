import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { TagDto } from '../../shared/types';
import type { AppDatabase } from '../db/client';
import { soundTags, tags, type TagRow } from '../db/schema';
import { badRequest, conflict, notFound } from '../http/errors';

export const MAX_TAG_NAME_LENGTH = 32;

export function toTagDto(tag: Pick<TagRow, 'id' | 'name'>): TagDto {
  return { id: tag.id, name: tag.name };
}

export function validateTagName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) throw badRequest('Tag name cannot be empty.', 'INVALID_TAG_NAME');
  if (name.length > MAX_TAG_NAME_LENGTH) {
    throw badRequest(
      `Tag name must be ${MAX_TAG_NAME_LENGTH} characters or less.`,
      'INVALID_TAG_NAME',
    );
  }
  return name;
}

export function normalizeTagIds(raw: string[]): string[] {
  return [...new Set(raw)];
}

export function listTags(db: AppDatabase): TagDto[] {
  return db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .orderBy(asc(sql`lower(${tags.name})`), asc(tags.name))
    .all()
    .map(toTagDto);
}

export function createTag(db: AppDatabase, rawName: string): TagDto {
  const name = validateTagName(rawName);
  const existing = db
    .select({ id: tags.id })
    .from(tags)
    .where(sql`lower(${tags.name}) = ${name.toLowerCase()}`)
    .get();
  if (existing) throw conflict(`Tag “${name}” already exists.`);

  const row: TagRow = { id: randomUUID(), name, createdAt: Date.now() };
  db.insert(tags).values(row).run();
  return toTagDto(row);
}

export function renameTag(db: AppDatabase, tagId: string, rawName: string): TagDto {
  const name = validateTagName(rawName);
  const existing = db.select().from(tags).where(eq(tags.id, tagId)).get();
  if (!existing) throw notFound('Tag not found.');

  if (existing.name === name) return toTagDto(existing);

  const duplicate = db
    .select({ id: tags.id })
    .from(tags)
    .where(and(sql`lower(${tags.name}) = ${name.toLowerCase()}`, ne(tags.id, tagId)))
    .get();
  if (duplicate) throw conflict(`Tag “${name}” already exists.`);

  db.update(tags).set({ name }).where(eq(tags.id, tagId)).run();
  return { id: tagId, name };
}

export function deleteTag(db: AppDatabase, tagId: string): void {
  const existing = db.select({ id: tags.id }).from(tags).where(eq(tags.id, tagId)).get();
  if (!existing) throw notFound('Tag not found.');
  db.delete(tags).where(eq(tags.id, tagId)).run();
}

export function assertTagsExist(db: AppDatabase, tagIds: string[]): string[] {
  const ids = normalizeTagIds(tagIds);
  if (ids.length === 0) return [];

  const rows = db.select({ id: tags.id }).from(tags).where(inArray(tags.id, ids)).all();
  if (rows.length !== ids.length) {
    throw badRequest('One or more tags no longer exist.', 'INVALID_TAG');
  }
  return ids;
}

export function getTagsForSound(db: AppDatabase, soundId: string): TagDto[] {
  return db
    .select({ id: tags.id, name: tags.name })
    .from(soundTags)
    .innerJoin(tags, eq(soundTags.tagId, tags.id))
    .where(eq(soundTags.soundId, soundId))
    .orderBy(asc(sql`lower(${tags.name})`), asc(tags.name))
    .all()
    .map(toTagDto);
}

export function getTagsForSounds(db: AppDatabase, soundIds: string[]): Map<string, TagDto[]> {
  const result = new Map<string, TagDto[]>();
  if (soundIds.length === 0) return result;

  const rows = db
    .select({ soundId: soundTags.soundId, id: tags.id, name: tags.name })
    .from(soundTags)
    .innerJoin(tags, eq(soundTags.tagId, tags.id))
    .where(inArray(soundTags.soundId, soundIds))
    .orderBy(asc(sql`lower(${tags.name})`), asc(tags.name))
    .all();

  for (const row of rows) {
    const list = result.get(row.soundId) ?? [];
    list.push({ id: row.id, name: row.name });
    result.set(row.soundId, list);
  }
  return result;
}

export function setSoundTags(db: AppDatabase, soundId: string, tagIds: string[]): TagDto[] {
  const ids = assertTagsExist(db, tagIds);

  db.transaction((tx) => {
    tx.delete(soundTags).where(eq(soundTags.soundId, soundId)).run();
    if (ids.length > 0) {
      tx.insert(soundTags)
        .values(ids.map((tagId) => ({ soundId, tagId })))
        .run();
    }
  });

  return getTagsForSound(db, soundId);
}
