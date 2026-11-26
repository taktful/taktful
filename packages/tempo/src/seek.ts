import type { Animation } from './anim.ts';
import { shownValue } from './errors.ts';
import type { Placed, Program, UpdateResult } from './program.ts';

/**
 * The export seek procedure of §5.6, as a small helper an adapter can use.
 *
 * The schedule is an ordered list of events, each with a time; events at the
 * same time keep their order. A cursor marks the next event to build. A seek
 * to T starts over if a render after T has been performed, then builds
 * forward up to T, then writes T. Without checkpoints a build always starts
 * at the load; with them (`checkpoints: true`) it starts at the latest
 * candidate at or before T (§5.6, "Checkpoints").
 */
export type ExportEvent =
  /**
   * A data change: the host renders it. With `data`, a render of the data
   * shown already is skipped, as a host skips it.
   */
  | {
      readonly kind: 'data';
      readonly time: number;
      readonly render: () => void;
      readonly data?: string;
    }
  /**
   * A segment: an optional render (skipped as a data change's, with
   * `data`), then the hook, whose animation is placed at the event's time.
   * A hook that returns `null` refuses the segment: left out in a build
   * from the load, a drop after a start-over.
   */
  | {
      readonly kind: 'segment';
      readonly time: number;
      readonly render?: () => void;
      readonly data?: string;
      readonly hook: (time: number) => Animation | null | undefined;
    }
  /** A control on the placement of an earlier segment, by its event index. */
  | {
      readonly kind: 'finish' | 'cancel' | 'release';
      readonly time: number;
      readonly segment: number;
    }
  /**
   * A reset. `hook` is the host's own reset hook (taktful's `reset()`),
   * run after it: it writes the page outside a render, so its call counts
   * as a render performed, and no render in its period is a candidate.
   */
  | {
      readonly kind: 'reset';
      readonly time: number;
      readonly hook?: () => void;
    };

export interface ExportSessionOptions {
  /** The load render; run once now, and again on every build from the load. */
  load: () => void;
  events: readonly ExportEvent[];
  /** Called with what each update's check found. */
  onCheck?: (result: UpdateResult) => void;
  /**
   * `true`: builds start over from the latest candidate at or before T, with
   * the fallback of §5.6 (a drop). `'check'`: builds start at the load and
   * check the candidate conditions at every candidate they pass (§6.17).
   * `false` or absent (the default): every build starts at the load, as
   * before checkpoints. Anything else, `null` included, is refused (an
   * `Error`).
   */
  checkpoints?: boolean | 'check';
  /**
   * Test only: these event positions as the candidates instead of the ones
   * found from the events (a negative control: a reset taken as one).
   */
  candidates?: readonly number[];
}

/** Where the load's build starts: before the first event. */
const LOAD = -1;

export class ExportSession {
  readonly #program: Program;
  readonly #load: () => void;
  #events: readonly ExportEvent[];
  readonly #onCheck: ((result: UpdateResult) => void) | undefined;
  readonly #mode: boolean | 'check';
  readonly #placed = new Map<number, Placed>();
  /** Event positions of the candidates, ascending (none without checkpoints). */
  candidates: readonly number[];
  /** The next event to build; undefined after a seek that threw. */
  #cursor: number | undefined = 0;
  /** Where the build started: an event position, or -1 for the load. */
  #start = LOAD;
  /** The latest time a render (or a reset hook) was performed at. */
  #renderedAt = -Infinity;
  /** The data shown, for renders that name theirs; undefined: forgotten. */
  #shown: string | undefined;
  /** Something was placed since the last reset (for the check). */
  #placedSinceReset = false;
  /** A drop turned the candidates off. */
  #off = false;
  /** How many times a seek built again from the load. */
  rebuilds = 0;
  /** Builds a seek started, from the load or a candidate. */
  builds = 0;
  /** Builds in the last seek. */
  lastSeekBuilds = 0;
  /** Where each build a seek started began: an event position, or -1. */
  readonly starts: number[] = [];
  /** Drops: a throw or a refusal in a build that started over from a candidate. */
  readonly drops: { at: number; error: unknown }[] = [];

  constructor(program: Program, options: ExportSessionOptions) {
    this.#program = program;
    this.#load = options.load;
    this.#events = options.events;
    this.#onCheck = options.onCheck;
    const mode: unknown = options.checkpoints;
    // Only undefined is unset: null is refused, not the default.
    if (mode !== undefined && typeof mode !== 'boolean' && mode !== 'check') {
      throw new Error(
        `ExportSession: checkpoints must be true, false or 'check', got ${shownValue(mode)}`
      );
    }
    this.#mode = mode ?? false;
    checkOrder(this.#events);
    this.candidates = this.#mode
      ? (options.candidates ?? candidatesOf(this.#events))
      : [];
    this.#load();
  }

  /**
   * A replaced schedule: new events, planned again. Their candidates are on
   * again, and the cursor is undefined, as after planning, so the next seek
   * starts over from the latest candidate at or before its time.
   */
  replace(events: readonly ExportEvent[]): void {
    checkOrder(events);
    this.#events = events;
    this.candidates = this.#mode ? candidatesOf(events) : [];
    this.#off = false;
    this.#cursor = undefined;
  }

  get cursor(): number | undefined {
    return this.#cursor;
  }

  /** Where the build in use started: an event position, or -1 for the load. */
  get start(): number {
    return this.#start;
  }

  /** Draws T, building or starting over as §5.6 says. */
  seek(T: number): void {
    this.lastSeekBuilds = 0;
    try {
      for (;;) {
        // 1. Start over: from the latest candidate at or before T.
        let k = LOAD;
        if (this.#mode === true && !this.#off) {
          for (const c of this.candidates) {
            if (this.#events[c]!.time <= T) k = c;
            else break;
          }
        }
        if (
          this.#cursor === undefined ||
          this.#renderedAt > T ||
          k !== this.#start
        ) {
          this.#startOver(k);
        }
        // 2. Build forward.
        try {
          this.#buildTo(T);
          break;
        } catch (error) {
          if (this.#start === LOAD) throw error;
          // A drop: the same seek builds from the load, and the candidates
          // stay off.
          this.drops.push({ at: T, error });
          this.#off = true;
          this.#cursor = undefined;
        }
      }
    } catch (error) {
      this.#cursor = undefined;
      throw error;
    }
    // 3. Draw.
    this.#program.write(T);
  }

  #startOver(k: number): void {
    const p = this.#program;
    p.restore();
    p.truncate();
    this.#placed.clear();
    this.#shown = undefined;
    this.#renderedAt = -Infinity;
    this.#placedSinceReset = false;
    this.#start = k;
    this.builds++;
    this.lastSeekBuilds++;
    this.starts.push(k);
    if (k === LOAD) {
      this.#cursor = 0;
      this.rebuilds++;
      this.#load();
    } else {
      this.#cursor = k;
    }
  }

  /** The event's render, unless its data is shown; true when it ran. */
  #render(e: ExportEvent): boolean {
    if (e.kind !== 'data' && e.kind !== 'segment') return false;
    const render = e.render;
    if (!render) return false;
    if (e.data !== undefined && e.data === this.#shown) return false;
    this.#shown = undefined;
    // Performed once it starts: a render that throws counts.
    this.#renderedAt = Math.max(this.#renderedAt, e.time);
    const result = this.#program.update(e.time, render);
    this.#onCheck?.(result);
    this.#shown = e.data;
    return true;
  }

  #buildTo(T: number): void {
    const p = this.#program;
    while (
      this.#cursor! < this.#events.length &&
      this.#events[this.#cursor!]!.time <= T
    ) {
      const i = this.#cursor!;
      const e = this.#events[i]!;
      const checking = this.#mode === 'check' && this.candidates.includes(i);
      if (checking && this.#placedSinceReset) {
        throw new Error(
          `ExportSession: the candidate at ${i} comes after a placement in its period`
        );
      }
      switch (e.kind) {
        case 'data': {
          const ran = this.#render(e);
          if (checking && !ran) {
            throw new Error(
              `ExportSession: the candidate at ${i} did not render`
            );
          }
          break;
        }
        case 'segment': {
          const ran = this.#render(e);
          if (checking && !ran) {
            throw new Error(
              `ExportSession: the candidate at ${i} did not render`
            );
          }
          // No render: the time written all the same, before the hook.
          if (!ran) this.#onCheck?.(p.update(e.time));
          const anim = e.hook(e.time);
          if (anim === null && this.#start !== LOAD) {
            throw new Error(
              `ExportSession: the segment at ${i} was refused after a start-over`
            );
          }
          if (anim) {
            this.#placed.set(i, p.place(anim, { at: e.time }));
            this.#placedSinceReset = true;
          }
          break;
        }
        case 'reset':
          p.reset({ at: e.time });
          this.#placedSinceReset = false;
          if (e.hook) {
            // It writes the page outside a render: a render performed.
            this.#renderedAt = Math.max(this.#renderedAt, e.time);
            e.hook();
          }
          break;
        default: {
          // A control on a placement from before the build's start is left
          // out: it changes no frame (§5.6).
          const placed = this.#placed.get(e.segment);
          if (placed) p[e.kind](placed, { at: e.time });
        }
      }
      this.#cursor = i + 1;
    }
  }
}

function checkOrder(events: readonly ExportEvent[]): void {
  for (let i = 1; i < events.length; i++) {
    if (events[i]!.time < events[i - 1]!.time) {
      throw new Error('ExportSession: events must be in time order');
    }
  }
}

/**
 * The candidates of §5.6, from the events alone: a render event whose
 * render runs (its data is not the data shown) with nothing placed since
 * the last reset. A segment counts as a placement whatever its hook
 * returns; after a reset with a host hook no render in its period is one.
 */
function candidatesOf(events: readonly ExportEvent[]): number[] {
  const out: number[] = [];
  let placed = false;
  let hooked = false;
  let shown: string | undefined;
  events.forEach((e, i) => {
    switch (e.kind) {
      case 'reset':
        placed = false;
        hooked = e.hook !== undefined;
        return;
      case 'data':
      case 'segment': {
        const renders =
          e.render !== undefined && (e.data === undefined || e.data !== shown);
        if (renders && !placed && !hooked) out.push(i);
        if (renders) shown = e.data;
        if (e.kind === 'segment') placed = true;
        return;
      }
      default:
    }
  });
  return out;
}
