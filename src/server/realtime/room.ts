import type { UserSummary } from '../../shared/types';

interface RoomSocket {
  user: UserSummary;
  joined: boolean;
}

export class RoomManager {
  private readonly sockets = new Map<string, RoomSocket>();

  add(socketId: string, user: UserSummary): void {
    this.sockets.set(socketId, { user, joined: false });
  }

  setJoined(socketId: string, joined: boolean): void {
    const entry = this.sockets.get(socketId);
    if (entry) entry.joined = joined;
  }

  isJoined(socketId: string): boolean {
    return this.sockets.get(socketId)?.joined ?? false;
  }

  remove(socketId: string): boolean {
    const entry = this.sockets.get(socketId);
    this.sockets.delete(socketId);
    return entry?.joined ?? false;
  }

  getParticipants(): UserSummary[] {
    const seen = new Set<string>();
    const participants: UserSummary[] = [];

    for (const entry of this.sockets.values()) {
      if (!entry.joined || seen.has(entry.user.id)) continue;
      seen.add(entry.user.id);
      participants.push(entry.user);
    }

    return participants;
  }

  clear(): void {
    this.sockets.clear();
  }
}
