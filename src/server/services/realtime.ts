import type { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '../../shared/realtime';
import type { SoundDto } from '../../shared/types';
import type { AuthContext } from '../auth/session';

export interface SocketData {
  auth: AuthContext;
}

export type AppSocketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export class RealtimeService {
  private io: AppSocketServer | null = null;

  attach(io: AppSocketServer): void {
    this.io = io;
  }

  get attached(): boolean {
    return this.io !== null;
  }

  emitSoundCreated(sound: SoundDto): void {
    this.io?.emit('sound:created', { sound });
  }

  emitSoundUpdated(sound: SoundDto): void {
    this.io?.emit('sound:updated', { sound });
  }

  emitSoundDeleted(soundId: string): void {
    this.io?.emit('sound:deleted', { soundId });
  }

  emitTagsChanged(): void {
    this.io?.emit('tags:changed');
  }
}
