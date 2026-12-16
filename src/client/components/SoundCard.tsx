import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, MoreVertical, Pencil, Play, Trash2 } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { MeResponse, SoundDto } from '../../shared/types';
import { useRoom } from '../context/RoomContext';
import { deleteSound, renameSound } from '../lib/api';
import { formatDuration, formatRelativeTime } from '../lib/format';
import { Avatar } from './Avatar';

interface SoundCardProps {
  sound: SoundDto;
  me: MeResponse;
}

export function SoundCard({ sound, me }: SoundCardProps) {
  const room = useRoom();
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [draftName, setDraftName] = useState(sound.name);
  const [playing, setPlaying] = useState(false);
  const playTimer = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const canModify = me.isAdmin || me.user.id === sound.uploader.id;

  useEffect(() => {
    return () => {
      if (playTimer.current !== null) window.clearTimeout(playTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [menuOpen]);

  const renameMutation = useMutation({
    mutationFn: (name: string) => renameSound(sound.id, name),
    onSuccess: () => {
      toast.success('Sound renamed.');
      setRenaming(false);
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteSound(sound.id),
    onSuccess: () => {
      toast.success('Sound deleted.');
      setConfirmingDelete(false);
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const handlePlay = async (): Promise<void> => {
    try {
      await room.playSound(sound.id);
      setPlaying(true);
      if (playTimer.current !== null) window.clearTimeout(playTimer.current);
      playTimer.current = window.setTimeout(() => setPlaying(false), sound.durationMs);
    } catch {
      toast.error('Could not play the sound. Check your browser audio permissions.');
    }
  };

  const startRename = (): void => {
    setDraftName(sound.name);
    setRenaming(true);
    setMenuOpen(false);
  };

  const submitRename = (event: FormEvent): void => {
    event.preventDefault();
    const name = draftName.trim();
    if (!name) {
      toast.error('Enter a name.');
      return;
    }
    renameMutation.mutate(name);
  };

  return (
    <article className="glass-card group relative flex flex-col gap-3 rounded-2xl p-4 transition hover:border-cyan-300/25">
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => void handlePlay()}
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-violet-500 text-slate-950 shadow-lg shadow-cyan-500/15 transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
            playing ? 'ring-2 ring-cyan-300/70 ring-offset-2 ring-offset-slate-900' : ''
          }`}
          aria-label={`Play ${sound.name}`}
        >
          <Play className="ml-0.5 h-5 w-5 fill-current" />
        </button>

        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-white" title={sound.name}>
            {sound.name}
          </h3>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
            <span>{formatDuration(sound.durationMs)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatRelativeTime(sound.createdAt)}</span>
          </p>
        </div>

        {canModify && (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              aria-label={`Manage ${sound.name}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <MoreVertical className="h-4 w-4" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-8 z-20 w-40 overflow-hidden rounded-xl border border-white/10 bg-slate-900 py-1 shadow-xl shadow-slate-950/60"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={startRename}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-slate-200 transition hover:bg-white/10"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setConfirmingDelete(true);
                    setMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-rose-300 transition hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-white/5 pt-3">
        <Avatar user={sound.uploader} size="sm" />
        <span className="truncate text-xs text-slate-400">{sound.uploader.displayName}</span>
        {room.joined && room.connected && (
          <span className="ml-auto rounded-full border border-cyan-300/20 bg-cyan-400/5 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-cyan-200">
            Room
          </span>
        )}
      </div>

      {renaming && (
        <div className="absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-slate-950/80 p-4 backdrop-blur-sm">
          <form onSubmit={submitRename} className="w-full">
            <label className="text-xs font-medium text-slate-300" htmlFor={`rename-${sound.id}`}>
              Sound name
            </label>
            <input
              id={`rename-${sound.id}`}
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              maxLength={100}
              autoFocus
              className="mt-2 w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className="rounded-lg px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={renameMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-60"
              >
                {renameMutation.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmingDelete && (
        <div className="absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full text-center">
            <Trash2 className="mx-auto h-6 w-6 text-rose-300" />
            <p className="mt-2 text-sm font-medium text-white">Delete “{sound.name}”?</p>
            <p className="mt-1 text-xs text-slate-400">This cannot be undone.</p>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded-lg px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => deleteMutation.mutate()}
                disabled={deleteMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-60"
              >
                {deleteMutation.isPending ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Trash2 className="h-3 w-3" />
                )}
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

    </article>
  );
}
