import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '../../shared/realtime';
import type { UserSummary } from '../../shared/types';
import { useAuth } from '../hooks/useAuth';
import { audioEngine } from '../lib/audio';
import {
  clampVolumePosition,
  DEFAULT_VOLUME_POSITION,
  loadAudioPreferences,
  saveAudioPreferences,
  volumeToGain,
} from '../lib/volume';

type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

interface RoomContextValue {
  socket: AppSocket | null;
  connected: boolean;
  joined: boolean;
  participants: UserSummary[];
  volume: number;
  muted: boolean;
  joinRoom: () => void;
  leaveRoom: () => void;
  playSound: (soundId: string) => Promise<'room' | 'local'>;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  stopAll: () => void;
}

const RoomContext = createContext<RoomContextValue | null>(null);

export function RoomProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const userId = auth.data?.user.id;
  const [socket, setSocket] = useState<AppSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [joined, setJoined] = useState(false);
  const [participants, setParticipants] = useState<UserSummary[]>([]);
  const [initialPreferences] = useState(() => loadAudioPreferences());
  const [volume, setVolumeState] = useState(initialPreferences.volume);
  const [muted, setMuted] = useState(initialPreferences.muted);
  const socketRef = useRef<AppSocket | null>(null);

  useEffect(() => {
    audioEngine.setVolume(muted ? 0 : volumeToGain(volume));
    saveAudioPreferences({ volume, muted });
  }, [volume, muted]);

  useEffect(() => {
    if (!userId) {
      setSocket(null);
      socketRef.current = null;
      return;
    }

    const nextSocket: AppSocket = io({
      path: '/socket.io',
      transports: ['websocket'],
      withCredentials: true,
    });

    socketRef.current = nextSocket;
    setSocket(nextSocket);

    nextSocket.on('connect', () => {
      setConnected(true);
    });

    nextSocket.on('disconnect', () => {
      setConnected(false);
      setParticipants([]);
    });

    nextSocket.on('connect_error', (error) => {
      setConnected(false);
      if (error.message === 'unauthorized') {
        void queryClient.invalidateQueries({ queryKey: ['me'] });
      }
    });

    nextSocket.on('room:state', (event) => {
      setParticipants(event.participants);
    });

    nextSocket.on('sound:play', (event) => {
      void audioEngine.play(event.soundId).catch(() => {
        toast.error('Audio was blocked by the browser. Click Join room again.');
      });
      toast(`${event.playedBy.displayName} played ${event.soundName}`, {
        id: `play-${event.eventId}`,
        duration: 1800,
      });
    });

    nextSocket.on('sound:created', () => {
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    });

    nextSocket.on('sound:updated', () => {
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
    });

    nextSocket.on('sound:deleted', () => {
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    });

    nextSocket.on('sound:error', (event) => {
      toast.error(event.message);
    });

    return () => {
      nextSocket.disconnect();
      socketRef.current = null;
      setSocket(null);
      setConnected(false);
      setParticipants([]);
    };
  }, [queryClient, userId]);

  useEffect(() => {
    if (!socket || !connected) return;
    socket.emit(joined ? 'room:join' : 'room:leave');
  }, [connected, joined, socket]);

  const joinRoom = useCallback(() => {
    void audioEngine.unlock();
    setJoined(true);
    if (socketRef.current && !socketRef.current.connected) {
      socketRef.current.connect();
    }
  }, []);

  const leaveRoom = useCallback(() => {
    setJoined(false);
    setParticipants([]);
    audioEngine.stopAll();
    if (socketRef.current?.connected) socketRef.current.emit('room:leave');
  }, []);

  const playSound = useCallback(
    async (soundId: string): Promise<'room' | 'local'> => {
      if (joined && socketRef.current?.connected) {
        socketRef.current.emit('sound:play', {
          soundId,
          clientEventId: crypto.randomUUID(),
        });
        return 'room';
      }

      if (joined) {
        toast.warning('Room connection lost — playing locally.');
      }

      await audioEngine.play(soundId);
      return 'local';
    },
    [joined],
  );

  const setVolume = useCallback((nextVolume: number) => {
    setVolumeState(clampVolumePosition(nextVolume));
    setMuted(false);
  }, []);

  const toggleMute = useCallback(() => {
    if (volume === 0) {
      setVolumeState(DEFAULT_VOLUME_POSITION);
      setMuted(false);
      return;
    }
    setMuted((current) => !current);
  }, [volume]);

  const stopAll = useCallback(() => {
    audioEngine.stopAll();
  }, []);

  const value = useMemo<RoomContextValue>(
    () => ({
      socket,
      connected,
      joined,
      participants,
      volume,
      muted,
      joinRoom,
      leaveRoom,
      playSound,
      setVolume,
      toggleMute,
      stopAll,
    }),
    [
      socket,
      connected,
      joined,
      participants,
      volume,
      muted,
      joinRoom,
      leaveRoom,
      playSound,
      setVolume,
      toggleMute,
      stopAll,
    ],
  );

  return <RoomContext.Provider value={value}>{children}</RoomContext.Provider>;
}

export function useRoom(): RoomContextValue {
  const context = useContext(RoomContext);
  if (!context) throw new Error('useRoom must be used inside RoomProvider');
  return context;
}
