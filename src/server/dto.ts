import type { SoundDto, UserSummary } from '../shared/types';
import type { SoundRow, UserRow } from './db/schema';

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

export function toSoundDto(sound: SoundRow, uploader: UserRow): SoundDto {
  return {
    id: sound.id,
    name: sound.name,
    durationMs: sound.durationMs,
    sizeBytes: sound.sizeBytes,
    createdAt: sound.createdAt,
    playCount: sound.playCount,
    uploader: toUserSummary(uploader),
  };
}
