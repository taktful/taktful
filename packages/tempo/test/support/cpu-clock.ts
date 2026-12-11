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
