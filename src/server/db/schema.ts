import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull(),
  globalName: text('global_name'),
  avatarHash: text('avatar_hash'),
  createdAt: integer('created_at').notNull(),
  lastLoginAt: integer('last_login_at').notNull(),
});

export const sounds = sqliteTable(
  'sounds',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    fileName: text('file_name').notNull().unique(),
    durationMs: integer('duration_ms').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    playCount: integer('play_count').notNull().default(0),
  },
  (table) => [
    index('sounds_created_at_idx').on(table.createdAt),
    index('sounds_created_by_idx').on(table.createdBy),
    index('sounds_name_idx').on(table.name),
  ],
);

export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [uniqueIndex('tags_name_unique').on(table.name)],
);

export const soundTags = sqliteTable(
  'sound_tags',
  {
    soundId: text('sound_id')
      .notNull()
      .references(() => sounds.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.soundId, table.tagId] }),
    index('sound_tags_tag_idx').on(table.tagId),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type SoundRow = typeof sounds.$inferSelect;
export type TagRow = typeof tags.$inferSelect;
export type SoundTagRow = typeof soundTags.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
