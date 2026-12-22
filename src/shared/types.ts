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
  updatedAt: number;
  playCount: number;
  uploader: UserSummary;
  tags: TagDto[];
}

export interface ClipSegment {
  startSeconds: number;
  endSeconds: number;
}

/** Loudness every saved clip is aiming for, matching the upload normalizer. */
export const TARGET_LUFS = -16;

/** Linear gain applied to a saved clip. 1 means unchanged. */
export const MIN_BOOST_MULTIPLIER = 0.5;
export const MAX_BOOST_MULTIPLIER = 16;

export interface EqBand {
  frequency: number;
  q: number;
}

/**
 * Fixed peaking bands used by both the browser preview and the server-side
 * ffmpeg pass, so what the user hears matches the saved clip.
 */
export const EQ_BANDS: EqBand[] = [
  { frequency: 60, q: 1.1 },
  { frequency: 170, q: 1.1 },
  { frequency: 350, q: 1.1 },
  { frequency: 1000, q: 1.1 },
  { frequency: 3500, q: 1.1 },
  { frequency: 8000, q: 1.1 },
  { frequency: 16000, q: 1.1 },
];

export const EQ_MIN_GAIN_DB = -24;
export const EQ_MAX_GAIN_DB = 12;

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

export interface SoundLoudness {
  lufs: number | null;
  truePeakDb: number | null;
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
