type CpuUsage = { user: number; system: number };
const node = (globalThis as { process?: { threadCpuUsage?: () => CpuUsage } })
  .process;

/** Whether `cpuMs()` reads CPU time: Node has `process.threadCpuUsage` from 23.9. */
export const cpuClock = node?.threadCpuUsage !== undefined;

/**
 * Milliseconds of this thread's CPU time where Node has
 * `process.threadCpuUsage`, else of wall time. Work that waits for the CPU on
 * a busy machine does not count the wait: with other processes on the same
 * CPU, a round of 5 ms can run in one time slice and one of 50 ms cannot, and
 * by wall time one tenfold value took 32 times as long, by CPU time 8.
 */
export const cpuMs = cpuClock
  ? () => {
      const { user, system } = node!.threadCpuUsage!();
      return (user + system) / 1000;
    }
  : () => performance.now();

/**
 * The least time by `cpuMs()` of up to three runs of `run`, stopping at one
 * under `bound`. On a loaded machine one run can wait, or be slowed, far
 * past its own time, even on the CPU clock (issue 1, item 218: a parse of
 * 200 ms read 281); work that is too slow stays over the bound every time.
 * `run` must do the same work each time.
 */
export function leastMs(run: () => void, bound: number): number {
  let best = Infinity;
  for (let round = 0; round < 3 && best >= bound; round++) {
    const t0 = cpuMs();
    run();
    best = Math.min(best, cpuMs() - t0);
  }
  return best;
}
