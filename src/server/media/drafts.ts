import fs from 'node:fs/promises';
import path from 'node:path';

export interface SoundDraft {
  id: string;
  userId: string;
  filePath: string;
  name: string;
  originalFileName: string;
  durationMs: number;
  createdAt: number;
  waveform?: number[];
  /** Set when the draft was copied from an existing sound for editing. */
  sourceSoundId?: string;
}

const DEFAULT_DRAFT_TTL_MS = 30 * 60 * 1000;
const DRAFT_FILE_PATTERN = /^draft-[0-9a-f-]+\.mp3$/i;

/**
 * Keeps in-progress uploads out of the soundboard until the user has chosen a
 * clip. Drafts are short-lived and intentionally not persisted: after a restart
 * the user simply uploads the file again.
 */
export class DraftStore {
  private readonly drafts = new Map<string, SoundDraft>();

  constructor(private readonly ttlMs = DEFAULT_DRAFT_TTL_MS) {}

  add(draft: SoundDraft): void {
    void this.removeExpired();
    this.drafts.set(draft.id, draft);
  }

  get(id: string): SoundDraft | undefined {
    const draft = this.drafts.get(id);
    if (!draft) return undefined;

    if (Date.now() - draft.createdAt > this.ttlMs) {
      void this.remove(id);
      return undefined;
    }

    return draft;
  }

  async remove(id: string): Promise<void> {
    const draft = this.drafts.get(id);
    if (!draft) return;

    this.drafts.delete(id);
    await fs.rm(draft.filePath, { force: true }).catch(() => undefined);
  }

  async close(): Promise<void> {
    const drafts = [...this.drafts.values()];
    this.drafts.clear();
    await Promise.all(
      drafts.map((draft) => fs.rm(draft.filePath, { force: true }).catch(() => undefined)),
    );
  }

  private async removeExpired(): Promise<void> {
    const now = Date.now();
    for (const [id, draft] of this.drafts) {
      if (now - draft.createdAt > this.ttlMs) await this.remove(id);
    }
  }
}

/**
 * Drafts do not survive a process restart, so remove any files left behind by
 * a crash or an abrupt shutdown.
 */
export async function cleanupOrphanedDrafts(tmpDir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(tmpDir);
  } catch {
    return;
  }

  await Promise.all(
    entries
      .filter((name) => DRAFT_FILE_PATTERN.test(name))
      .map((name) => fs.rm(path.join(tmpDir, name), { force: true }).catch(() => undefined)),
  );
}
