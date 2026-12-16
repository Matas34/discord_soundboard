import { useEffect, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { FileAudio, Loader2, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import type { SoundDto } from '../../shared/types';
import { uploadSound } from '../lib/api';

const MAX_BYTES = 100 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([
  '.mp3',
  '.mp4',
  '.m4a',
  '.wav',
  '.ogg',
  '.opus',
  '.webm',
]);

const accept = {
  'audio/mpeg': ['.mp3'],
  'audio/mp4': ['.m4a', '.mp4'],
  'audio/wav': ['.wav'],
  'audio/ogg': ['.ogg', '.opus'],
  'audio/webm': ['.webm'],
  'video/mp4': ['.mp4'],
  'video/webm': ['.webm'],
};

function baseName(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  return (lastDot > 0 ? fileName.slice(0, lastDot) : fileName).slice(0, 100);
}

interface UploadDialogProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (sound: SoundDto) => void;
}

export function UploadDialog({ open, onClose, onUploaded }: UploadDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [progress, setProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setFile(null);
      setName('');
      setProgress(0);
      setUploading(false);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !uploading) onClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, uploading, onClose]);

  const selectFile = (selected: File | null): void => {
    if (!selected) return;

    const extension = selected.name.slice(selected.name.lastIndexOf('.')).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      setError('Unsupported file type. Use MP3, MP4, M4A, WAV, OGG, OPUS, or WEBM.');
      return;
    }

    if (selected.size > MAX_BYTES) {
      setError('File is larger than 100 MB.');
      return;
    }

    setError(null);
    setFile(selected);
    setName(baseName(selected.name));
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: (accepted) => selectFile(accepted[0] ?? null),
    accept,
    multiple: false,
    maxSize: MAX_BYTES,
    onDropRejected: (rejections) => {
      const reason = rejections[0]?.errors[0]?.code;
      setError(
        reason === 'file-too-large'
          ? 'File is larger than 100 MB.'
          : 'Unsupported file type. Use MP3, MP4, M4A, WAV, OGG, OPUS, or WEBM.',
      );
    },
    disabled: uploading,
  });

  if (!open) return null;

  const submit = async (): Promise<void> => {
    if (!file || uploading) return;

    setUploading(true);
    setError(null);
    setProgress(0);

    try {
      const sound = await uploadSound(file, name, setProgress);
      toast.success(`Uploaded “${sound.name}”.`);
      onUploaded(sound);
    } catch (uploadError) {
      const message =
        uploadError instanceof Error ? uploadError.message : 'Could not upload the sound.';
      setError(message);
      toast.error(message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-title"
    >
      <div className="glass-panel w-full max-w-lg rounded-2xl p-6 shadow-2xl shadow-slate-950/60">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="upload-title" className="text-lg font-semibold text-white">
              Upload a sound
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Up to 100 MB. The first 45 seconds of the audio track are kept; video is
              discarded.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
            aria-label="Close upload dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5">
          {file ? (
            <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-cyan-400/10 text-cyan-300">
                <FileAudio className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-white">{file.name}</p>
                <p className="text-xs text-slate-400">
                  {(file.size / 1024 / 1024).toFixed(1)} MB
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setFile(null);
                  setName('');
                  setProgress(0);
                }}
                disabled={uploading}
                className="rounded-lg px-2 py-1 text-xs text-slate-300 transition hover:bg-white/10 disabled:opacity-40"
              >
                Change
              </button>
            </div>
          ) : (
            <div
              {...getRootProps()}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
                isDragActive
                  ? 'border-cyan-300/70 bg-cyan-400/5'
                  : 'border-white/15 bg-white/[0.02] hover:border-cyan-300/40'
              }`}
            >
              <input {...getInputProps()} />
              <UploadCloud className="h-8 w-8 text-slate-400" />
              <p className="mt-3 text-sm font-medium text-slate-200">
                {isDragActive ? 'Drop the file here' : 'Drop a file or click to browse'}
              </p>
              <p className="mt-1 text-xs text-slate-500">MP3, MP4, M4A, WAV, OGG, OPUS, WEBM</p>
            </div>
          )}
        </div>

        <label className="mt-5 block text-xs font-medium text-slate-300" htmlFor="sound-name">
          Name
        </label>
        <input
          id="sound-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={100}
          placeholder="Sound name"
          disabled={uploading}
          className="mt-2 w-full rounded-xl border border-white/15 bg-slate-900/80 px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
        />

        {error && (
          <p
            role="alert"
            aria-live="polite"
            className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </p>
        )}

        {uploading && (
          <div className="mt-4" aria-live="polite">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Uploading and converting…</span>
              <span>{progress}%</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-violet-500 transition-all"
                style={{ width: `${Math.max(4, progress)}%` }}
              />
            </div>
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="rounded-xl px-4 py-2 text-sm text-slate-300 transition hover:bg-white/10 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!file || uploading}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {uploading && <Loader2 className="h-4 w-4 animate-spin" />}
            {uploading ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      </div>
    </div>
  );
}
