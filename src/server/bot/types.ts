export interface UserVoiceChannel {
  id: string;
  name: string;
}

export interface BotStatus {
  enabled: boolean;
  ready: boolean;
  channelId: string | null;
  channelName: string | null;
  activeVoices: number;
}

export interface BotPlayInput {
  userId: string;
  soundId: string;
  filePath: string;
}

export type BotPlayResult =
  | { ok: true }
  | { ok: false; code: string; message: string };

export interface BotLogger {
  info: (meta: object, message: string) => void;
  warn: (meta: object, message: string) => void;
  error: (meta: object, message: string) => void;
}
