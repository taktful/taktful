import { createPlayer, type Player } from '../../src/player.ts';
import { createProgram, type JournalEntry } from '../../src/program.ts';
import { ExportSession, type ExportEvent } from '../../src/seek.ts';
import { FakeClock } from './fake-clock.ts';

/** What a target shows: inline style, attributes, text, or own properties. */
export function snapshot(targets: readonly object[]): string {
  return JSON.stringify(
    targets.map((t) => {
      if (typeof Element !== 'undefined' && t instanceof Element) {
        const el = t as HTMLElement;
        const style = Array.from(el.style)
          .sort()
          .map(
            (p) =>
              `${p}:${el.style.getPropertyValue(p)}${el.style.getPropertyPriority(p) ? '!' : ''}`
          );
        const attrs = Array.from(el.attributes)
          .filter((a) => a.name !== 'style')
          .map((a) => `${a.name}=${a.value}`)
          .sort();
        return {
          connected: el.isConnected,
          style,
          hasStyle: el.hasAttribute('style'),
          attrs,
          text: el.children.length === 0 ? el.textContent : undefined,
        };
      }
      return Object.fromEntries(Object.entries(t).sort());
    })
  );
}

export interface LiveRun {
  clock: FakeClock;
  player: Player;
  /** Painted frames: the frame time and what the targets showed. */
  frames: { time: number; state: string }[];
}

/**
 * A live player on a fake clock that records every painted frame. The
 * `targets` function gives the targets to snapshot (they may be re-created
 * by renders).
 */
export function live(
  targets: () => readonly object[],
  draw?: (t: number) => void
): LiveRun {
  const clock = new FakeClock();
  const player = createPlayer({ clock, ...(draw && { draw }) });
  player.core.journal = [];
  const frames: { time: number; state: string }[] = [];
  const states: string[] = [];
  // Registered after the player's own callback: sees the painted frame.
  clock.frame(() => states.push(snapshot(targets())));
  player.on('frame', (e) =>
    frames.push({ time: e.time, state: states[frames.length]! })
  );
  return { clock, player, frames };
}

/** The export events of a live run's journal (§5.6). */
export function eventsOf(journal: readonly JournalEntry[]): ExportEvent[] {
  const events: ExportEvent[] = [];
  const index = new Map<unknown, number>();
  for (const e of journal) {
    switch (e.kind) {
      case 'place':
        index.set(e.ref, events.length);
        events.push({ kind: 'segment', time: e.at, hook: () => e.anim });
        break;
      case 'update':
        if (e.render)
          events.push({ kind: 'data', time: e.at, render: e.render });
        break;
      case 'reset':
        events.push({ kind: 'reset', time: e.at });
        break;
      default:
        events.push({ kind: e.kind, time: e.at, segment: index.get(e.ref)! });
    }
  }
  return events;
}

/**
 * Replays a live run as an export and checks that every painted frame is
 * what `seek(time)` draws, in the given order of frames.
 */
export function exportFrames(
  run: LiveRun,
  load: () => void,
  targets: () => readonly object[],
  order: 'forward' | 'shuffled' | 'backward' = 'forward',
  draw?: (t: number) => void
): { expected: string[]; actual: string[]; rebuilds: number } {
  const program = createProgram(draw ? { draw } : {});
  const session = new ExportSession(program, {
    load,
    events: eventsOf(run.player.core.journal!),
  });
  const idx = run.frames.map((_, i) => i);
  if (order === 'backward') idx.reverse();
  if (order === 'shuffled') {
    let a = 12345;
    for (let i = idx.length - 1; i > 0; i--) {
      a = (a * 1103515245 + 12345) % 2147483648;
      const j = a % (i + 1);
      [idx[i], idx[j]] = [idx[j]!, idx[i]!];
    }
  }
  const expected: string[] = [];
  const actual: string[] = [];
  for (const i of idx) {
    const f = run.frames[i]!;
    session.seek(f.time);
    expected.push(`${f.time}: ${f.state}`);
    actual.push(`${f.time}: ${snapshot(targets())}`);
  }
  return { expected, actual, rebuilds: session.rebuilds };
}
