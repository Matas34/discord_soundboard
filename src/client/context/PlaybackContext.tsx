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
  SoundPlayResult,
} from '../../shared/realtime';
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

interface PlaybackContextValue {
  socket: AppSocket | null;
  connected: boolean;
  volume: number;
  muted: boolean;
  playSound: (soundId: string, version?: number) => Promise<'local' | 'discord'>;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
}

const PlaybackContext = createContext<PlaybackContextValue | null>(null);

async function playLocal(soundId: string, version?: number): Promise<'local'> {
  try {
    await audioEngine.play(soundId, version);
  } catch {
    throw new Error(
      'Could not play the sound. Check your browser audio permissions.',
    );
  }
  return 'local';
}

function requestPlay(
  socket: AppSocket,
  soundId: string,
): Promise<SoundPlayResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: SoundPlayResult): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      socket.off('disconnect', onDisconnect);
      resolve(result);
    };
    const onDisconnect = (): void => {
      finish({
        ok: true,
        mode: 'local',
        warning: 'Connection lost — playing locally.',
      });
    };
    const timer = window.setTimeout(() => {
      finish({
        ok: false,
        code: 'TIMEOUT',
        message: 'The server did not respond. Try again.',
      });
    }, 15_000);

    socket.once('disconnect', onDisconnect);
    try {
      socket.emit(
        'sound:play',
        { soundId, clientEventId: crypto.randomUUID() },
        (result) => finish(result),
      );
    } catch {
      finish({
        ok: false,
        code: 'REQUEST_FAILED',
        message: 'Could not reach the server.',
      });
    }
  });
}

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const userId = auth.data?.user.id;
  const [socket, setSocket] = useState<AppSocket | null>(null);
  const [connected, setConnected] = useState(false);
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
    });

    nextSocket.on('connect_error', (error) => {
      setConnected(false);
      if (error.message === 'unauthorized') {
        void queryClient.invalidateQueries({ queryKey: ['me'] });
      }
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

    nextSocket.on('tags:changed', () => {
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
    });

    nextSocket.on('sound:error', (event) => {
      toast.error(event.message);
    });

    return () => {
      nextSocket.disconnect();
      socketRef.current = null;
      setSocket(null);
      setConnected(false);
    };
  }, [queryClient, userId]);

  const playSound = useCallback(
    async (soundId: string, version?: number): Promise<'local' | 'discord'> => {
      const activeSocket = socketRef.current;
      if (!activeSocket?.connected) {
        return playLocal(soundId, version);
      }

      const result = await requestPlay(activeSocket, soundId);
      if (!result.ok) {
        throw new Error(result.message);
      }
      if (result.warning) {
        toast.warning(result.warning);
      }
      if (result.mode === 'local') {
        return playLocal(soundId, version);
      }
      return 'discord';
    },
    [],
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

  const value = useMemo<PlaybackContextValue>(
    () => ({
      socket,
      connected,
      volume,
      muted,
      playSound,
      setVolume,
      toggleMute,
    }),
    [
      socket,
      connected,
      volume,
      muted,
      playSound,
      setVolume,
      toggleMute,
    ],
  );

  return (
    <PlaybackContext.Provider value={value}>
      {children}
    </PlaybackContext.Provider>
  );
}

export function usePlayback(): PlaybackContextValue {
  const context = useContext(PlaybackContext);
  if (!context) throw new Error('usePlayback must be used inside PlaybackProvider');
  return context;
}
