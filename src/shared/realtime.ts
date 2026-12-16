import type { SoundDto, UserSummary } from './types';

export interface RoomStateEvent {
  participants: UserSummary[];
}

export interface SoundPlayPayload {
  soundId: string;
  clientEventId: string;
}

export interface SoundPlayedEvent {
  eventId: string;
  soundId: string;
  soundName: string;
  durationMs: number;
  playedBy: UserSummary;
  playedAt: number;
}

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
  'room:state': (event: RoomStateEvent) => void;
  'sound:play': (event: SoundPlayedEvent) => void;
  'sound:created': (event: SoundCreatedEvent) => void;
  'sound:updated': (event: SoundUpdatedEvent) => void;
  'sound:deleted': (event: SoundDeletedEvent) => void;
  'sound:error': (event: RealtimeErrorEvent) => void;
}

export interface ClientToServerEvents {
  'room:join': () => void;
  'room:leave': () => void;
  'sound:play': (payload: SoundPlayPayload) => void;
}
