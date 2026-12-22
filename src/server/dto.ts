import type { SoundDraftDto, SoundDto, TagDto, UserSummary } from '../shared/types';
import type { AppConfig } from './config';
import type { SoundRow, UserRow } from './db/schema';
import type { SoundDraft } from './media/drafts';

export function avatarUrl(user: Pick<UserRow, 'id' | 'avatarHash'>): string | null {
  if (!user.avatarHash) return null;
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatarHash}.png?size=128`;
}

export function toUserSummary(user: UserRow): UserSummary {
  return {
    id: user.id,
    username: user.username,
    displayName: user.globalName?.trim() || user.username,
    avatarUrl: avatarUrl(user),
  };
}

export function toSoundDto(
  sound: SoundRow,
  uploader: UserRow,
  tags: TagDto[] = [],
): SoundDto {
  return {
    id: sound.id,
    name: sound.name,
    durationMs: sound.durationMs,
    sizeBytes: sound.sizeBytes,
    createdAt: sound.createdAt,
    updatedAt: sound.updatedAt,
    playCount: sound.playCount,
    uploader: toUserSummary(uploader),
    tags,
  };
}

export function toSoundDraftDto(draft: SoundDraft, config: AppConfig): SoundDraftDto {
  return {
    id: draft.id,
    name: draft.name,
    durationMs: draft.durationMs,
    maxDurationMs: Math.round(config.maxOutputDurationSeconds * 1000),
    audioUrl: `/api/sounds/drafts/${draft.id}/audio`,
    waveformUrl: `/api/sounds/drafts/${draft.id}/waveform`,
  };
}
