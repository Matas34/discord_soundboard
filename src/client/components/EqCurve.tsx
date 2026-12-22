import {
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { EQ_BANDS, EQ_MAX_GAIN_DB, EQ_MIN_GAIN_DB } from '../../shared/types';

const VIEW_WIDTH = 640;
const VIEW_HEIGHT = 180;
const PADDING_LEFT = 34;
const PADDING_RIGHT = 12;
const PADDING_TOP = 14;
const PADDING_BOTTOM = 24;
const PLOT_WIDTH = VIEW_WIDTH - PADDING_LEFT - PADDING_RIGHT;
const PLOT_HEIGHT = VIEW_HEIGHT - PADDING_TOP - PADDING_BOTTOM;
const GAIN_RANGE = EQ_MAX_GAIN_DB - EQ_MIN_GAIN_DB;
const MIN_FREQUENCY = 40;
const MAX_FREQUENCY = 16000;
const PREVIEW_SAMPLE_RATE = 48000;
const CURVE_SAMPLES = 180;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function frequencyToX(frequency: number): number {
  const ratio =
    Math.log(frequency / MIN_FREQUENCY) / Math.log(MAX_FREQUENCY / MIN_FREQUENCY);
  return PADDING_LEFT + ratio * PLOT_WIDTH;
}

function gainToY(gainDb: number): number {
  return PADDING_TOP + ((EQ_MAX_GAIN_DB - gainDb) / GAIN_RANGE) * PLOT_HEIGHT;
}

function yToGain(y: number): number {
  return EQ_MAX_GAIN_DB - ((y - PADDING_TOP) / PLOT_HEIGHT) * GAIN_RANGE;
}

function formatFrequency(frequency: number): string {
  if (frequency < 1000) return String(frequency);
  const kilohertz = frequency / 1000;
  return `${Number.isInteger(kilohertz) ? kilohertz : kilohertz.toFixed(1)}k`;
}

/**
 * Magnitude response of a digital peaking EQ biquad (Audio EQ Cookbook) at a
 * given frequency, used to draw the combined curve of all bands.
 */
function peakingResponseDb(
  frequency: number,
  bandFrequency: number,
  q: number,
  gainDb: number,
): number {
  if (gainDb === 0) return 0;

  const amplitude = 10 ** (gainDb / 40);
  const omega0 = (2 * Math.PI * bandFrequency) / PREVIEW_SAMPLE_RATE;
  const alpha = Math.sin(omega0) / (2 * q);
  const cosOmega0 = Math.cos(omega0);

  const b0 = 1 + alpha * amplitude;
  const b1 = -2 * cosOmega0;
  const b2 = 1 - alpha * amplitude;
  const a0 = 1 + alpha / amplitude;
  const a1 = -2 * cosOmega0;
  const a2 = 1 - alpha / amplitude;

  const omega = (2 * Math.PI * frequency) / PREVIEW_SAMPLE_RATE;
  const cosOmega = Math.cos(omega);
  const sinOmega = Math.sin(omega);
  const cos2Omega = Math.cos(2 * omega);
  const sin2Omega = Math.sin(2 * omega);

  const numeratorReal = b0 + b1 * cosOmega + b2 * cos2Omega;
  const numeratorImaginary = -(b1 * sinOmega + b2 * sin2Omega);
  const denominatorReal = a0 + a1 * cosOmega + a2 * cos2Omega;
  const denominatorImaginary = -(a1 * sinOmega + a2 * sin2Omega);

  const numerator = Math.hypot(numeratorReal, numeratorImaginary);
  const denominator = Math.hypot(denominatorReal, denominatorImaginary);
  return 20 * Math.log10(numerator / denominator);
}

function buildCurvePaths(gains: number[]): { curve: string; area: string } {
  const points: Array<{ x: number; y: number }> = [];

  for (let index = 0; index <= CURVE_SAMPLES; index += 1) {
    const ratio = index / CURVE_SAMPLES;
    const frequency = MIN_FREQUENCY * (MAX_FREQUENCY / MIN_FREQUENCY) ** ratio;
    let totalDb = 0;

    for (let bandIndex = 0; bandIndex < EQ_BANDS.length; bandIndex += 1) {
      const band = EQ_BANDS[bandIndex];
      if (!band) continue;
      totalDb += peakingResponseDb(
        frequency,
        band.frequency,
        band.q,
        gains[bandIndex] ?? 0,
      );
    }

    points.push({
      x: PADDING_LEFT + ratio * PLOT_WIDTH,
      y: gainToY(clamp(totalDb, EQ_MIN_GAIN_DB, EQ_MAX_GAIN_DB)),
    });
  }

  const curve = points
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`,
    )
    .join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const zeroY = gainToY(0);
  const area =
    first && last
      ? `${curve} L ${last.x.toFixed(2)} ${zeroY.toFixed(2)} L ${first.x.toFixed(
          2,
        )} ${zeroY.toFixed(2)} Z`
      : curve;

  return { curve, area };
}

interface EqCurveProps {
  gains: number[];
  onChange: (gains: number[]) => void;
  disabled?: boolean;
}

export function EqCurve({ gains, onChange, disabled = false }: EqCurveProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragIndexRef = useRef<number | null>(null);
  const { curve, area } = buildCurvePaths(gains);

  const setBandGain = (index: number, gainDb: number): void => {
    const nextGain = Math.round(clamp(gainDb, EQ_MIN_GAIN_DB, EQ_MAX_GAIN_DB));
    onChange(
      gains.map((value, bandIndex) => (bandIndex === index ? nextGain : value)),
    );
  };

  const gainFromPointer = (event: ReactPointerEvent<SVGElement>): number | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;

    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const local = point.matrixTransform(matrix.inverse());
    return yToGain(local.y);
  };

  const beginDrag =
    (index: number) =>
    (event: ReactPointerEvent<SVGCircleElement>): void => {
      if (disabled) return;
      event.preventDefault();
      dragIndexRef.current = index;
      event.currentTarget.setPointerCapture(event.pointerId);
    };

  const handlePointerMove = (event: ReactPointerEvent<SVGCircleElement>): void => {
    if (disabled) return;
    const index = dragIndexRef.current;
    if (index === null) return;
    const gainDb = gainFromPointer(event);
    if (gainDb === null) return;
    setBandGain(index, gainDb);
  };

  const endDrag = (event: ReactPointerEvent<SVGCircleElement>): void => {
    dragIndexRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown =
    (index: number) =>
    (event: KeyboardEvent<SVGCircleElement>): void => {
      if (disabled) return;
      const current = gains[index] ?? 0;

      if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
        event.preventDefault();
        setBandGain(index, current + 1);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
        event.preventDefault();
        setBandGain(index, current - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setBandGain(index, EQ_MIN_GAIN_DB);
      } else if (event.key === 'End') {
        event.preventDefault();
        setBandGain(index, EQ_MAX_GAIN_DB);
      }
    };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      className="w-full select-none rounded-lg border border-white/10 bg-slate-950/70"
      role="group"
      aria-label="Frequency curve. Drag the points or use the arrow keys to change each band."
    >
      <defs>
        <linearGradient id="eq-curve-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgb(34 211 238)" stopOpacity="0.22" />
          <stop offset="100%" stopColor="rgb(34 211 238)" stopOpacity="0.02" />
        </linearGradient>
      </defs>

      {[EQ_MAX_GAIN_DB, 0, -12, EQ_MIN_GAIN_DB].map((gainDb) => {
        const y = gainToY(gainDb);
        return (
          <g key={gainDb}>
            <line
              x1={PADDING_LEFT}
              x2={VIEW_WIDTH - PADDING_RIGHT}
              y1={y}
              y2={y}
              stroke={gainDb === 0 ? 'rgb(71 85 105)' : 'rgb(30 41 59)'}
              strokeWidth={gainDb === 0 ? 1.25 : 1}
            />
            <text
              x={PADDING_LEFT - 5}
              y={y + 3}
              textAnchor="end"
              fontSize={8}
              fill="rgb(100 116 139)"
            >
              {gainDb > 0 ? `+${gainDb}` : gainDb}
            </text>
          </g>
        );
      })}

      {[100, 1000, 10000].map((frequency) => {
        const x = frequencyToX(frequency);
        return (
          <line
            key={frequency}
            x1={x}
            x2={x}
            y1={PADDING_TOP}
            y2={VIEW_HEIGHT - PADDING_BOTTOM}
            stroke="rgb(30 41 59)"
            strokeWidth={1}
          />
        );
      })}

      <path d={area} fill="url(#eq-curve-fill)" />
      <path
        d={curve}
        fill="none"
        stroke="rgb(34 211 238)"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />

      {EQ_BANDS.map((band, index) => {
        const gainDb = gains[index] ?? 0;
        const x = frequencyToX(band.frequency);
        const y = gainToY(gainDb);

        return (
          <g key={band.frequency}>
            <text
              x={x}
              y={VIEW_HEIGHT - 8}
              textAnchor="middle"
              fontSize={8}
              fill="rgb(148 163 184)"
            >
              {formatFrequency(band.frequency)}
            </text>
            {gainDb !== 0 && (
              <text
                x={x}
                y={y - 9}
                textAnchor="middle"
                fontSize={8}
                fill="rgb(165 243 252)"
              >
                {gainDb > 0 ? `+${gainDb}` : gainDb}
              </text>
            )}
            <circle
              cx={x}
              cy={y}
              r={10}
              fill="transparent"
              tabIndex={disabled ? -1 : 0}
              role="slider"
              aria-label={`${formatFrequency(band.frequency)} Hz band gain`}
              aria-valuemin={EQ_MIN_GAIN_DB}
              aria-valuemax={EQ_MAX_GAIN_DB}
              aria-valuenow={gainDb}
              aria-valuetext={`${gainDb} decibels`}
              onPointerDown={beginDrag(index)}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onDoubleClick={() => setBandGain(index, 0)}
              onKeyDown={handleKeyDown(index)}
              className={
                disabled ? '' : 'cursor-ns-resize touch-none focus:outline-none'
              }
            />
            <circle
              cx={x}
              cy={y}
              r={4.5}
              fill={gainDb === 0 ? 'rgb(15 23 42)' : 'rgb(34 211 238)'}
              stroke="rgb(34 211 238)"
              strokeWidth={1.5}
              className="pointer-events-none"
            />
          </g>
        );
      })}
    </svg>
  );
}
