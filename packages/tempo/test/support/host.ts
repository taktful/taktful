import { expect } from 'vitest';
import type { Animation } from '../../src/anim.ts';
import { createPlayer, type Playback } from '../../src/player.ts';
import { createProgram, type Program } from '../../src/program.ts';
import { ExportSession, type ExportEvent } from '../../src/seek.ts';
import { FakeClock } from './fake-clock.ts';

/**
 * A small adapter-like harness for §6.17: a schedule of host events played
 * live on a fake clock, and the same schedule exported with the seek
 * procedure of §5.6. Frames are compared as normalised DOM.
 *
 * A render with `data` is skipped when that data is shown already, live and
 * in export, as a host skips it. A reset's `hook` is the host's own reset
 * hook, run after the reset.
 */
export type HostStep =
  | { time: number; kind: 'data'; render: () => void; data?: string }
  | {
      time: number;
      kind: 'segment';
      render?: () => void;
      data?: string;
      hook: (t: number) => Animation | null | undefined;
    }
  | { time: number; kind: 'reset'; hook?: () => void }
  | { time: number; kind: 'finish' | 'cancel' | 'release'; segment: number };

/** The page under `root`, with style declarations sorted. */
export function dom(root: Element): string {
  const walk = (el: Element): string => {
    const h = el as HTMLElement;
    const style = h.style
      ? Array.from(h.style)
          .sort()
          .map((p) => `${p}:${h.style.getPropertyValue(p)}`)
          .join(';')
      : '';
    const attrs = Array.from(el.attributes)
      .filter((a) => a.name !== 'style')
      .map((a) => `${a.name}=${a.value}`)
      .sort()
      .join(' ');
    const kids = Array.from(el.children).map(walk).join('');
    const text = el.children.length === 0 ? (el.textContent ?? '') : '';
    return `<${el.tagName.toLowerCase()} ${attrs} [${style}]${el.hasAttribute('style') ? '' : '(no style)'}>${text}${kids}</>`;
  };
  return walk(root);
}

export interface HostRun {
  live: Map<number, string>;
  exported: string[][];
  expected: string[][];
  /** Builds from the load a seek started, over every list. */
  rebuilds: number;
  /** Drops over every list. */
  drops: { at: number; error: unknown }[];
  /** One session per list of seeks, as each ended. */
  sessions: ExportSession[];
}

export interface HostRunOptions {
  /** ExportSession's `checkpoints`. Default: every build from the load. */
  checkpoints?: boolean | 'check';
  /** Called after each seek with its session and program. */
  afterSeek?: (session: ExportSession, program: Program, T: number) => void;
}

/** Plays `steps` live, drawing a frame at each of `frameTimes`. */
function playLive(
  root: () => Element,
  load: () => void,
  steps: HostStep[],
  frameTimes: Set<number>
): Map<number, string> {
  load();
  const clock = new FakeClock();
  const player = createPlayer({ clock });
  const placed = new Map<number, Playback>();
  let shown: string | undefined;
  const times = [...new Set([...steps.map((s) => s.time), ...frameTimes])].sort(
    (a, b) => a - b
  );
  const liveFrames = new Map<number, string>();
  for (const t of times) {
    clock.advance(t);
    steps.forEach((s, i) => {
      if (s.time !== t) return;
      switch (s.kind) {
        case 'data':
        case 'segment': {
          let render = s.render;
          if (render && s.data !== undefined && s.data === shown) {
            render = undefined;
          } else if (render) shown = s.data;
          if (s.kind === 'data') {
            if (render) player.update(render);
            break;
          }
          const { time } = player.update(render);
          const anim = s.hook(time);
          if (anim) placed.set(i, player.play(anim, { at: time }));
          break;
        }
        case 'reset':
          player.reset();
          s.hook?.();
          break;
        default:
          placed.get(s.segment)?.[s.kind]();
      }
    });
    if (frameTimes.has(t)) {
      clock.tick();
      liveFrames.set(t, dom(root()));
    }
  }
  player.dispose();
  return liveFrames;
}

/**
 * Plays `steps` live, drawing a frame at every seek time, then exports
 * with each list of seeks and returns both.
 */
export function hostRun(
  root: () => Element,
  load: () => void,
  steps: HostStep[],
  seekLists: number[][],
  { checkpoints, afterSeek }: HostRunOptions = {}
): HostRun {
  const liveFrames = playLive(root, load, steps, new Set(seekLists.flat()));
  const events: ExportEvent[] = steps.map((s) =>
    s.kind === 'segment'
      ? {
          kind: 'segment',
          time: s.time,
          ...(s.render && { render: s.render }),
          ...(s.data !== undefined && { data: s.data }),
          hook: s.hook,
        }
      : (s as ExportEvent)
  );
  const exported: string[][] = [];
  const expected: string[][] = [];
  const sessions: ExportSession[] = [];
  const drops: HostRun['drops'] = [];
  let rebuilds = 0;
  for (const seeks of seekLists) {
    const program = createProgram();
    const session = new ExportSession(program, { load, events, checkpoints });
    const got: string[] = [];
    for (const T of seeks) {
      session.seek(T);
      got.push(`${T}: ${dom(root())}`);
      afterSeek?.(session, program, T);
    }
    rebuilds += session.rebuilds;
    drops.push(...session.drops);
    sessions.push(session);
    exported.push(got);
    expected.push(seeks.map((T) => `${T}: ${liveFrames.get(T)}`));
    program.restore();
  }
  return { live: liveFrames, exported, expected, rebuilds, drops, sessions };
}

export function expectSame(run: HostRun): void {
  expect(run.exported).toEqual(run.expected);
}

/**
 * §6.17 with checkpoints: the steps exported with checkpoints, with a host
 * that builds from the load, and with one that also checks the candidate
 * conditions at each one it passes. Each draws what live draws, and none
 * drops unless `drops` (with checkpoints) says how many.
 */
export function checkpointRun(
  root: () => Element,
  load: () => void,
  steps: HostStep[],
  seekLists: number[][],
  { drops = 0 }: { drops?: number } = {}
): { on: HostRun; fromLoad: HostRun; check: HostRun } {
  const on = hostRun(root, load, steps, seekLists, { checkpoints: true });
  const fromLoad = hostRun(root, load, steps, seekLists);
  const check = hostRun(root, load, steps, seekLists, {
    checkpoints: 'check',
  });
  expect(on.exported, 'with checkpoints').toEqual(on.expected);
  expect(fromLoad.exported, 'from the load').toEqual(fromLoad.expected);
  expect(check.exported, 'checking').toEqual(check.expected);
  expect(on.drops.length, 'drops with checkpoints').toBe(drops);
  expect(fromLoad.drops).toEqual([]);
  expect(check.drops).toEqual([]);
  return { on, fromLoad, check };
}
