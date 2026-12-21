import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Loader2, Pause, Play, Scissors } from 'lucide-react';
import type { SoundDraftDto } from '../../shared/types';
import { getDraftWaveform } from '../lib/api';
import { Spinner } from './Spinner';
import { TagPicker } from './TagPicker';

const MIN_CLIP_SECONDS = 0.2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function formatSeconds(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return `${minutes}:${remainder.toFixed(1).padStart(4, '0')}`;
}

interface ClipEditorProps {
  draft: SoundDraftDto;
  initialName: string;
  tagIds: string[];
  onTagIdsChange: (tagIds: string[]) => void;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (
    name: string,
    range: { startSeconds: number; endSeconds: number },
  ) => void;
}

export function ClipEditor({
  draft,
  initialName,
  tagIds,
  onTagIdsChange,
  busy,
  error,
  onCancel,
  onConfirm,
}: ClipEditorProps) {
  const duration = Math.max(0.001, draft.durationMs / 1000);
  const maxLength = Math.max(
    Math.min(MIN_CLIP_SECONDS, duration),
    Math.min(draft.maxDurationMs / 1000, duration),
  );
  const minLength = Math.min(MIN_CLIP_SECONDS, duration);

  const [name, setName] = useState(initialName);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [waveformError, setWaveformError] = useState<string | null>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(maxLength);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);

  const waveformRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const dragRef = useRef<'start' | 'end' | 'move' | null>(null);
  const moveOriginRef = useRef<{ clientX: number; start: number; end: number } | null>(null);
  const startRef = useRef(start);
  const endRef = useRef(end);
  startRef.current = start;
  endRef.current = end;

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    setPeaks(null);
    setWaveformError(null);

    void getDraftWaveform(draft.id, controller.signal)
      .then((waveform) => {
        if (!cancelled) setPeaks(waveform.peaks);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        const message =
          loadError instanceof Error ? loadError.message : 'Could not load the audio levels.';
        setWaveformError(message);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [draft.id]);

  useEffect(() => {
    const audio = new Audio(draft.audioUrl);
    audio.preload = 'auto';
    audioRef.current = audio;

    const handleEnded = (): void => {
      setPlaying(false);
      setPlayhead(startRef.current);
    };

    audio.addEventListener('ended', handleEnded);

    return () => {
      audio.removeEventListener('ended', handleEnded);
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      if (audioRef.current === audio) audioRef.current = null;
    };
  }, [draft.audioUrl]);

  useEffect(() => {
    if (!playing) return;

    let frame = 0;
    const tick = (): void => {
      const audio = audioRef.current;
      if (!audio) return;

      if (audio.currentTime >= end) {
        audio.pause();
        setPlaying(false);
        setPlayhead(start);
        return;
      }

      setPlayhead(audio.currentTime);
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, start, end]);

  const stopPreview = useCallback((resetToStart = true) => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      if (resetToStart) audio.currentTime = startRef.current;
    }
    setPlaying(false);
    if (resetToStart) setPlayhead(startRef.current);
  }, []);

  const togglePreview = async (): Promise<void> => {
    const audio = audioRef.current;
    if (!audio) return;

    if (playing) {
      stopPreview();
      return;
    }

    audio.currentTime = start;
    setPlayhead(start);

    try {
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const timeAt = (clientX: number): number => {
    const rect = waveformRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return clamp(((clientX - rect.left) / rect.width) * duration, 0, duration);
  };

  const updateStart = (value: number): void => {
    const lower = Math.max(0, end - maxLength);
    const upper = Math.max(lower, end - minLength);
    setStart(clamp(value, lower, upper));
  };

  const updateEnd = (value: number): void => {
    const lower = Math.min(duration, start + minLength);
    const upper = Math.min(duration, start + maxLength);
    setEnd(clamp(value, lower, upper));
  };

  const beginDrag =
    (handle: 'start' | 'end' | 'move') =>
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      dragRef.current = handle;
      if (handle === 'move') {
        moveOriginRef.current = { clientX: event.clientX, start, end };
      }
      stopPreview();
      event.currentTarget.setPointerCapture(event.pointerId);
    };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (!dragRef.current) return;

    if (dragRef.current === 'move') {
      const origin = moveOriginRef.current;
      if (!origin) return;
      const rect = waveformRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0) return;
      const delta = ((event.clientX - origin.clientX) / rect.width) * duration;
      const length = origin.end - origin.start;
      const nextStart = clamp(origin.start + delta, 0, Math.max(0, duration - length));
      setStart(nextStart);
      setEnd(nextStart + length);
      return;
    }

    const time = timeAt(event.clientX);
    if (dragRef.current === 'start') updateStart(time);
    else updateEnd(time);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    dragRef.current = null;
    moveOriginRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const selectionSeconds = end - start;
  const valid =
    name.trim().length > 0 &&
    selectionSeconds >= minLength - 0.001 &&
    selectionSeconds <= maxLength + 0.001;

  const startPercent = (start / duration) * 100;
  const endPercent = (end / duration) * 100;

  return (
    <div className="mt-5">
      <div className="flex items-center gap-2 rounded-xl border border-cyan-300/20 bg-cyan-400/[0.06] px-3 py-2 text-xs text-cyan-100">
        <Scissors className="h-3.5 w-3.5 shrink-0" />
        <span>
          Drag the handles to keep only the part you want, or drag the highlighted area to
          move it. Preview it before adding it to the soundboard.
        </span>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>Audio level</span>
          <span>
            {formatSeconds(start)} – {formatSeconds(end)}
          </span>
        </div>

        <div
          ref={waveformRef}
          className="relative mt-2 h-32 select-none overflow-hidden rounded-xl border border-white/10 bg-slate-950/70"
        >
          {peaks ? (
            <div className="absolute inset-0 flex items-center gap-px px-1">
              {peaks.map((peak, index) => {
                const ratio = peaks.length > 1 ? index / (peaks.length - 1) : 0;
                const time = ratio * duration;
                const selected = time >= start && time <= end;
                return (
                  <span
                    key={index}
                    className={`min-h-[2px] flex-1 rounded-full transition-colors ${
                      selected ? 'bg-cyan-300' : 'bg-slate-600/70'
                    }`}
                    style={{ height: `${Math.max(3, Math.min(100, peak * 100))}%` }}
                  />
                );
              })}
            </div>
          ) : waveformError ? (
            <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-amber-200/80">
              {waveformError}
            </div>
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-slate-400">
              <Spinner />
            </div>
          )}

          <div
            className="pointer-events-none absolute inset-y-0 border-x-2 border-cyan-300/80 bg-cyan-400/10"
            style={{
              left: `${startPercent}%`,
              width: `${Math.max(0, endPercent - startPercent)}%`,
            }}
          />

          {playing && playhead >= start && playhead <= end && (
            <div
              className="pointer-events-none absolute inset-y-0 z-10 w-px bg-white/90"
              style={{ left: `${(playhead / duration) * 100}%` }}
            />
          )}

          <button
            type="button"
            aria-label="Move clip selection"
            onPointerDown={beginDrag('move')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute inset-y-0 z-10 cursor-grab touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 active:cursor-grabbing"
            style={{
              left: `${startPercent}%`,
              width: `${Math.max(0, endPercent - startPercent)}%`,
            }}
          />

          <button
            type="button"
            aria-label="Clip start"
            onPointerDown={beginDrag('start')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute inset-y-0 z-20 w-4 -translate-x-1/2 cursor-ew-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
            style={{ left: `${startPercent}%` }}
          >
            <span className="mx-auto block h-full w-1 rounded-full bg-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.7)]" />
          </button>

          <button
            type="button"
            aria-label="Clip end"
            onPointerDown={beginDrag('end')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute inset-y-0 z-20 w-4 -translate-x-1/2 cursor-ew-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
            style={{ left: `${endPercent}%` }}
          >
            <span className="mx-auto block h-full w-1 rounded-full bg-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.7)]" />
          </button>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-slate-400">
          <span>
            Selected <span className="text-slate-200">{formatSeconds(selectionSeconds)}</span>
            {' · '}Max {formatSeconds(draft.maxDurationMs / 1000)}
          </span>
          <span>
            Source <span className="text-slate-200">{formatSeconds(duration)}</span>
          </span>
        </div>
      </div>

      <div className="mt-4">
        <label className="block text-xs font-medium text-slate-300" htmlFor="clip-name">
          Name
        </label>
        <input
          id="clip-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={100}
          placeholder="Sound name"
          disabled={busy}
          className="mt-2 w-full rounded-xl border border-white/15 bg-slate-900/80 px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
        />
      </div>

      <div className="mt-4">
        <p className="text-xs font-medium text-slate-300">Tags</p>
        <div className="mt-2">
          <TagPicker
            selectedIds={tagIds}
            onChange={onTagIdsChange}
            disabled={busy}
          />
        </div>
      </div>

      {error && (
        <p
          role="alert"
          aria-live="polite"
          className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => void togglePreview()}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          {playing ? 'Stop preview' : 'Preview clip'}
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-xl px-4 py-2 text-sm text-slate-300 transition hover:bg-white/10 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(name.trim(), { startSeconds: start, endSeconds: end })}
            disabled={busy || !valid}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? 'Adding…' : 'Add to soundboard'}
          </button>
        </div>
      </div>
    </div>
  );
}
