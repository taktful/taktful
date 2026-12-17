import { thrownMessage } from '@taktful/core/animator';
import { TempoError, type TempoErrorCode } from '@taktful/tempo';
import type { RenderCharacteristics } from 'ograf';
import { UnsupportedError } from '@taktful/core';
import type { TempoProbe } from './tempo.ts';

// What real time (tempo.ts) and the export walk (export.ts) share. Real time
// imports this module and never export.ts, which only a non-real-time load
// imports (docs/pages/tempo-graphics.html, "What loads when").

/**
 * Test only: `renderCharacteristics.v_tempoProbe` (a vendor key), called
 * with the player and with the program when the adapter makes them, so a
 * soak test can count what tempo keeps (docs/pages/soak.html), and in non-real
 * time with `{ candidates }` at every planning and `{ dropped }` at every drop,
 * for `ografLiveEqualsExport`. Nothing else reads it.
 */
export const probeOf = (
  characteristics: RenderCharacteristics
): ((made: TempoProbe) => void) | undefined => {
  const probe = (characteristics as { v_tempoProbe?: unknown } | undefined)
    ?.v_tempoProbe;
  return typeof probe === 'function'
    ? (probe as (made: TempoProbe) => void)
    : undefined;
};

/**
 * A bad checkpoints flag (checkpointsOff), told apart by noteAfter and
 * the walk's ownsError in export.ts.
 */
export class FlagError extends Error {}

/**
 * Whether the hooks turn checkpoints off: `checkpoints` is `false`. Left
 * out (or `undefined`, as `checkpoints: opts.checkpoints` gives) is the
 * default, on. Anything else (`true`, `0`, `null`, `'false'`) is the
 * graphic's mistake and throws, so it does not keep checkpoints on
 * unnoticed: the type is `false` only, and `true` would read as a promise
 * that checkpoints hold, which the flag cannot make.
 */
export const checkpointsOff = (hooks: object, id: string): boolean => {
  const flag = (hooks as { checkpoints?: unknown }).checkpoints;
  if (flag === false) return true;
  if (flag === undefined) return false;
  const shown =
    typeof flag === 'string'
      ? JSON.stringify(flag)
      : typeof flag === 'function'
        ? 'a function'
        : typeof flag === 'object' && flag !== null
          ? 'an object'
          : String(flag);
  throw new FlagError(
    `tempo: "${id}": checkpoints must be false or left out, not ${shown}`
  );
};

/** Neither a prototype trap nor a code getter may replace the error. */
export function isTempoError(
  error: unknown,
  code: TempoErrorCode
): error is TempoError {
  try {
    return error instanceof TempoError && error.code === code;
  } catch {
    return false;
  }
}

/**
 * A bind error (a missing target, a value the page refuses) as a refusal:
 * tempo places nothing on one, so the action changes nothing, and the
 * planner leaves the segment out, as in real time. Not a takeout's: that
 * one fails, and the graphic goes off air.
 */
export const refusal = (error: unknown): unknown =>
  isTempoError(error, 'bind')
    ? Object.assign(new UnsupportedError(thrownMessage(error)), {
        cause: error,
      })
    : error;
