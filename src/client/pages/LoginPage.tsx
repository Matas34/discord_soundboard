import { Radio, ShieldAlert } from 'lucide-react';
import { startDiscordLogin } from '../lib/api';

const errorMessages: Record<string, string> = {
  not_member: 'That Discord account is not a member of the allowed server.',
  oauth_failed: 'Discord login failed. Please try again.',
  access_denied: 'You cancelled the Discord login.',
};

export function LoginPage() {
  const params = new URLSearchParams(window.location.search);
  const errorCode = params.get('error');
  const errorMessage = errorCode ? errorMessages[errorCode] ?? 'Login failed.' : null;

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <section className="glass-panel w-full max-w-md rounded-3xl p-8 text-center shadow-2xl shadow-slate-950/50">
        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400 to-violet-500 text-slate-950 shadow-xl shadow-cyan-500/25">
          <Radio className="h-8 w-8" />
        </div>

        <h1 className="text-3xl font-bold tracking-tight text-white">Soundboard</h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-400">
          A shared sound library for the Discord server. Log in to upload sounds and
          listen together.
        </p>

        {errorMessage && (
          <div
            role="alert"
            className="mt-6 flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-left text-sm text-rose-200"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <button
          type="button"
          onClick={startDiscordLogin}
          className="mt-8 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#5865F2] px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:bg-[#4752C4] focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
        >
          Log in with Discord
        </button>

        <p className="mt-5 text-xs text-slate-500">
          Only members of the configured Discord server can use this app.
        </p>
      </section>
    </main>
  );
}
