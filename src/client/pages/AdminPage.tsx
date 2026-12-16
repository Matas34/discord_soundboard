import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Database,
  Download,
  FileArchive,
  HardDrive,
  Loader2,
  Music2,
  RefreshCw,
  ShieldAlert,
  Upload,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import type { ImportSummary, MeResponse } from '../../shared/types';
import { Avatar } from '../components/Avatar';
import { Header } from '../components/Header';
import { Spinner } from '../components/Spinner';
import { getAdminOverview, importBackup } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';

interface AdminPageProps {
  me: MeResponse;
}

export function AdminPage({ me }: AdminPageProps) {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: getAdminOverview,
    enabled: me.isAdmin,
  });

  if (!me.isAdmin) {
    return (
      <div className="min-h-screen">
        <Header me={me} />
        <main className="mx-auto flex max-w-md flex-col items-center px-4 py-24 text-center">
          <ShieldAlert className="h-10 w-10 text-rose-300" />
          <h1 className="mt-4 text-xl font-semibold text-white">Admin access required</h1>
          <p className="mt-2 text-sm text-slate-400">
            Your Discord account is not listed in ADMIN_DISCORD_IDS.
          </p>
          <Link
            to="/"
            className="mt-6 inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm text-slate-200 transition hover:bg-white/10"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to soundboard
          </Link>
        </main>
      </div>
    );
  }

  const overview = overviewQuery.data;

  const handleImport = async (file: File | undefined): Promise<void> => {
    if (!file || importing) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      toast.error('Choose a .zip backup file.');
      return;
    }

    setImporting(true);
    setImportSummary(null);

    try {
      const summary = await importBackup(file);
      setImportSummary(summary);
      toast.success(
        `Import finished: ${summary.soundsAdded} sounds and ${summary.usersAdded} users added.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const stats = [
    {
      label: 'Users',
      value: overview ? String(overview.userCount) : '—',
      icon: Users,
      accent: 'text-cyan-300',
    },
    {
      label: 'Sounds',
      value: overview ? String(overview.soundCount) : '—',
      icon: Music2,
      accent: 'text-violet-300',
    },
    {
      label: 'Audio storage',
      value: overview ? formatBytes(overview.totalBytes) : '—',
      icon: HardDrive,
      accent: 'text-emerald-300',
    },
  ];

  return (
    <div className="min-h-screen">
      <Header me={me} />

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 transition hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Soundboard
            </Link>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-white">Admin</h1>
          </div>

          <button
            type="button"
            onClick={() => void overviewQuery.refetch()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${overviewQuery.isFetching ? 'animate-spin' : ''}`}
            />
            Refresh
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {stats.map((stat) => (
            <div key={stat.label} className="glass-card rounded-2xl p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
                <stat.icon className={`h-4 w-4 ${stat.accent}`} />
                {stat.label}
              </div>
              <p className="mt-2 text-2xl font-bold text-white">{stat.value}</p>
            </div>
          ))}
        </div>

        <section className="glass-card mt-6 rounded-2xl p-5">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-cyan-300" />
            <h2 className="text-sm font-semibold text-white">Backup</h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            The export contains all users, sound metadata, and audio files. Sessions are
            never exported. Imports are additive and never overwrite existing data.
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            <a
              href="/api/admin/export"
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110"
            >
              <Download className="h-3.5 w-3.5" />
              Download backup
            </a>

            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(event) => void handleImport(event.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={importing}
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-50"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {importing ? 'Importing…' : 'Import backup'}
            </button>
          </div>

          {importSummary && (
            <div
              aria-live="polite"
              className="mt-4 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] p-3 text-xs text-emerald-100"
            >
              <p className="flex items-center gap-1.5 font-medium">
                <FileArchive className="h-3.5 w-3.5" />
                Import complete
              </p>
              <p className="mt-1 text-emerald-200/80">
                Users added: {importSummary.usersAdded} · Sounds added:{' '}
                {importSummary.soundsAdded} · Sounds skipped: {importSummary.soundsSkipped}
              </p>
              {importSummary.warnings.length > 0 && (
                <ul className="mt-2 list-inside list-disc space-y-0.5 text-amber-200">
                  {importSummary.warnings.slice(0, 10).map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                  {importSummary.warnings.length > 10 && (
                    <li>…and {importSummary.warnings.length - 10} more warnings.</li>
                  )}
                </ul>
              )}
            </div>
          )}
        </section>

        <section className="glass-card mt-6 overflow-hidden rounded-2xl">
          <div className="border-b border-white/10 px-5 py-4">
            <h2 className="text-sm font-semibold text-white">Users</h2>
          </div>

          {overviewQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
              <Spinner />
              Loading users…
            </div>
          ) : overviewQuery.isError ? (
            <p className="px-5 py-8 text-center text-sm text-rose-200">
              Could not load the admin overview.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-white/[0.02] text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-3 font-medium">
                      User
                    </th>
                    <th scope="col" className="px-5 py-3 font-medium">
                      Sounds
                    </th>
                    <th scope="col" className="px-5 py-3 font-medium">
                      Last login
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {overview?.users.map((user) => (
                    <tr key={user.id} className="transition hover:bg-white/[0.02]">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar user={user} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-100">
                              {user.displayName}
                            </p>
                            <p className="truncate text-xs text-slate-500">@{user.username}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-slate-300">{user.soundCount}</td>
                      <td className="px-5 py-3 text-xs text-slate-400">
                        {formatRelativeTime(user.lastLoginAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {overview && overview.users.length === 0 && (
                <p className="px-5 py-8 text-center text-sm text-slate-400">No users yet.</p>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
