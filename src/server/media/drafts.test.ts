import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempDir } from '../test-utils';
import { cleanupOrphanedDrafts, DraftStore, type SoundDraft } from './drafts';

function makeDraft(dir: string, id = 'draft-1', createdAt = Date.now()): SoundDraft {
  const filePath = path.join(dir, `draft-${id}.mp3`);
  fs.writeFileSync(filePath, 'audio');
  return {
    id,
    userId: 'user-1',
    filePath,
    name: 'Test',
    originalFileName: 'test.mp3',
    durationMs: 1000,
    createdAt,
  };
}

afterEach(() => {
  // Each test uses a fresh temp directory; nothing global to clean up.
});

describe('DraftStore', () => {
  it('stores drafts and removes the file when discarded', async () => {
    const dir = makeTempDir();
    const store = new DraftStore();
    const draft = makeDraft(dir);

    store.add(draft);
    expect(store.get(draft.id)).toEqual(draft);

    await store.remove(draft.id);
    expect(store.get(draft.id)).toBeUndefined();
    expect(fs.existsSync(draft.filePath)).toBe(false);
  });

  it('expires drafts after their TTL', async () => {
    const dir = makeTempDir();
    const store = new DraftStore(10);
    const draft = makeDraft(dir, 'expired', Date.now() - 1000);

    store.add(draft);
    expect(store.get(draft.id)).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fs.existsSync(draft.filePath)).toBe(false);
  });

  it('removes all draft files when the store closes', async () => {
    const dir = makeTempDir();
    const store = new DraftStore();
    const draft = makeDraft(dir);

    store.add(draft);
    await store.close();
    expect(store.get(draft.id)).toBeUndefined();
    expect(fs.existsSync(draft.filePath)).toBe(false);
  });
});

describe('cleanupOrphanedDrafts', () => {
  it('deletes leftover draft files but keeps other temp files', async () => {
    const dir = makeTempDir();
    const draftFile = path.join(dir, 'draft-12345678-1234-1234-1234-123456789abc.mp3');
    const otherFile = path.join(dir, 'upload-123.wav');
    fs.writeFileSync(draftFile, 'draft');
    fs.writeFileSync(otherFile, 'other');

    await cleanupOrphanedDrafts(dir);

    expect(fs.existsSync(draftFile)).toBe(false);
    expect(fs.existsSync(otherFile)).toBe(true);
  });
});
