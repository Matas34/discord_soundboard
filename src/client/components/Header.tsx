import { Link } from 'react-router-dom';
import {
  LogOut,
  Radio,
  Shield,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { MeResponse } from '../../shared/types';
import { usePlayback } from '../context/PlaybackContext';
import { logout } from '../lib/api';
import { Avatar } from './Avatar';

interface HeaderProps {
  me: MeResponse;
  onUpload?: () => void;
}

export function Header({ me, onUpload }: HeaderProps) {
  const playback = usePlayback();
  const queryClient = useQueryClient();

  const handleLogout = async (): Promise<void> => {
    try {
      await logout();
      queryClient.clear();
      window.location.href = '/';
    } catch {
      toast.error('Could not log out.');
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-[#070b16]/80 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-6">
        <Link to="/" className="mr-auto flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-violet-500 text-slate-950 shadow-lg shadow-cyan-500/20">
            <Radio className="h-5 w-5" />
          </span>
          <span className="text-lg font-bold tracking-tight text-white">Soundboard</span>
        </Link>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={playback.stopAll}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 px-3 text-xs font-medium text-slate-300 transition hover:border-white/20 hover:bg-white/5 hover:text-white"
            title="Stop all sounds (local and Discord)"
          >
            <Square className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Stop all</span>
          </button>

          <div
            className="hidden items-center gap-2 rounded-xl border border-white/10 px-3 py-1.5 md:flex"
            title="Local browser playback volume (Discord output uses your Discord volume)"
          >
            <button
              type="button"
              onClick={playback.toggleMute}
              className={`rounded p-0.5 transition hover:bg-white/10 ${
                playback.muted || playback.volume === 0
                  ? 'text-rose-300'
                  : 'text-slate-400 hover:text-white'
              }`}
              title={playback.muted || playback.volume === 0 ? 'Unmute local playback' : 'Mute local playback'}
              aria-label="Mute local playback"
              aria-pressed={playback.muted || playback.volume === 0}
            >
              {playback.muted || playback.volume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={playback.volume}
              onChange={(event) => playback.setVolume(Number(event.target.value))}
              className="h-1.5 w-20 cursor-pointer accent-cyan-400"
              aria-label="Local playback volume"
            />
          </div>

          {onUpload && (
            <button
              type="button"
              onClick={onUpload}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-3 text-xs font-semibold text-slate-950 shadow-lg shadow-cyan-500/10 transition hover:brightness-110"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Upload</span>
            </button>
          )}

          {me.isAdmin && (
            <Link
              to="/admin"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-400/20 bg-amber-400/5 px-3 text-xs font-medium text-amber-200 transition hover:bg-amber-400/10"
            >
              <Shield className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">Admin</span>
            </Link>
          )}

          <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] py-1 pl-1 pr-2">
            <Avatar user={me.user} size="sm" />
            <span className="hidden max-w-28 truncate text-xs font-medium text-slate-200 lg:block">
              {me.user.displayName}
            </span>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
              title="Log out"
              aria-label="Log out"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
