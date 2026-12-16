import { useDeferredValue, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Headphones, Inbox, RefreshCw, Search, Users } from 'lucide-react';
import type { MeResponse, SoundSort } from '../../shared/types';
import { Header } from '../components/Header';
import { SoundCard } from '../components/SoundCard';
import { Spinner } from '../components/Spinner';
import { UploadDialog } from '../components/UploadDialog';
import { useRoom } from '../context/RoomContext';
import { getSounds } from '../lib/api';

interface SoundboardPageProps {
  me: MeResponse;
}

export function SoundboardPage({ me }: SoundboardPageProps) {
  const room = useRoom();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [sort, setSort] = useState<SoundSort>('newest');
  const [uploadOpen, setUploadOpen] = useState(false);

  const soundsQuery = useQuery({
    queryKey: ['sounds', deferredSearch, sort],
    queryFn: () => getSounds(deferredSearch, sort),
    placeholderData: (previous) => previous,
  });

  const sounds = soundsQuery.data ?? [];
  const hasFilters = deferredSearch.trim().length > 0;

  return (
    <div className="min-h-screen">
      <Header me={me} onUpload={() => setUploadOpen(true)} />

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <section
          className={`mb-6 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 text-sm ${
            room.joined
              ? 'border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-100'
              : 'border-white/10 bg-white/[0.03] text-slate-300'
          }`}
        >
          {room.joined && room.connected ? (
            <>
              <Users className="h-4 w-4 text-emerald-300" />
              <span className="font-medium">
                {room.participants.length === 1
                  ? 'Listening alone'
                  : `${room.participants.length} people listening`}
              </span>
              <span className="text-xs text-emerald-200/70">
                Play buttons broadcast to everyone in the room.
              </span>
            </>
          ) : room.joined ? (
            <>
              <RefreshCw className="h-4 w-4 animate-spin text-amber-300" />
              <span className="font-medium text-amber-200">Reconnecting to the room…</span>
              <span className="text-xs text-amber-200/70">
                Play buttons fall back to local playback until reconnected.
              </span>
            </>
          ) : (
            <>
              <Headphones className="h-4 w-4 text-slate-400" />
              <span className="font-medium">Local mode</span>
              <span className="text-xs text-slate-400">
                Sounds play only in this browser. Join the room to listen together.
              </span>
            </>
          )}
        </section>

        <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search sounds…"
              aria-label="Search sounds"
              className="w-full rounded-xl border border-white/10 bg-white/[0.03] py-2.5 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 outline-none transition focus:border-cyan-300/50 focus:ring-2 focus:ring-cyan-400/15"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="sort" className="text-xs text-slate-400">
              Sort
            </label>
            <select
              id="sort"
              value={sort}
              onChange={(event) => setSort(event.target.value as SoundSort)}
              className="rounded-xl border border-white/10 bg-slate-900 px-3 py-2.5 text-sm text-slate-200 outline-none transition focus:border-cyan-300/50"
            >
              <option value="newest">Newest</option>
              <option value="name">Name</option>
            </select>
          </div>
        </div>

        {soundsQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-20 text-sm text-slate-400">
            <Spinner />
            Loading sounds…
          </div>
        ) : soundsQuery.isError ? (
          <div className="glass-panel mx-auto max-w-md rounded-2xl p-6 text-center">
            <p className="text-sm text-rose-200">Could not load the sound library.</p>
            <button
              type="button"
              onClick={() => void soundsQuery.refetch()}
              className="mt-4 rounded-xl border border-white/15 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10"
            >
              Try again
            </button>
          </div>
        ) : sounds.length === 0 ? (
          <div className="glass-panel mx-auto max-w-md rounded-2xl p-10 text-center">
            <Inbox className="mx-auto h-9 w-9 text-slate-500" />
            <p className="mt-3 text-sm font-medium text-slate-200">
              {hasFilters ? 'No sounds match your search.' : 'No sounds yet.'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {hasFilters
                ? 'Try a different search term.'
                : 'Upload the first sound to get the party started.'}
            </p>
            {!hasFilters && (
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="mt-5 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110"
              >
                Upload a sound
              </button>
            )}
          </div>
        ) : (
          <div
            className={`grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 ${
              soundsQuery.isFetching ? 'opacity-80 transition-opacity' : ''
            }`}
          >
            {sounds.map((sound) => (
              <SoundCard key={sound.id} sound={sound} me={me} />
            ))}
          </div>
        )}
      </main>

      <UploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={() => {
          setUploadOpen(false);
          void queryClient.invalidateQueries({ queryKey: ['sounds'] });
          void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
        }}
      />
    </div>
  );
}
