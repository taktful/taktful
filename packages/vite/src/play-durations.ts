import type { GraphicsManifest } from 'ograf';

/** A play the conformance suite can time, and how long it is declared to take. */
export interface PlayDuration {
  /** The target step, or `undefined` for a graphic with `stepCount: 0`. */
  step: number | undefined;
  /** In ms, never -1. */
  duration: number;
}

/**
 * The plays whose duration a manifest declares, one per target step.
 *
 * The schema keys a `playAction` step entry by its target step, and an
 * entry without a step "applies to target steps not explicitly listed", so
 * a step's duration is the exact entry's, else the one without a step's,
 * else the action's. A play with `stepCount: 0` has no target step, so only
 * the action's duration applies. With `stepCount: -1` (unknown) the steps
 * are step 0 and the ones listed. A listed step at or past a known
 * `stepCount` is never played and is left out, as is a duration of -1
 * (unknown).
 */
export function playDurations(manifest: GraphicsManifest): PlayDuration[] {
  const entry = manifest.actionDurations?.find((d) => d.type === 'playAction');
  if (!entry) return [];
  const { stepCount = 1 } = manifest;
  const listed = (entry.type === 'playAction' ? entry.steps : undefined) ?? [];
  const known = (step: number | undefined, duration: number) =>
    duration < 0 ? [] : [{ step, duration }];
  if (stepCount === 0) return known(undefined, entry.duration);
  const targets =
    stepCount > 0
      ? [...Array(stepCount).keys()]
      : [
          ...new Set([
            0,
            ...listed.flatMap((s) => (s.step === undefined ? [] : [s.step])),
          ]),
        ].sort((a, b) => a - b);
  return targets.flatMap((step) =>
    known(
      step,
      (
        listed.find((s) => s.step === step) ??
        listed.find((s) => s.step === undefined) ??
        entry
      ).duration
    )
  );
}
