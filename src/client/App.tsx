import { Navigate, Route, Routes } from 'react-router-dom';
import { PlaybackProvider } from './context/PlaybackContext';
import { useAuth } from './hooks/useAuth';
import { Spinner } from './components/Spinner';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { SoundboardPage } from './pages/SoundboardPage';

export function App() {
  const auth = useAuth();

  if (auth.isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Spinner />
          Loading…
        </div>
      </main>
    );
  }

  if (auth.isError) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="glass-panel max-w-md rounded-2xl p-6 text-center">
          <p className="text-sm text-rose-200">Could not reach the server.</p>
          <button
            type="button"
            onClick={() => void auth.refetch()}
            className="mt-4 rounded-xl border border-white/15 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10"
          >
            Try again
          </button>
        </div>
      </main>
    );
  }

  if (!auth.data) {
    return <LoginPage />;
  }

  return (
    <PlaybackProvider>
      <Routes>
        <Route path="/" element={<SoundboardPage me={auth.data} />} />
        <Route path="/admin" element={<AdminPage me={auth.data} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PlaybackProvider>
  );
}
