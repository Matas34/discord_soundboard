import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ChevronDown,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Target,
  Undo2,
  Volume2,
} from 'lucide-react';
import {
  EQ_BANDS,
  MAX_BOOST_MULTIPLIER,
  MIN_BOOST_MULTIPLIER,
  TARGET_LUFS,
  type ClipSegment,
  type SoundDraftDto,
  type SoundLoudness,
} from '../../shared/types';
import { getDraftWaveform, measureDraftLoudness } from '../lib/api';
import { volumeToGain } from '../lib/volume';
import { usePlayback } from '../context/PlaybackContext';
import { EqCurve } from './EqCurve';
import { Spinner } from './Spinner';
import { TagPicker } from './TagPicker';

const MIN_CLIP_SECONDS = 0.2;
const MIN_CUT_SECONDS = 0.05;
const EPSILON = 0.001;
const LOUDNESS_DEBOUNCE_MS = 400;

function formatMultiplier(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function eqPreset(values: Record<number, number>): number[] {
  return EQ_BANDS.map((band) => values[band.frequency] ?? 0);
}

const EQ_PRESETS: Array<{ label: string; gains: number[] }> = [
  { label: 'Flat', gains: eqPreset({}) },
  {
    label: 'Reduce noise',
    gains: eqPreset({ 60: -18, 170: -6, 8000: -12, 16000: -24 }),
  },
  { label: 'Less rumble', gains: eqPreset({ 60: -24, 170: -18, 350: -6 }) },
  { label: 'Less hiss', gains: eqPreset({ 3500: -6, 8000: -18, 16000: -24 }) },
  {
    label: 'Voice focus',
    gains: eqPreset({ 60: -18, 170: -10, 3500: 2, 8000: -6, 16000: -18 }),
  },
];

function gainsEqual(left: number[], right: number[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => Math.abs(value - (right[index] ?? 0)) < 0.05)
  );
}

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

interface WaveformView {
  startSeconds: number;
  endSeconds: number;
}

/**
 * Zooms the waveform to the kept region while leaving a visible margin of
 * clipped audio on either side so handles can be pulled back out.
 */
function computeWaveformView(
  segments: ClipSegment[],
  durationSeconds: number,
): WaveformView {
  if (segments.length === 0) {
    return { startSeconds: 0, endSeconds: durationSeconds };
  }

  const keptStart = Math.min(...segments.map((segment) => segment.startSeconds));
  const keptEnd = Math.max(...segments.map((segment) => segment.endSeconds));
  const keptSpan = Math.max(0, keptEnd - keptStart);

  if (keptStart <= 0.001 && keptEnd >= durationSeconds - 0.001) {
    return { startSeconds: 0, endSeconds: durationSeconds };
  }

  const margin = Math.max(0.5, keptSpan * 0.15);
  const startSeconds = Math.max(0, keptStart - margin);
  const endSeconds = Math.min(durationSeconds, keptEnd + margin);

  if (endSeconds - startSeconds < 0.05) {
    return { startSeconds: 0, endSeconds: durationSeconds };
  }

  return { startSeconds, endSeconds };
}

interface ClipEditorProps {
  draft: SoundDraftDto;
  initialName: string;
  tagIds: string[];
  onTagIdsChange: (tagIds: string[]) => void;
  busy: boolean;
  error: string | null;
  confirmLabel?: string;
  busyLabel?: string;
  onCancel: () => void;
  onConfirm: (
    name: string,
    segments: ClipSegment[],
    boostMultiplier: number,
    eqGainsDb: number[],
  ) => void;
}

type DragHandle = 'start' | 'end' | 'move';

export function ClipEditor({
  draft,
  initialName,
  tagIds,
  onTagIdsChange,
  busy,
  error,
  confirmLabel = 'Add to soundboard',
  busyLabel = 'Adding…',
  onCancel,
  onConfirm,
}: ClipEditorProps) {
  const playback = usePlayback();
  const appGain = playback.muted ? 0 : volumeToGain(playback.volume);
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
  const [frozenView, setFrozenView] = useState<WaveformView | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [boostMultiplier, setBoostMultiplier] = useState(1);
  const [multiplierText, setMultiplierText] = useState('1');
  const [eqGains, setEqGains] = useState<number[]>(() => EQ_BANDS.map(() => 0));
  const [measurement, setMeasurement] = useState<
    (SoundLoudness & { key: string }) | null
  >(null);
  const [measuring, setMeasuring] = useState(false);
  const [measureError, setMeasureError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);

  const waveformRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const eqFiltersRef = useRef<BiquadFilterNode[]>([]);
  const boostMultiplierRef = useRef(boostMultiplier);
  const appGainRef = useRef(appGain);
  appGainRef.current = appGain;
  const eqGainsRef = useRef(eqGains);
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

  const view = frozenView ?? computeWaveformView(segments, duration);
  const viewDuration = Math.max(0.001, view.endSeconds - view.startSeconds);
  const timeToPercent = (time: number): number =>
    ((time - view.startSeconds) / viewDuration) * 100;

  const loudnessKey = JSON.stringify({ segments, eqGainsDb: eqGains });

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

    const AudioContextClass =
      window.AudioContext ??
      (window as typeof window & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    let context: AudioContext | null = null;
    let gainNode: GainNode | null = null;
    let masterGain: GainNode | null = null;
    let eqFilters: BiquadFilterNode[] = [];

    if (AudioContextClass) {
      try {
        const audioContext = new AudioContextClass();
        context = audioContext;
        const source = audioContext.createMediaElementSource(audio);
        gainNode = audioContext.createGain();
        gainNode.gain.value = boostMultiplierRef.current;
        source.connect(gainNode);

        let tail: AudioNode = gainNode;
        eqFilters = EQ_BANDS.map((band, index) => {
          const filter = audioContext.createBiquadFilter();
          filter.type = 'peaking';
          filter.frequency.value = band.frequency;
          filter.Q.value = band.q;
          filter.gain.value = eqGainsRef.current[index] ?? 0;
          tail.connect(filter);
          tail = filter;
          return filter;
        });
        masterGain = audioContext.createGain();
        masterGain.gain.value = appGainRef.current;
        tail.connect(masterGain);
        masterGain.connect(audioContext.destination);

        audioContextRef.current = audioContext;
        gainNodeRef.current = gainNode;
        masterGainRef.current = masterGain;
        eqFiltersRef.current = eqFilters;
      } catch {
        if (context) void context.close().catch(() => undefined);
        context = null;
        gainNode = null;
        masterGain = null;
        eqFilters = [];
        audioContextRef.current = null;
        gainNodeRef.current = null;
        masterGainRef.current = null;
        eqFiltersRef.current = [];
      }
    }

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
      if (gainNodeRef.current === gainNode) gainNodeRef.current = null;
      if (masterGainRef.current === masterGain) masterGainRef.current = null;
      if (audioContextRef.current === context) audioContextRef.current = null;
      if (eqFiltersRef.current === eqFilters) eqFiltersRef.current = [];
      if (context) void context.close().catch(() => undefined);
    };
  }, [draft.audioUrl]);

  useEffect(() => {
    boostMultiplierRef.current = boostMultiplier;
    const context = audioContextRef.current;
    const gainNode = gainNodeRef.current;
    if (context && gainNode) {
      gainNode.gain.setValueAtTime(boostMultiplier, context.currentTime);
    } else {
      const audio = audioRef.current;
      if (audio) audio.volume = Math.min(1, boostMultiplier) * appGainRef.current;
    }
  }, [boostMultiplier]);

  useEffect(() => {
    const context = audioContextRef.current;
    const masterGain = masterGainRef.current;
    if (context && masterGain) {
      masterGain.gain.setValueAtTime(appGain, context.currentTime);
    } else {
      const audio = audioRef.current;
      if (audio) audio.volume = Math.min(1, boostMultiplierRef.current) * appGain;
    }
  }, [appGain]);

  useEffect(() => {
    eqGainsRef.current = eqGains;
    const context = audioContextRef.current;
    const filters = eqFiltersRef.current;
    if (!context || filters.length === 0) return;

    filters.forEach((filter, index) => {
      filter.gain.setValueAtTime(eqGains[index] ?? 0, context.currentTime);
    });
  }, [eqGains]);

  useEffect(() => {
    const controller = new AbortController();
    const key = loudnessKey;

    const timer = window.setTimeout(() => {
      setMeasuring(true);
      setMeasureError(null);

      void measureDraftLoudness(
        draft.id,
        { segments: segmentsRef.current, eqGainsDb: eqGainsRef.current },
        controller.signal,
      )
        .then((result) => {
          if (controller.signal.aborted) return;
          setMeasurement({ ...result, key });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setMeasureError(
            error instanceof Error ? error.message : 'Could not measure the loudness.',
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) setMeasuring(false);
        });
    }, LOUDNESS_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [draft.id, loudnessKey]);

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
      const context = audioContextRef.current;
      if (context && context.state === 'suspended') await context.resume();
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const timeAt = (clientX: number): number => {
    const rect = waveformRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return view.startSeconds;
    const ratio = (clientX - rect.left) / rect.width;
    return clamp(view.startSeconds + ratio * viewDuration, view.startSeconds, view.endSeconds);
  };

  const beginDrag =
    (kind: DragHandle, index: number) =>
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      event.stopPropagation();
      setLocalError(null);
      setFrozenView(view);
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
      const delta = ((event.clientX - origin.clientX) / rect.width) * viewDuration;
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
    setFrozenView(null);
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
    setFrozenView(view);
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
    setFrozenView(null);
    applyCut(drag.anchorSeconds, drag.currentSeconds);
  };

  const toggleCutMode = (): void => {
    setLocalError(null);
    setCutMode((current) => !current);
    setCutSelection(null);
    setFrozenView(null);
    stopPreview();
  };

  const undoCut = (): void => {
    const previous = undoStack[undoStack.length - 1];
    if (!previous) return;
    setUndoStack((stack) => stack.slice(0, -1));
    setSegments(previous);
    setLocalError(null);
    setCutMode(false);
    setCutSelection(null);
    setFrozenView(null);
    stopPreview();
  };

  const resetClip = (): void => {
    setSegments([{ startSeconds: 0, endSeconds: maxLength }]);
    setUndoStack([]);
    setLocalError(null);
    setCutMode(false);
    setCutSelection(null);
    setFrozenView(null);
    stopPreview();
  };

  const keptSeconds = totalDuration(segments);
  const isFullClip =
    segments.length === 1 &&
    (segments[0]?.startSeconds ?? 0) <= EPSILON &&
    (segments[0]?.endSeconds ?? 0) >= maxLength - EPSILON;
  const boostGain = boostMultiplier;
  const currentMeasurement =
    measurement && measurement.key === loudnessKey ? measurement : null;
  const baseLufs = currentMeasurement?.lufs ?? null;
  const currentLufs =
    baseLufs === null ? null : baseLufs + 20 * Math.log10(boostMultiplier);
  const targetDelta = currentLufs === null ? null : currentLufs - TARGET_LUFS;
  const onTarget = targetDelta !== null && Math.abs(targetDelta) <= 1;
  const targetTone =
    targetDelta === null
      ? 'text-slate-400'
      : onTarget
        ? 'text-emerald-300'
        : 'text-rose-300';
  const targetChip =
    targetDelta === null
      ? 'border-white/10 bg-slate-950/50'
      : onTarget
        ? 'border-emerald-400/25 bg-emerald-400/10'
        : 'border-rose-400/25 bg-rose-400/10';
  const targetStatus =
    targetDelta === null
      ? ''
      : onTarget
        ? 'on target'
        : targetDelta < 0
          ? `${Math.abs(targetDelta).toFixed(1)} dB quiet`
          : `${targetDelta.toFixed(1)} dB loud`;

  const setMultiplier = (value: number): void => {
    const rounded = Math.round(clamp(value, MIN_BOOST_MULTIPLIER, MAX_BOOST_MULTIPLIER) * 100) / 100;
    setBoostMultiplier(rounded);
    setMultiplierText(formatMultiplier(rounded));
  };

  const handleMultiplierChange = (raw: string): void => {
    setMultiplierText(raw);
    const parsed = Number(raw);
    if (
      raw.trim() !== '' &&
      Number.isFinite(parsed) &&
      parsed >= MIN_BOOST_MULTIPLIER &&
      parsed <= MAX_BOOST_MULTIPLIER
    ) {
      setBoostMultiplier(parsed);
    }
  };

  const handleMultiplierBlur = (): void => {
    const parsed = Number(multiplierText);
    if (multiplierText.trim() === '' || !Number.isFinite(parsed)) {
      setMultiplierText(formatMultiplier(boostMultiplier));
      return;
    }
    setMultiplier(parsed);
  };

  const matchTarget = (): void => {
    if (baseLufs === null) return;
    setMultiplier(10 ** ((TARGET_LUFS - baseLufs) / 20));
  };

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
              {peaks.map((_, index) => {
                const ratio = peaks.length > 1 ? index / (peaks.length - 1) : 0;
                const time = view.startSeconds + ratio * viewDuration;
                const peakIndex =
                  peaks.length > 1
                    ? Math.round((time / duration) * (peaks.length - 1))
                    : 0;
                const peak = peaks[clamp(peakIndex, 0, peaks.length - 1)] ?? 0;
                const kept = segments.some(
                  (segment) =>
                    time >= segment.startSeconds && time <= segment.endSeconds,
                );
                const boostedPeak = peak * boostGain;
                const wouldClip = boostedPeak > 1;
                return (
                  <span
                    key={index}
                    className={`min-h-[2px] flex-1 rounded-full transition-colors ${
                      kept
                        ? wouldClip
                          ? 'bg-amber-300'
                          : 'bg-cyan-300'
                        : 'bg-slate-600/70'
                    }`}
                    style={{
                      height: `${Math.max(3, Math.min(100, boostedPeak * 100))}%`,
                    }}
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
            const left = timeToPercent(segment.startSeconds);
            const width = ((segment.endSeconds - segment.startSeconds) / viewDuration) * 100;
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
                left: `${timeToPercent(cutSelection.startSeconds)}%`,
                width: `${
                  ((cutSelection.endSeconds - cutSelection.startSeconds) / viewDuration) *
                  100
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
                style={{ left: `${timeToPercent(playhead)}%` }}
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

      <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.02]">
        <button
          type="button"
          onClick={() => setVolumeOpen((open) => !open)}
          aria-expanded={volumeOpen}
          aria-controls="clip-volume-panel"
          className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-white/[0.03]"
        >
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Loudness &amp; frequency
            <span className="font-normal text-slate-500">(optional)</span>
          </span>
          <span className="flex items-center gap-2 text-xs">
            <span className="font-medium text-cyan-100">
              ×{formatMultiplier(boostMultiplier)}
            </span>
            {currentLufs !== null ? (
              <span
                className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${targetChip} ${targetTone}`}
              >
                ≈{currentLufs.toFixed(1)} LUFS
              </span>
            ) : currentMeasurement ? (
              <span className="rounded-md border border-rose-400/25 bg-rose-400/10 px-1.5 py-0.5 text-[11px] font-medium text-rose-300">
                too quiet
              </span>
            ) : null}
            <ChevronDown
              className={`h-4 w-4 text-slate-400 transition-transform ${
                volumeOpen ? 'rotate-180' : ''
              }`}
            />
          </span>
        </button>

        {volumeOpen && (
          <div id="clip-volume-panel" className="border-t border-white/10 px-3 py-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="clip-multiplier"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  Volume
                </label>
                <div className="flex items-center gap-1">
                  <span className="text-sm text-slate-400">×</span>
                  <input
                    id="clip-multiplier"
                    type="number"
                    inputMode="decimal"
                    min={MIN_BOOST_MULTIPLIER}
                    max={MAX_BOOST_MULTIPLIER}
                    step={0.05}
                    value={multiplierText}
                    onChange={(event) => handleMultiplierChange(event.target.value)}
                    onBlur={handleMultiplierBlur}
                    disabled={busy}
                    className="w-20 rounded-lg border border-white/15 bg-slate-900/80 px-2.5 py-1.5 text-sm text-white outline-none transition focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setMultiplier(1)}
                    disabled={busy || boostMultiplier === 1}
                    className="rounded-lg px-2 py-1 text-xs text-slate-400 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
                  >
                    Reset
                  </button>
                </div>
              </div>

              <div
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
                  currentMeasurement ? targetChip : 'border-white/10 bg-slate-950/50'
                }`}
              >
                <span className="text-[10px] uppercase tracking-wide text-slate-500">
                  Loudness
                </span>
                {measureError && !currentMeasurement ? (
                  <span className="text-xs text-rose-300">{measureError}</span>
                ) : !currentMeasurement ? (
                  <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Measuring
                  </span>
                ) : currentLufs === null ? (
                  <span className="text-xs text-rose-300">Too quiet</span>
                ) : (
                  <>
                    <span className={`text-sm font-semibold ${targetTone}`}>
                      ≈{currentLufs.toFixed(1)} LUFS
                    </span>
                    <span className={`text-[10px] ${targetTone}`}>{targetStatus}</span>
                  </>
                )}
                <span className="text-[10px] text-slate-500">target {TARGET_LUFS}</span>
              </div>

              <button
                type="button"
                onClick={matchTarget}
                disabled={busy || measuring || baseLufs === null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-400/90 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Target className="h-3.5 w-3.5" />
                Match target
              </button>
            </div>

            <div className="mt-4 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-300">Frequency curve</p>
                <div className="flex flex-wrap items-center gap-1">
                  {EQ_PRESETS.map((preset) => {
                    const active = gainsEqual(eqGains, preset.gains);
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setEqGains(preset.gains)}
                        disabled={busy}
                        aria-pressed={active}
                        className={`rounded-lg border px-2 py-0.5 text-[11px] transition disabled:opacity-40 ${
                          active
                            ? 'border-cyan-300/60 bg-cyan-400/15 text-cyan-100'
                            : 'border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="mt-2">
                <EqCurve gains={eqGains} onChange={setEqGains} disabled={busy} />
              </div>
              <p className="mt-2 text-xs text-slate-400">
                Each point controls a frequency range. Drag it down to make that range
                quieter, or up to make it louder. Cut lows to reduce rumble or hum; cut highs
                to reduce hiss. Noise that overlaps the voice can only be reduced partially.
              </p>
            </div>
          </div>
        )}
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

          <button
            type="button"
            onClick={resetClip}
            disabled={busy || isFullClip}
            title="Restore the full clip length"
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
          >
            <RotateCcw className="h-4 w-4" />
            Reset clip
          </button>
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
            onClick={() => onConfirm(name.trim(), segments, boostMultiplier, eqGains)}
            disabled={busy || !valid}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
