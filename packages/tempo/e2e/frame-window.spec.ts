import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  chromium,
  expect,
  test,
  type Browser,
  type Page,
} from '@playwright/test';

// The frame window's end runs ahead of waiting timers, messages and
// `user-visible` tasks (§5.7). It used to be a MessageChannel message, which
// runs after a task queued before it: a timer or message set by a rAF
// callback that runs before the player's in the same frame, or a timer that
// comes due during a late frame, ran first, with the window still open, so
// a bare player.update() from it threw (Chrome 115 and Chromium 158 alike;
// how often depends on the load). An update() from a rAF callback after the
// player's, in the same frame, is still refused, and so are the tasks that
// can still run before the end: a user-blocking task queued before it and
// an input event handler. Host code from those enters through outside().

const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

const WINDOW = /inside the frame window/;

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

interface Outcome {
  timer: string[];
  message: string[];
  userBlocking: string[];
  userVisible: string[];
  inFrame: string[];
}

/**
 * Tasks queued by a rAF callback that runs before the player's, and a
 * bare update() from a rAF callback after it.
 */
async function queued(page: Page): Promise<Outcome> {
  await open(page);
  return page.evaluate(async () => {
    type Tempo = typeof import('../src/index.ts');
    const T = (window as unknown as { tempo: Tempo }).tempo;
    const scheduler = (
      globalThis as unknown as {
        scheduler: {
          postTask(cb: () => void, o: { priority: string }): Promise<unknown>;
        };
      }
    ).scheduler;
    const el = document.createElement('div');
    document.body.append(el);
    const out: Outcome = {
      timer: [],
      message: [],
      userBlocking: [],
      userVisible: [],
      inFrame: [],
    };
    let player!: ReturnType<Tempo['createPlayer']>;
    const attempt = (into: string[]) => {
      try {
        player.update(() => {});
        into.push('ok');
      } catch (e) {
        into.push((e as Error).message);
      }
    };
    let n = 0;
    await new Promise<void>((resolve) => {
      // Registered before the player's, so it runs first in every frame.
      const before = () => {
        n += 1;
        if (n > 30) {
          resolve();
          return;
        }
        requestAnimationFrame(before);
        if (n > 3 && n % 2 === 0) {
          setTimeout(() => attempt(out.timer), 0);
          const ch = new MessageChannel();
          ch.port1.onmessage = () => {
            ch.port1.close();
            attempt(out.message);
          };
          ch.port2.postMessage(null);
          void scheduler.postTask(() => attempt(out.userBlocking), {
            priority: 'user-blocking',
          });
          void scheduler.postTask(() => attempt(out.userVisible), {
            priority: 'user-visible',
          });
        }
      };
      requestAnimationFrame(before);
      player = T.createPlayer();
      player.play(T.fromTo(el, { x: 0 }, { x: 100, duration: 10_000 }));
      // Registered after the player's: inside the frame window.
      const after = () => {
        if (n > 30) return;
        requestAnimationFrame(after);
        if (n > 3 && n % 2 === 1) attempt(out.inFrame);
      };
      requestAnimationFrame(after);
    });
    player.dispose();
    return out;
  });
}

/**
 * Random timers, and timers set from them, under frames of 4–18 ms, for at
 * least `ms` and until `count` timers have run (at most 5 × `ms`), so a
 * slow machine still gets the timers.
 */
async function busy(
  page: Page,
  ms: number,
  count: number
): Promise<{ timers: number; thrown: number }> {
  await open(page);
  return page.evaluate(
    async ([ms, count]) => {
      type Tempo = typeof import('../src/index.ts');
      const T = (window as unknown as { tempo: Tempo }).tempo;
      const el = document.createElement('div');
      document.body.append(el);
      const player = T.createPlayer();
      player.play(T.fromTo(el, { x: 0 }, { x: 100, duration: 60_000 }));
      let timers = 0;
      let thrown = 0;
      const start = performance.now();
      const done = () => {
        const t = performance.now() - start;
        return (t >= ms && timers >= count) || t >= 5 * ms;
      };
      const fire = () => {
        timers += 1;
        try {
          player.update(() => {});
        } catch {
          thrown += 1;
        }
        if (!done()) setTimeout(fire, Math.random() * 25);
      };
      for (let i = 0; i < 6; i++) setTimeout(fire, Math.random() * 25);
      await new Promise<void>((resolve) => {
        // After the player's rAF callback: the frame runs late, inside the
        // window, while timers come due.
        const loop = () => {
          if (done()) {
            resolve();
            return;
          }
          requestAnimationFrame(loop);
          const until = performance.now() + 4 + Math.random() * 14;
          while (performance.now() < until);
        };
        requestAnimationFrame(loop);
      });
      await new Promise((r) => setTimeout(r, 60));
      player.dispose();
      return { timers, thrown };
    },
    [ms, count] as const
  );
}

/** Key presses and clicks, each handler a bare update(), under 10 ms frames. */
async function input(page: Page, presses: number): Promise<string[]> {
  await open(page);
  await page.evaluate(() => {
    type Tempo = typeof import('../src/index.ts');
    const T = (window as unknown as { tempo: Tempo }).tempo;
    const el = document.createElement('div');
    document.body.append(el);
    const player = T.createPlayer();
    player.play(T.fromTo(el, { x: 0 }, { x: 100, duration: 600_000 }));
    const probe = { out: [] as string[], stop: false };
    (window as unknown as { probe: typeof probe }).probe = probe;
    const handler = () => {
      try {
        player.update(() => {});
        probe.out.push('ok');
      } catch (e) {
        probe.out.push((e as Error).message);
      }
    };
    window.addEventListener('keydown', handler);
    window.addEventListener('click', handler);
    const loop = () => {
      if (probe.stop) {
        player.dispose();
        return;
      }
      requestAnimationFrame(loop);
      const until = performance.now() + 10;
      while (performance.now() < until);
    };
    requestAnimationFrame(loop);
  });
  for (let i = 0; i < presses; i++) {
    await page.keyboard.down('a');
    await page.mouse.click(50, 50);
  }
  return page.evaluate(() => {
    const probe = (
      window as unknown as { probe: { out: string[]; stop: boolean } }
    ).probe;
    probe.stop = true;
    return probe.out;
  });
}

interface Stall {
  /** The first frame after each block: its sample time's age at the write. */
  after: number[];
  /** The same for every other frame. */
  others: number[];
}

/**
 * Blocks of `ms` in a timer task, `count` of them, while a linear tween
 * runs on the default clock. A rAF callback before the player's takes
 * performance.now(), and one after it reads the sample time the frame
 * wrote: the age is how much older the sample is than that now, which the
 * player's own performance.now() can only lower.
 */
async function stalls(page: Page, ms: number, count: number): Promise<Stall> {
  await open(page);
  return page.evaluate(
    async ([ms, count]) => {
      type Tempo = typeof import('../src/index.ts');
      const T = (window as unknown as { tempo: Tempo }).tempo;
      const el = document.createElement('div');
      document.body.append(el);
      // Registered before the player's, so it runs right before its write.
      let before = 0;
      const take = () => {
        before = performance.now();
        requestAnimationFrame(take);
      };
      requestAnimationFrame(take);
      const player = T.createPlayer();
      const length = 1_000_000;
      const playback = player.play(
        T.fromTo(el, { x: 0 }, { x: length, duration: length, ease: 'linear' })
      );
      const start = playback.end - length;
      const out: { after: number[]; others: number[] } = {
        after: [],
        others: [],
      };
      let blocked = 0;
      let blockEnd = Infinity;
      let frames = 0;
      await new Promise<void>((resolve) => {
        // Registered after the player's, so it runs right after its write.
        const read = () => {
          const age = before - (start + parseFloat(el.style.translate));
          if (before > blockEnd) {
            out.after.push(age);
            blockEnd = Infinity;
          } else if (frames > 2) {
            out.others.push(age);
          }
          frames += 1;
          if (blocked === count && blockEnd === Infinity && frames > 10) {
            resolve();
            return;
          }
          requestAnimationFrame(read);
          if (frames % 10 === 0 && blocked < count) {
            blocked += 1;
            setTimeout(() => {
              const until = performance.now() + ms;
              while (performance.now() < until);
              blockEnd = performance.now();
            }, 3);
          }
        };
        requestAnimationFrame(read);
      });
      player.dispose();
      return out;
    },
    [ms, count] as const
  );
}

const BROWSERS: [string, string | undefined][] = [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
];

for (const [name, executablePath] of BROWSERS) {
  test.describe(name, () => {
    let browser: Browser | undefined;
    test.beforeAll(async () => {
      if (executablePath && existsSync(executablePath))
        browser = await chromium.launch({ executablePath });
    });
    test.afterAll(async () => {
      await browser?.close();
    });
    test.beforeEach(() => {
      test.skip(
        executablePath !== undefined && !existsSync(executablePath),
        `${name} not installed`
      );
    });
    async function onPage<R>(
      page: Page,
      baseURL: string | undefined,
      fn: (page: Page) => Promise<R>
    ): Promise<R> {
      if (!browser) return fn(page);
      const own = await browser.newPage({ baseURL });
      try {
        return await fn(own);
      } finally {
        await own.close();
      }
    }

    test('a timer, message or user-visible task queued in the frame is outside the window; a later rAF callback and an earlier user-blocking task are inside', async ({
      page,
      baseURL,
    }) => {
      const out = await onPage(page, baseURL, queued);
      expect(out.timer.length).toBeGreaterThanOrEqual(10);
      expect(out.timer.filter((m) => m !== 'ok')).toEqual([]);
      expect(out.message.length).toBeGreaterThanOrEqual(10);
      expect(out.message.filter((m) => m !== 'ok')).toEqual([]);
      expect(out.userVisible.length).toBeGreaterThanOrEqual(10);
      expect(out.userVisible.filter((m) => m !== 'ok')).toEqual([]);
      expect(out.inFrame.length).toBeGreaterThanOrEqual(10);
      for (const m of out.inFrame) expect(m).toMatch(WINDOW);
      // Queued before the window's end at the same priority: it runs first.
      expect(out.userBlocking.length).toBeGreaterThanOrEqual(10);
      for (const m of out.userBlocking) expect(m).toMatch(WINDOW);
    });

    test('random timers under late frames run update()', async ({
      page,
      baseURL,
    }) => {
      const { timers, thrown } = await onPage(page, baseURL, (p) =>
        busy(p, 2000, 200)
      );
      expect(timers).toBeGreaterThanOrEqual(200);
      expect(thrown).toBe(0);
    });

    test('the first frame after a 200 ms block is written at a fresh time', async ({
      page,
      baseURL,
    }) => {
      const out = await onPage(page, baseURL, (p) => stalls(p, 200, 4));
      expect(out.after.length).toBe(4);
      expect(out.others.length).toBeGreaterThanOrEqual(30);
      // No frame is written with a time more than two frames (at most
      // 40 ms) older than performance.now(). The first rAF after a block
      // usually has a stamp from inside it, ~190 ms old, which the clock
      // replaces with a frame before performance.now() (§5.7); sometimes it
      // has a fresh one, kept.
      for (const age of [...out.after, ...out.others])
        expect(age).toBeLessThanOrEqual(40);
    });

    test('an input handler can run inside the window', async ({
      page,
      baseURL,
    }) => {
      const out = await onPage(page, baseURL, (p) => input(p, 30));
      expect(out.length).toBe(60);
      const refused = out.filter((m) => m !== 'ok');
      expect(refused.length).toBeGreaterThan(0);
      for (const m of refused) expect(m).toMatch(WINDOW);
    });
  });
}
