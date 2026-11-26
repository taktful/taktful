import { FONT_FAMILY } from '../shared/font.ts';

/**
 * Drawing the clock, as a pure function of what it shows and the show's
 * tokens, so real time and non-real time draw the same frame for the same
 * state.
 */

export interface ClockFrame {
  /** 0 off screen, 1 fully in. */
  presence: number;
  /** Milliseconds left. */
  remaining: number;
  /** The whole duration, for the ring. */
  duration: number;
  label: string;
  color: string;
  warning: number;
}

export const SIZE = 360;
/** Drawn at twice the size, so it stays sharp when the stage is scaled up. */
export const DENSITY = 2;

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** A colour token with an alpha, as the canvas parses it. */
const alpha = (color: string, percent: number) =>
  `rgb(from ${color} r g b / ${percent}%)`;

/**
 * The colours, from the tokens (tokens.css) as the canvas's style computes
 * them, read at each draw so a frame drawn live and one drawn for export
 * read the same.
 */
function colorsOf(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    ink: token('--ink'),
    paper: token('--paper'),
    warning: token('--warning'),
  };
}

export function formatRemaining(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function drawClock(
  context: CanvasRenderingContext2D,
  frame: ClockFrame | undefined
): void {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, SIZE * DENSITY, SIZE * DENSITY);
  if (!frame || frame.presence <= 0) return;
  // To the microsecond: a count continued over updates is a sum of floats
  // (6000.000000000001 for 6000), which would show the second above, and
  // the warning a frame late, where a count drawn for export shows 6000.
  const remaining = Math.round(Math.max(0, frame.remaining) * 1e3) / 1e3;

  const { ink, paper, warning } = colorsOf(context.canvas);
  const p = easeOut(frame.presence);
  const center = SIZE / 2;
  context.setTransform(DENSITY, 0, 0, DENSITY, 0, 0);
  context.globalAlpha = p;
  context.translate(center, center);
  context.scale(0.8 + 0.2 * p, 0.8 + 0.2 * p);
  context.translate(-center, -center);

  // The disc.
  context.fillStyle = alpha(ink, 92);
  context.beginPath();
  context.arc(center, center, 160, 0, Math.PI * 2);
  context.fill();

  // The track and what is left of it.
  const share = Math.max(0, Math.min(1, remaining / frame.duration));
  const warn = remaining <= frame.warning;
  context.lineWidth = 18;
  context.lineCap = 'round';
  context.strokeStyle = alpha(paper, 15);
  context.beginPath();
  context.arc(center, center, 136, 0, Math.PI * 2);
  context.stroke();
  if (share > 0) {
    context.strokeStyle = warn ? warning : frame.color;
    context.beginPath();
    const start = -Math.PI / 2;
    context.arc(center, center, 136, start, start + share * Math.PI * 2);
    context.stroke();
  }

  // The time and the label.
  context.fillStyle = paper;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `700 84px "${FONT_FAMILY}", system-ui, sans-serif`;
  context.fillText(formatRemaining(remaining), center, center - 6);
  context.font = `600 26px "${FONT_FAMILY}", system-ui, sans-serif`;
  context.fillStyle = alpha(paper, 75);
  context.fillText(frame.label.toUpperCase(), center, center + 72);
  context.globalAlpha = 1;
}
