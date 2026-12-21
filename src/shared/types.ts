export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface TagDto {
  id: string;
  name: string;
}

export interface SoundDto {
  id: string;
  name: string;
  durationMs: number;
  sizeBytes: number;
  createdAt: number;
  playCount: number;
  uploader: UserSummary;
  tags: TagDto[];
}

export interface ClipSegment {
  startSeconds: number;
  endSeconds: number;
}

export interface SoundDraftDto {
  id: string;
  name: string;
  durationMs: number;
  maxDurationMs: number;
  audioUrl: string;
  waveformUrl: string;
}

export interface SoundWaveform {
  peaks: number[];
  durationMs: number;
}

export interface MeResponse {
  user: UserSummary;
  isAdmin: boolean;
}

export interface ApiErrorShape {
  error: {
    code: string;
    message: string;
  };
}

export type SoundSort = 'newest' | 'name' | 'plays';

export interface AdminUserSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  soundCount: number;
  lastLoginAt: number;
}

export interface AdminOverview {
  userCount: number;
  soundCount: number;
  totalBytes: number;
  users: AdminUserSummary[];
}

export interface ImportSummary {
  usersAdded: number;
  soundsAdded: number;
  soundsSkipped: number;
  warnings: string[];
}
