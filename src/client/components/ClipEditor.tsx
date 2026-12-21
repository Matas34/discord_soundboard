import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Loader2, Pause, Play, Scissors, Undo2 } from 'lucide-react';
import type { ClipSegment, SoundDraftDto } from '../../shared/types';
import { getDraftWaveform } from '../lib/api';
import { Spinner } from './Spinner';
import { TagPicker } from './TagPicker';

const MIN_CLIP_SECONDS = 0.2;
const MIN_CUT_SECONDS = 0.05;
const EPSILON = 0.001;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function formatSeconds(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return `${minutes}:${remainder.toFixed(1).padStart(4, '0')}`;
}

function normalizeSegments(segments: ClipSegment[]): ClipSegment[] {
  const sorted = [...segments]
    .filter((segment) => segment.endSeconds - segment.startSeconds > 0.0001)
    .sort((a, b) => a.startSeconds - b.startSeconds);
  const result: ClipSegment[] = [];

  for (const segment of sorted) {
    const previous = result[result.length - 1];
    if (previous && segment.startSeconds <= previous.endSeconds + EPSILON) {
      previous.endSeconds = Math.max(previous.endSeconds, segment.endSeconds);
    } else {
      result.push({ ...segment });
    }
  }

  return result;
}

function totalDuration(segments: ClipSegment[]): number {
  return segments.reduce(
    (sum, segment) => sum + (segment.endSeconds - segment.startSeconds),
    0,
  );
}

interface ClipEditorProps {
  draft: SoundDraftDto;
  initialName: string;
  tagIds: string[];
  onTagIdsChange: (tagIds: string[]) => void;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (name: string, segments: ClipSegment[]) => void;
}

type DragHandle = 'start' | 'end' | 'move';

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
  const [segments, setSegments] = useState<ClipSegment[]>([
    { startSeconds: 0, endSeconds: maxLength },
  ]);
  const [undoStack, setUndoStack] = useState<ClipSegment[][]>([]);
  const [cutMode, setCutMode] = useState(false);
  const [cutSelection, setCutSelection] = useState<ClipSegment | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);

  const waveformRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const dragRef = useRef<{ kind: DragHandle; index: number } | null>(null);
  const moveOriginRef = useRef<{
    clientX: number;
    startSeconds: number;
    endSeconds: number;
  } | null>(null);
  const cutDragRef = useRef<{ anchorSeconds: number; currentSeconds: number } | null>(null);
  const playIndexRef = useRef(0);
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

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
      const first = segmentsRef.current[0];
      const start = first?.startSeconds ?? 0;
      setPlayhead(start);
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

      const currentSegments = segmentsRef.current;
      let index = playIndexRef.current;
      let segment = currentSegments[index];

      while (segment && audio.currentTime >= segment.endSeconds - 0.01) {
        index += 1;
        segment = currentSegments[index];
        if (segment) {
          audio.currentTime = segment.startSeconds;
          playIndexRef.current = index;
        }
      }

      if (!segment) {
        audio.pause();
        setPlaying(false);
        const first = currentSegments[0];
        if (first) {
          audio.currentTime = first.startSeconds;
          setPlayhead(first.startSeconds);
        }
        return;
      }

      setPlayhead(audio.currentTime);
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const stopPreview = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      const first = segmentsRef.current[0];
      const start = first?.startSeconds ?? 0;
      audio.currentTime = start;
      setPlayhead(start);
    }
    setPlaying(false);
  }, []);

  const togglePreview = async (): Promise<void> => {
    const audio = audioRef.current;
    if (!audio) return;

    if (playing) {
      stopPreview();
      return;
    }

    const first = segmentsRef.current[0];
    if (!first) return;

    playIndexRef.current = 0;
    audio.currentTime = first.startSeconds;
    setPlayhead(first.startSeconds);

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

  const beginDrag =
    (kind: DragHandle, index: number) =>
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      event.stopPropagation();
      setLocalError(null);
      dragRef.current = { kind, index };
      if (kind === 'move') {
        const segment = segmentsRef.current[index];
        if (!segment) return;
        moveOriginRef.current = {
          clientX: event.clientX,
          startSeconds: segment.startSeconds,
          endSeconds: segment.endSeconds,
        };
      }
      stopPreview();
      event.currentTarget.setPointerCapture(event.pointerId);
    };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'move') {
      const origin = moveOriginRef.current;
      if (!origin) return;
      const rect = waveformRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0) return;
      const currentSegments = segmentsRef.current;
      const delta = ((event.clientX - origin.clientX) / rect.width) * duration;
      const length = origin.endSeconds - origin.startSeconds;
      const previousEnd = currentSegments[drag.index - 1]?.endSeconds ?? 0;
      const nextStart = currentSegments[drag.index + 1]?.startSeconds ?? duration;
      const lower = Math.max(0, previousEnd);
      const upper = Math.max(lower, Math.min(nextStart - length, duration - length));
      const nextStartSeconds = clamp(origin.startSeconds + delta, lower, upper);

      setSegments((current) =>
        current.map((segment, index) =>
          index === drag.index
            ? {
                startSeconds: nextStartSeconds,
                endSeconds: nextStartSeconds + length,
              }
            : segment,
        ),
      );
      return;
    }

    const time = timeAt(event.clientX);
    setSegments((current) => {
      const segment = current[drag.index];
      if (!segment) return current;

      const otherTotal = current.reduce(
        (sum, item, index) =>
          index === drag.index ? sum : sum + (item.endSeconds - item.startSeconds),
        0,
      );
      const allowedLength = Math.max(0, maxLength - otherTotal);

      if (drag.kind === 'start') {
        const previousEnd = current[drag.index - 1]?.endSeconds ?? 0;
        const lower = Math.max(previousEnd, segment.endSeconds - allowedLength, 0);
        const upper = Math.max(lower, segment.endSeconds - minLength);
        const nextStart = clamp(time, lower, upper);
        return current.map((item, index) =>
          index === drag.index
            ? { startSeconds: nextStart, endSeconds: item.endSeconds }
            : item,
        );
      }

      const nextBoundary = current[drag.index + 1]?.startSeconds ?? duration;
      const lower = segment.startSeconds + minLength;
      const upper = Math.min(
        nextBoundary,
        duration,
        segment.startSeconds + allowedLength,
      );
      const nextEnd = clamp(time, lower, Math.max(lower, upper));
      return current.map((item, index) =>
        index === drag.index
          ? { startSeconds: item.startSeconds, endSeconds: nextEnd }
          : item,
      );
    });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    dragRef.current = null;
    moveOriginRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setSegments((current) => normalizeSegments(current));
  };

  const applyCut = (anchorSeconds: number, currentSeconds: number): void => {
    const cutStart = clamp(Math.min(anchorSeconds, currentSeconds), 0, duration);
    const cutEnd = clamp(Math.max(anchorSeconds, currentSeconds), 0, duration);
    if (cutEnd - cutStart < MIN_CUT_SECONDS) {
      setLocalError('Drag across the part of the waveform you want to remove.');
      return;
    }

    const current = segmentsRef.current;
    const next: ClipSegment[] = [];
    let invalid = false;

    for (const segment of current) {
      if (cutEnd <= segment.startSeconds || cutStart >= segment.endSeconds) {
        next.push({ ...segment });
        continue;
      }

      const leftEnd = Math.min(cutStart, segment.endSeconds);
      if (leftEnd > segment.startSeconds) {
        if (leftEnd - segment.startSeconds >= minLength - EPSILON) {
          next.push({ startSeconds: segment.startSeconds, endSeconds: leftEnd });
        } else {
          invalid = true;
          break;
        }
      }

      const rightStart = Math.max(cutEnd, segment.startSeconds);
      if (rightStart < segment.endSeconds) {
        if (segment.endSeconds - rightStart >= minLength - EPSILON) {
          next.push({ startSeconds: rightStart, endSeconds: segment.endSeconds });
        } else {
          invalid = true;
          break;
        }
      }
    }

    if (invalid) {
      setLocalError(
        `Each remaining section must be at least ${minLength.toFixed(1)} seconds long.`,
      );
      return;
    }

    const normalized = normalizeSegments(next);
    if (normalized.length === 0) {
      setLocalError('Leave at least one section of the sound.');
      return;
    }

    setUndoStack((stack) => [...stack, current]);
    setSegments(normalized);
    setLocalError(null);
    setCutMode(false);
  };

  const handleWaveformPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!cutMode) return;
    event.preventDefault();
    setLocalError(null);
    stopPreview();
    const time = timeAt(event.clientX);
    cutDragRef.current = { anchorSeconds: time, currentSeconds: time };
    setCutSelection({ startSeconds: time, endSeconds: time });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleWaveformPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = cutDragRef.current;
    if (!drag) return;
    const time = timeAt(event.clientX);
    drag.currentSeconds = time;
    setCutSelection({
      startSeconds: Math.min(drag.anchorSeconds, time),
      endSeconds: Math.max(drag.anchorSeconds, time),
    });
  };

  const handleWaveformPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = cutDragRef.current;
    if (!drag) return;
    cutDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setCutSelection(null);
    applyCut(drag.anchorSeconds, drag.currentSeconds);
  };

  const toggleCutMode = (): void => {
    setLocalError(null);
    setCutMode((current) => !current);
    setCutSelection(null);
    stopPreview();
  };

  const undoCut = (): void => {
    const previous = undoStack[undoStack.length - 1];
    if (!previous) return;
    setUndoStack((stack) => stack.slice(0, -1));
    setSegments(previous);
    setLocalError(null);
    setCutMode(false);
    stopPreview();
  };

  const keptSeconds = totalDuration(segments);
  const valid =
    name.trim().length > 0 &&
    segments.length > 0 &&
    keptSeconds >= minLength - EPSILON &&
    keptSeconds <= maxLength + EPSILON;
  const shownError = localError ?? error;

  return (
    <div className="mt-5">
      <div className="flex items-center gap-2 rounded-xl border border-cyan-300/20 bg-cyan-400/[0.06] px-3 py-2 text-xs text-cyan-100">
        <Scissors className="h-3.5 w-3.5 shrink-0" />
        <span>
          {cutMode
            ? 'Drag across the waveform to remove that section. Kept sections stay highlighted.'
            : 'Drag the handles to trim, drag a highlighted section to move it, or use “Cut out section” to remove parts in the middle.'}
        </span>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>Audio level</span>
          <span>
            {segments
              .map(
                (segment) =>
                  `${formatSeconds(segment.startSeconds)} – ${formatSeconds(segment.endSeconds)}`,
              )
              .join(' · ')}
          </span>
        </div>

        <div
          ref={waveformRef}
          onPointerDown={handleWaveformPointerDown}
          onPointerMove={handleWaveformPointerMove}
          onPointerUp={handleWaveformPointerUp}
          onPointerCancel={handleWaveformPointerUp}
          className={`relative mt-2 h-32 select-none overflow-hidden rounded-xl border border-white/10 bg-slate-950/70 ${
            cutMode ? 'cursor-crosshair touch-none' : ''
          }`}
        >
          {peaks ? (
            <div className="absolute inset-0 flex items-center gap-px px-1">
              {peaks.map((peak, index) => {
                const ratio = peaks.length > 1 ? index / (peaks.length - 1) : 0;
                const time = ratio * duration;
                const kept = segments.some(
                  (segment) =>
                    time >= segment.startSeconds && time <= segment.endSeconds,
                );
                return (
                  <span
                    key={index}
                    className={`min-h-[2px] flex-1 rounded-full transition-colors ${
                      kept ? 'bg-cyan-300' : 'bg-slate-600/70'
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

          {segments.map((segment, index) => {
            const left = (segment.startSeconds / duration) * 100;
            const width = ((segment.endSeconds - segment.startSeconds) / duration) * 100;
            return (
              <div
                key={index}
                className="pointer-events-none absolute inset-y-0 border-x-2 border-cyan-300/80 bg-cyan-400/10"
                style={{ left: `${left}%`, width: `${Math.max(0, width)}%` }}
              >
                {!cutMode && (
                  <>
                    <button
                      type="button"
                      aria-label={`Move section ${index + 1}`}
                      onPointerDown={beginDrag('move', index)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      className="pointer-events-auto absolute inset-0 z-10 cursor-grab touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 active:cursor-grabbing"
                    />
                    <button
                      type="button"
                      aria-label={`Section ${index + 1} start`}
                      onPointerDown={beginDrag('start', index)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      className="pointer-events-auto absolute inset-y-0 left-0 z-20 w-4 -translate-x-1/2 cursor-ew-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                    >
                      <span className="mx-auto block h-full w-1 rounded-full bg-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.7)]" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Section ${index + 1} end`}
                      onPointerDown={beginDrag('end', index)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      className="pointer-events-auto absolute inset-y-0 right-0 z-20 w-4 translate-x-1/2 cursor-ew-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                    >
                      <span className="mx-auto block h-full w-1 rounded-full bg-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.7)]" />
                    </button>
                  </>
                )}
              </div>
            );
          })}

          {cutSelection && cutSelection.endSeconds > cutSelection.startSeconds && (
            <div
              className="pointer-events-none absolute inset-y-0 border-x-2 border-rose-400/80 bg-rose-500/20"
              style={{
                left: `${(cutSelection.startSeconds / duration) * 100}%`,
                width: `${
                  ((cutSelection.endSeconds - cutSelection.startSeconds) / duration) * 100
                }%`,
              }}
            />
          )}

          {playing &&
            segments.some(
              (segment) =>
                playhead >= segment.startSeconds && playhead <= segment.endSeconds,
            ) && (
              <div
                className="pointer-events-none absolute inset-y-0 z-10 w-px bg-white/90"
                style={{ left: `${(playhead / duration) * 100}%` }}
              />
            )}
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-slate-400">
          <span>
            Kept <span className="text-slate-200">{formatSeconds(keptSeconds)}</span>
            {segments.length > 1 && (
              <>
                {' · '}
                <span className="text-slate-200">{segments.length} sections</span>
              </>
            )}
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

      {shownError && (
        <p
          role="alert"
          aria-live="polite"
          className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {shownError}
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void togglePreview()}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
          >
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {playing ? 'Stop preview' : 'Preview clip'}
          </button>

          <button
            type="button"
            onClick={toggleCutMode}
            disabled={busy}
            aria-pressed={cutMode}
            className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition disabled:opacity-40 ${
              cutMode
                ? 'border-rose-400/60 bg-rose-500/15 text-rose-100'
                : 'border-white/15 text-slate-200 hover:bg-white/10'
            }`}
          >
            <Scissors className="h-4 w-4" />
            {cutMode ? 'Cancel cut' : 'Cut out section'}
          </button>

          {undoStack.length > 0 && !cutMode && (
            <button
              type="button"
              onClick={undoCut}
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
            >
              <Undo2 className="h-4 w-4" />
              Undo cut
            </button>
          )}
        </div>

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
            onClick={() => onConfirm(name.trim(), segments)}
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
