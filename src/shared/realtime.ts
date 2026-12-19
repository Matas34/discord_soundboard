import type { SoundDto } from './types';

export interface SoundPlayPayload {
  soundId: string;
  clientEventId: string;
}

export type SoundPlayResult =
  | { ok: true; mode: 'local' | 'discord'; warning?: string }
  | { ok: false; code: string; message: string };

export interface SoundCreatedEvent {
  sound: SoundDto;
}

export interface SoundUpdatedEvent {
  sound: SoundDto;
}

export interface SoundDeletedEvent {
  soundId: string;
}

export interface RealtimeErrorEvent {
  code: string;
  message: string;
}

export interface ServerToClientEvents {
  'sound:created': (event: SoundCreatedEvent) => void;
  'sound:updated': (event: SoundUpdatedEvent) => void;
  'sound:deleted': (event: SoundDeletedEvent) => void;
  'sound:error': (event: RealtimeErrorEvent) => void;
}

export interface ClientToServerEvents {
  'sound:play': (
    payload: SoundPlayPayload,
    callback: (result: SoundPlayResult) => void,
  ) => void;
  'sound:stop-all': () => void;
}
