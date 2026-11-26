/** A call's duration, and the longest gap between frames while it ran. */
export interface Timing {
  ms: number;
  frameGap: number;
}

/**
 * A frame gap past this during a measurement: the page stalled (a busy
 * machine, a garbage collection), so a miss says nothing about the
 * graphic. 50 ms is three frames.
 */
export const STALL_MS = 50;

/**
 * Measure until one attempt is within the limits, one misses while frames
 * kept coming (the graphic's own miss: fails at once), or `attempts`
 * have missed during stalls. A pass is always a measurement within the
 * limits; a stall never widens them. Each attempt should start afresh.
 */
export async function measure(
  take: () => Promise<Timing>,
  within: (ms: number) => boolean,
  attempts = 3
): Promise<{ passed: boolean; timings: Timing[] }> {
  const timings: Timing[] = [];
  for (let i = 0; i < attempts; i++) {
    const timing = await take();
    timings.push(timing);
    if (within(timing.ms)) return { passed: true, timings };
    if (timing.frameGap <= STALL_MS) break;
  }
  return { passed: false, timings };
}

/** The attempts, for a failure message. */
export const describeTimings = (timings: Timing[]): string =>
  timings
    .map(
      (t) =>
        `${Math.round(t.ms)} ms (longest frame gap ${Math.round(t.frameGap)} ms)`
    )
    .join(', ');
