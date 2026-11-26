// Counters for the on-air checkpoint tests (packages/tempo-adapter/ONAIR.md),
// taken from the outside: the probe the spec names (`entered`, `testMode`,
// `checkTaint`, §7) and the export program it hands over, whose calls are
// counted. The library keeps no counters of its own.
//
// `createTempoGraphic` here is the library's, with a counting probe added at
// each `load()` (chained before any probe the test passes) and `goToTime`
// wrapped. A seek's program calls are held until the probe reports that a
// stretch's walk starts (`walking`): those before it are the build that
// stretch plans on from (`planStep`); those from there to the stretch
// planned (`planned`) are the walk's; those after it, to the end of the
// seek, the seek's build (`step`). So every step a seek's builds perform is
// `step + planStep`. Calls outside a seek (planning when a schedule is set)
// are the walk's. A test that needs no probe at all (as outside tests)
// passes `v_tempoProbe: null`.
import type { GraphicDescriptor } from '@taktful/schema';
import type { Program } from '@taktful/tempo';
import type { GraphicController } from '@taktful/core';
import {
  createTempoGraphic as create,
  type TempoOptions,
  type TempoProbe,
} from '../../src/tempo.ts';
import type { Animation } from '@taktful/tempo';

/** What the counters hold; every key starts absent (0). */
export type Counts = Partial<{
  /** Builds entered from the load, by a start-over, by a rewind. */
  load: number;
  startOver: number;
  rewind: number;
  /** Rewinds that missed, by cause, and those that were free (§5.6). */
  miss: number;
  missAt: number;
  missRefused: number;
  missFree: number;
  /**
   * Steps the seek's build performed (after any stretch of planning, or the
   * whole seek when it planned nothing): its program's updates, places,
   * finishes and resets, a render and the place after it at one time
   * counted once, the load's own left out (also kept per event, as
   * `event:<time>:<kind>`).
   */
  step: number;
  /**
   * Steps, counted as `step` is, of the build a stretch of planning plans on
   * from (brought to the last planned step's time before the walk goes on),
   * not kept per event.
   */
  planStep: number;
  /** The planning walk emptied its program (a truncate or a dropBefore). */
  walkEmptied: number;
  /** The walk's updates: renders it performed. */
  walkUpdate: number;
  /** The highest checkTaint the probe reported (§7: always 0). */
  checkTaint: number;
  /** The test mode's budget, as last reported. */
  charged: number;
  replayed: number;
  skipped: number;
}>;

let counts: Required<Counts> & Record<string, number> = fresh();
function fresh() {
  return {
    load: 0,
    startOver: 0,
    rewind: 0,
    miss: 0,
    missAt: 0,
    missRefused: 0,
    missFree: 0,
    step: 0,
    planStep: 0,
    walkEmptied: 0,
    walkUpdate: 0,
    checkTaint: 0,
    charged: 0,
    replayed: 0,
    skipped: 0,
  } as Required<Counts> & Record<string, number>;
}

/** The counters, summed over every graphic since the last reset. */
export const getCounts = (): Required<Counts> & Record<string, number> =>
  counts;
/** Starts the counters again. */
export const resetCounts = (): void => {
  counts = fresh();
};

const add = (key: keyof Counts, n = 1) => {
  counts[key] = (counts[key] ?? 0) + n;
};

/** What one graphic's probe and seeks share. */
interface SeekState {
  /** Inside a seek. */
  seeking: boolean;
  /** The seek's calls not yet attributed: kind and time. */
  pending: {
    kind: 'update' | 'place' | 'finish' | 'reset' | 'empty';
    at: number;
  }[];
  /** Counts nothing more: the harness is disposing the graphic. */
  quiet?: boolean;
}

/** The calls in `list` are the planning walk's. */
const walkDid = (list: SeekState['pending']) => {
  for (const c of list) {
    if (c.kind === 'update') {
      add('walkUpdate');
      // Per time too, as `walk:<time>:update`.
      const key = `walk:${c.at}:update`;
      counts[key] = (counts[key] ?? 0) + 1;
    } else if (c.kind === 'empty') add('walkEmptied');
  }
};
/**
 * The calls in `list` are a build's: steps, also counted per event; the
 * build a stretch plans on from, as `planStep` only.
 */
const buildDid = (list: SeekState['pending'], beforePlanning = false) => {
  let last: SeekState['pending'][number] | undefined;
  for (const c of list) {
    const prev = last;
    last = c;
    // The load's own render and reset are not steps.
    if (c.kind === 'empty' || !(c.at >= 0)) continue;
    // A segment renders, then places what its hook returned: one step.
    if (c.kind === 'place' && prev?.kind === 'update' && prev.at === c.at)
      continue;
    if (beforePlanning) {
      add('planStep');
      continue;
    }
    add('step');
    const key = `event:${c.at}:${c.kind}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
};

/** Wraps `program`'s calls so they count. */
function countCalls(program: Program, state: SeekState): void {
  const wrap = <
    K extends
      'update' | 'place' | 'finish' | 'reset' | 'truncate' | 'dropBefore',
  >(
    name: K,
    call: (args: unknown[]) => SeekState['pending'][number] | undefined
  ) => {
    const real = (program[name] as (...a: unknown[]) => unknown).bind(program);
    (program as unknown as Record<K, unknown>)[name] = (...args: unknown[]) => {
      const c = call(args);
      if (c && !state.quiet) {
        if (state.seeking) state.pending.push(c);
        else walkDid([c]);
      }
      return real(...args);
    };
  };
  const at = (x: unknown) => (x as { at?: number } | undefined)?.at ?? NaN;
  wrap('update', (a) => ({ kind: 'update', at: a[0] as number }));
  wrap('place', (a) => ({ kind: 'place', at: at(a[1]) }));
  wrap('finish', (a) => ({ kind: 'finish', at: at(a[1]) }));
  wrap('reset', (a) => ({ kind: 'reset', at: at(a[0]) }));
  wrap('truncate', (a) =>
    a[0] === undefined ? { kind: 'empty', at: NaN } : undefined
  );
  wrap('dropBefore', () => ({ kind: 'empty', at: NaN }));
}

/**
 * Checking renders, counted from the outside (§7): a render body that runs
 * once the export program is made, with no `program.update` around it, is
 * a checking render (#prepareFor), since every render a walk or a build
 * performs runs inside one. It ran while marks were held when the program
 * took a mark since it last emptied (a truncate of everything, or a
 * dropBefore), leaving out the read right after each reset of where the
 * period starts. A mark the adapter drops right after its step (at a dead
 * candidate, or a step that threw) still counts, which only makes the
 * count stricter. Pass `probe` in the graphic's `v_tempoProbe` and call
 * `render()` first in its render body.
 */
export function checkingRenders(): {
  probe: (p: TempoProbe) => void;
  render: () => void;
  counts: { renders: number; whileMarked: number };
} {
  const counts = { renders: 0, whileMarked: 0 };
  let made = false;
  let inUpdate = 0;
  let marked = false;
  return {
    counts,
    probe(p) {
      const program = p.program;
      if (!program) return;
      made = true;
      const update = program.update.bind(program);
      program.update = (...a: Parameters<Program['update']>) => {
        inUpdate++;
        try {
          return update(...a);
        } finally {
          inUpdate--;
        }
      };
      // The mark right after a reset is clear()'s read of where the period
      // starts, not a mark it holds.
      let afterReset = false;
      const reset = program.reset.bind(program);
      program.reset = (...a: Parameters<Program['reset']>) => {
        afterReset = true;
        return reset(...a);
      };
      const mark = program.mark.bind(program);
      program.mark = () => {
        if (!afterReset) marked = true;
        afterReset = false;
        return mark();
      };
      const truncate = program.truncate.bind(program);
      program.truncate = (...a: Parameters<Program['truncate']>) => {
        if (a[0] === undefined) marked = false;
        return truncate(...a);
      };
      const dropBefore = program.dropBefore.bind(program);
      program.dropBefore = (...a: Parameters<Program['dropBefore']>) => {
        marked = false;
        return dropBefore(...a);
      };
    },
    render() {
      if (!made || inUpdate > 0) return;
      counts.renders++;
      if (marked) counts.whileMarked++;
    },
  };
}

/** A probe that counts, then hands each report to `next`. */
export function countingProbe(
  next?: (p: TempoProbe) => void,
  state: SeekState = { seeking: false, pending: [] }
): (p: TempoProbe) => void {
  return (p) => {
    if (state.quiet) return next?.(p);
    if (p.program) countCalls(p.program, state);
    if (p.walking) {
      buildDid(state.pending, true);
      state.pending = [];
    }
    if (p.planned) {
      walkDid(state.pending);
      state.pending = [];
    }
    const e = p.entered;
    if (e) {
      if (e.how === 'missed') {
        add('miss');
        add(e.cause === 'refused' ? 'missRefused' : 'missAt');
        if (e.free) add('missFree');
      } else add(e.how === 'start-over' ? 'startOver' : e.how);
    }
    if (p.testMode) {
      counts.charged = p.testMode.charged;
      counts.replayed = p.testMode.replayed;
      counts.skipped = p.testMode.skipped;
    }
    if (p.checkTaint !== undefined)
      counts.checkTaint = Math.max(counts.checkTaint, p.checkTaint);
    next?.(p);
  };
}

/**
 * Called with each graphic made, when set (the harness disposes them), and
 * `quiet`, which stops the graphic counting, so its dispose leaves the
 * counters as the test left them.
 */
let made:
  | ((graphic: GraphicController<any, any>, quiet: () => void) => void)
  | undefined;
/** Hands each graphic createTempoGraphic makes from now on to `fn`. */
export const onGraphicMade = (
  fn: (graphic: GraphicController<any, any>, quiet: () => void) => void
): void => {
  made = fn;
};

/**
 * The library's createTempoGraphic, counting: a probe added at each load,
 * and the seeks wrapped so the walk's calls are not counted as a build's.
 */
export function createTempoGraphic<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(
  host: HTMLElement,
  descriptor: D,
  options: TempoOptions<D, P, H>
): GraphicController<D, Animation> {
  const c = create(host, descriptor, options);
  const state: SeekState = { seeking: false, pending: [] };
  const load = c.load.bind(c);
  c.load = (params) => {
    const chars = (params.renderCharacteristics ?? {}) as Record<
      string,
      unknown
    >;
    // `v_tempoProbe: null`: no probe at all, as outside tests.
    if (chars.v_tempoProbe === null) return load(params);
    const user = chars.v_tempoProbe as ((p: TempoProbe) => void) | undefined;
    return load({
      ...params,
      renderCharacteristics: {
        ...chars,
        v_tempoProbe: countingProbe(user, state),
      },
    });
  };
  const goToTime = c.goToTime.bind(c);
  c.goToTime = ((...args: Parameters<typeof goToTime>) => {
    state.seeking = true;
    state.pending = [];
    return goToTime(...args).finally(() => {
      if (!state.quiet) buildDid(state.pending);
      state.pending = [];
      state.seeking = false;
    });
  }) as typeof goToTime;
  made?.(c, () => {
    state.quiet = true;
  });
  return c;
}

/** Every step a seek's builds performed: `step + planStep`. */
export const buildSteps = (c: Counts): number =>
  (c.step ?? 0) + (c.planStep ?? 0);
