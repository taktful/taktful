import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { cpus, homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  chromium,
  expect,
  test,
  type Browser,
  type Page,
} from '@playwright/test';

// The media target in seek mode, read from screenshots (the delivery race
// and the paint rule): two generated clips (clips/make-clips.sh), one VP9
// with alpha shown over a contrasting page and one without, each frame
// showing its index. Every frame the target says is shown must be the frame
// on the screenshot: the first seek after loadeddata and after a source
// change, a target made before loadeddata, a seek after play and pause,
// back-to-back seeks, seeks in an arbitrary order, a target made while the
// video is seeking, a new load and a draw in one task, and a seek in the same
// write as each kind of showing, in Chromium and in Chrome 115, and the
// showings again under page load (30 ms of work in every animation frame,
// the browser on one CPU). Follow mode has the loop checks: a native loop's
// wraps, page seeks on a looping play far off and a little ahead, a player's
// reset, a track that runs past its clip's end, a clip that stands still for a
// while, at 1× and in the catch-up its play starts with, and one that falls
// behind with no correction allowed.

/** Chrome for Testing 115, where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

type Clip = 'alpha' | 'plain';

interface Lab {
  load(
    clip: Clip,
    opts?: { target?: boolean; early?: boolean; hidden?: string }
  ): Promise<void>;
  attach(): void;
  show(f: number): Promise<string | undefined>;
  read(png: string, clip: Clip): Promise<number>;
  play(ms: number): Promise<void>;
  rawSeek(f: number): Promise<void>;
  state(): { currentTime: number; paused: boolean; failure?: string };
  remakeWhileSeeking(
    via: 'page' | 'target',
    f: number
  ): Promise<{ seeking: boolean; readyState: number; failure?: string }>;
  changeSource(clip: Clip): Promise<void>;
  loadAndDraw(
    from: string,
    how: 'src' | 'load' | 'srcObject',
    f: number
  ): Promise<LoadResult>;
  busy(ms: number): void;
  kinds(): string[];
  showWith(kind: string, f: number): Promise<string | undefined>;
  showSame(
    kind: string,
    f: number
  ): Promise<{ same: boolean; settled: boolean; failure?: string }>;
  resetPlay(opts: { audible?: boolean }): Promise<ResetResult>;
  clipPlay(opts: {
    clip: 'plain' | 'small50' | 'long50';
    to: number;
    until: number;
    sync?: 'none';
    stand?: { at: number; ms: number };
    holds?: { after: number; ms: number }[];
    slow?: { at: number; rate: number };
  }): Promise<ClipResult>;
  loopPlay(opts: {
    clip?: 'plain' | 'audible' | 'small50';
    laps: number;
    pageSeek?: boolean;
    pageLead?: number;
  }): Promise<{
    plays: number;
    failure?: string;
    paused: boolean;
    /** Each wrap's judgement: offsets are the clip minus the timeline (ms). */
    wraps: {
      at: number;
      offset: number;
      offLine: number;
      ahead: number;
      late: number;
      verdict: 'none' | 'left to the correction' | 'jump';
      pausedMs?: number;
      correctedMs: number;
    }[];
    sought?: { events: string[]; aim?: number; timeline: number[] };
    /** From the page's seek ahead to the target's return to 1×. */
    lead?: {
      writes: { at: number; kind: string; rate?: number }[];
      checked: { at: number; ahead: number; rate: number }[];
    };
  }>;
}

interface ClipResult {
  /** The file's (ms). */
  duration: number;
  /** When the page paused the clip, and when it played it on. */
  stood?: { from: number; to: number };
  /** The same for each hold inside the first catch-up. */
  held: { from: number; to: number }[];
  /** When the page set the clip's rate. */
  slowed?: number;
  /** The element at each record (ms). */
  samples: {
    at: number;
    value: number;
    position: number;
    rate: number;
    ended: boolean;
    paused: boolean;
  }[];
  writes: { at: number; kind: string; rate?: number }[];
  warnings: string[];
  failure?: string;
}

interface LoadResult {
  /** Two draws' verdicts before the load. */
  before: (string | undefined)[];
  /** The element in the task that started the load. */
  readyState: number;
  error: boolean;
  emptied: number;
  same: boolean;
  failure?: string;
}

interface ResetResult {
  playing: boolean;
  pausedInTask: boolean;
  pausedNextTask: boolean;
  failure?: string;
  currentTime: number;
  pausedAfter: boolean;
  currentTimeAfter: number;
}

async function open(page: Page): Promise<void> {
  await page.goto('/media.html');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

function lab<A extends unknown[], R>(
  page: Page,
  method: keyof Lab,
  ...args: A
): Promise<R> {
  return page.evaluate(
    ([m, a]) =>
      (
        (window as unknown as { lab: Record<string, (...x: unknown[]) => R> })
          .lab[m as string] as (...x: unknown[]) => R
      )(...(a as unknown[])),
    [method, args] as const
  );
}

/** The frame a screenshot of the video shows. */
async function shown(page: Page, clip: Clip): Promise<number> {
  const png = (await page.locator('video').screenshot()).toString('base64');
  return lab(page, 'read', png, clip);
}

/** Draws `f`, awaits its verdict, and gives the frame on screen. */
async function showAndRead(page: Page, clip: Clip, f: number) {
  const failure = await lab<[number], string | undefined>(page, 'show', f);
  expect(failure).toBe(undefined);
  return shown(page, clip);
}

/** An order of 0…49 no seek pattern gives: each a stride of 17 from 3. */
const ARBITRARY = Array.from({ length: 50 }, (_, i) => (3 + i * 17) % 50);

async function delivery(page: Page, clip: Clip): Promise<void> {
  await open(page);
  // The reader itself: the clip's own first frame, with no target.
  await lab(page, 'load', clip, { target: false });
  expect(await shown(page, clip)).toBe(0);

  // The first seek after loadeddata.
  for (const f of [37, 1, 49]) {
    await lab(page, 'load', clip);
    expect(await showAndRead(page, clip, f)).toBe(f);
  }

  // The first seek after a source change.
  for (const f of [23, 2]) {
    await lab(page, 'load', clip);
    expect(await showAndRead(page, clip, 40)).toBe(40);
    await lab(page, 'changeSource', clip);
    expect(await showAndRead(page, clip, f)).toBe(f);
  }

  // A target made before loadeddata, a seek asked for after it.
  for (const f of [31, 4]) {
    await lab(page, 'load', clip, { early: true });
    expect(await showAndRead(page, clip, f)).toBe(f);
  }

  // After a play and a pause.
  await lab(page, 'load', clip);
  for (const [ms, f] of [
    [200, 12],
    [100, 40],
    [300, 3],
  ] as const) {
    await lab(page, 'play', ms);
    expect(await showAndRead(page, clip, f)).toBe(f);
  }

  // Back to back: the second seek follows the first's verdict at once.
  await lab(page, 'load', clip);
  for (const [a, b] of [
    [10, 11],
    [30, 5],
    [5, 30],
    [48, 47],
    [0, 49],
  ] as const) {
    await lab(page, 'show', a);
    expect(await showAndRead(page, clip, b)).toBe(b);
  }

  // An arbitrary order, every frame of the clip.
  await lab(page, 'load', clip);
  const wrong: [number, number][] = [];
  for (const f of ARBITRARY) {
    const got = await showAndRead(page, clip, f);
    if (got !== f) wrong.push([f, got]);
  }
  expect(wrong).toEqual([]);
  expect((await lab<[], { failure?: string }>(page, 'state')).failure).toBe(
    undefined
  );
}

/**
 * One trial of a showing: a clip loaded hidden, a seek to `a` while hidden,
 * then the showing with a seek to `b` in the same write. The frame on the
 * first screenshot after the verdict, the screenshot, and how long it took.
 */
async function showingTrial(
  page: Page,
  clip: Clip,
  kind: string,
  a: number,
  b: number
): Promise<{ got: number; png: Buffer; ms: number }> {
  const from = performance.now();
  await lab(page, 'load', clip, { hidden: kind });
  // A seek while hidden, awaited.
  expect(await lab<[number], string | undefined>(page, 'show', a)).toBe(
    undefined
  );
  const failure = await lab<[string, number], string | undefined>(
    page,
    'showWith',
    kind,
    b
  );
  expect(failure, kind).toBe(undefined);
  const png = await page.locator('video').screenshot();
  const got = await lab<[string, Clip], number>(
    page,
    'read',
    png.toString('base64'),
    clip
  );
  return { got, png, ms: performance.now() - from };
}

/** How long the diagnostics of one wrong trial may take. */
const DIAGNOSTICS_MS = 15_000;

/**
 * What the page shows after a wrong first screenshot `png`, the test's `n`th:
 * the element's state, the picture again after 1 s, and a seek to 20. They
 * are there to compare a failure with item 317's observations (media.html,
 * Measured hosts). A match is consistent with those but can't establish the
 * cause.
 *
 * It never throws: a step's error is a field, and the next step runs. Past
 * the deadline no step starts, since it would act on the next trial's video,
 * and the result of the unfinished one is dropped.
 */
async function diagnose(
  page: Page,
  clip: Clip,
  b: number,
  n: number,
  png: Buffer
): Promise<Record<string, unknown>> {
  const files: string[] = [];
  const errors: Record<string, string> = {};
  const fields: Record<string, unknown> = {
    expectedTime: (b + 0.5) / 25,
    files,
    errors,
  };
  const LATE = Symbol('late');
  let late = false;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => {
      late = true;
      resolve(LATE);
    }, DIAGNOSTICS_MS);
  });
  const step = async <T>(
    name: string,
    run: () => Promise<T>
  ): Promise<T | undefined> => {
    if (!late) {
      try {
        // The race also handles a rejection that comes after the deadline.
        const result = await Promise.race([run(), deadline]);
        if (result !== LATE) return result as T;
      } catch (error) {
        errors[name] = String(error);
        return undefined;
      }
    }
    fields.timeout ??= name;
    return undefined;
  };
  const write = async (name: string, picture: Buffer) => {
    writeFileSync(test.info().outputPath(name), picture);
    files.push(name);
  };
  const attach = (name: string) =>
    test.info().attach(name, {
      path: test.info().outputPath(name),
      contentType: 'image/png',
    });
  const video = page.locator('video');
  const read = (picture: Buffer) =>
    lab<[string, Clip], number>(page, 'read', picture.toString('base64'), clip);

  // Written before the page is asked anything, so a state read that hangs
  // until the deadline still leaves the picture.
  const first = `wrong-${n}-first.png`;
  await step('save first', () => write(first, png));
  const state = await step('state', () =>
    page.evaluate(() => {
      const { currentTime, seeking, readyState } =
        document.querySelector('video')!;
      return { currentTime, seeking, readyState };
    })
  );
  Object.assign(fields, state);
  if (files.includes(first)) await step('attach first', () => attach(first));

  await step('wait 1 s', () => new Promise<void>((r) => setTimeout(r, 1000)));
  const again = await step('picture after 1 s', () => video.screenshot());
  if (again) {
    // Saved before it is read, so an unreadable picture is kept too.
    const second = `wrong-${n}-1s.png`;
    await step('save after 1 s', async () => {
      await write(second, again);
      await attach(second);
    });
    fields.shownAfter1s = await step('read after 1 s', () => read(again));
  }

  // null: a verdict with no failure (JSON would drop undefined).
  fields.failure20 = await step(
    'seek to 20',
    async () =>
      (await lab<[number], string | undefined>(page, 'show', 20)) ?? null
  );
  const next = await step('picture at 20', () => video.screenshot());
  if (next) fields.shown20 = await step('read at 20', () => read(next));
  clearTimeout(timer);
  return fields;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Each kind of showing, with a seek in the same write, `trials` times. A
 * wrong first screenshot fails the test at its end, whatever its diagnostics
 * show; the test's first three wrong trials get them.
 */
async function showings(
  page: Page,
  clip: Clip,
  trials: number,
  load = false
): Promise<void> {
  await open(page);
  if (load) await lab(page, 'busy', 30);
  const kinds = await lab<[], string[]>(page, 'kinds');
  const wrong: string[] = [];
  const times: number[] = [];
  for (const kind of kinds) {
    for (let i = 0; i < trials; i++) {
      const [a, b] = [5 + i * 7, 30 + i * 5];
      const { got, png, ms } = await showingTrial(page, clip, kind, a, b);
      if (got !== b) {
        const mismatch = {
          test: test.info().titlePath.join(' › '),
          clip,
          kind,
          a,
          b,
          shown: got,
        };
        const line = (fields: object) =>
          `media: wrong frame: ${JSON.stringify(fields)}`;
        // Printed before the diagnostics, so the log has it whatever follows.
        const n = wrong.push(line(mismatch));
        console.log(wrong[n - 1]);
        if (n <= 3) {
          const seen = await diagnose(page, clip, b, n, png);
          wrong[n - 1] = line({
            ...mismatch,
            ...seen,
            trialMs: Math.round(ms),
            earlierTrials: times.length,
            earlierMedianMs: times.length ? Math.round(median(times)) : 'none',
          });
          console.log(wrong[n - 1]);
        }
      }
      times.push(ms);
    }
  }
  expect(wrong).toEqual([]);
}

/**
 * A seek asked for before loadeddata: the clip's response held back, the
 * draw and its capture made while the element has no data; the verdict
 * waits, nothing is sought, and once the clip loads the frame shows.
 */
async function earlyRequest(page: Page, clip: Clip): Promise<void> {
  await open(page);
  let release!: () => void;
  let requested!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const request = new Promise<void>((r) => (requested = r));
  await page.route(/\.webm(?:\?.*)?$/, async (route) => {
    requested();
    await gate;
    await route.continue();
  });
  const loading = lab(page, 'load', clip, { early: true });
  await request;
  const before = await page.evaluate(async () => {
    const win = window as unknown as {
      lab: Lab;
      early?: Promise<string | undefined>;
    };
    let settled = false;
    win.early = win.lab.show(31).then((r) => {
      settled = true;
      return r;
    });
    await Promise.resolve();
    await Promise.resolve();
    const video = document.querySelector('video')!;
    return {
      readyState: video.readyState,
      settled,
      seeking: video.seeking,
      currentTime: video.currentTime,
    };
  });
  expect(before.readyState).toBeLessThan(2);
  expect(before).toMatchObject({
    settled: false,
    seeking: false,
    currentTime: 0,
  });
  release();
  await loading;
  expect(
    await page.evaluate(
      () => (window as unknown as { early: Promise<string | undefined> }).early
    )
  ).toBe(undefined);
  expect(await shown(page, clip)).toBe(31);
  await page.unroute(/\.webm(?:\?.*)?$/);
}

/**
 * A player's reset two frames into a play (§7's unbound turn, issue 1 item
 * 213), a silent clip and an audible one: paused in the next task, and on
 * frame 0 (its centre, 0.02 s) once the verdict captured in the reset's task
 * settles, and still there 500 ms later.
 */
async function resetOfAPlay(page: Page): Promise<void> {
  await open(page);
  for (const audible of [false, true]) {
    const r = await lab<[{ audible: boolean }], ResetResult>(
      page,
      'resetPlay',
      { audible }
    );
    const what = audible ? 'audible' : 'silent';
    expect(r.playing, what).toBe(true);
    expect(r.pausedNextTask, what).toBe(true);
    expect(r.failure, what).toBe(undefined);
    expect(r.currentTime, what).toBeCloseTo(0.02, 6);
    expect(r.pausedAfter, what).toBe(true);
    expect(r.currentTimeAfter, what).toBeCloseTo(0.02, 6);
  }
}

type LoopResult = Awaited<ReturnType<Lab['loopPlay']>>;

/**
 * A native loop on a real clock (§9): a silent 25p clip for eight laps,
 * page code seeking half a lap off during the play, and an audible clip for
 * five laps. `maxPlays` is the browser's bound on play() calls.
 */
async function nativeLoop(page: Page, maxPlays: number): Promise<void> {
  await open(page);
  const laps = await lab<[{ laps: number }], LoopResult>(page, 'loopPlay', {
    laps: 8,
  });
  expect(laps.failure).toBe(undefined);
  expect(laps.plays).toBeGreaterThanOrEqual(1);
  expect(laps.plays).toBeLessThanOrEqual(maxPlays);
  expect(laps.paused).toBe(true);
  const { failure, sought } = await lab<
    [{ laps: number; pageSeek: boolean }],
    LoopResult
  >(page, 'loopPlay', { laps: 2, pageSeek: true });
  expect(failure).toBe(undefined);
  // The target answers the page's seek itself, before the clip's next wrap
  // could: one seek within 500 ms, to where the timeline was between the
  // page's seek and its own (within a frame), and a play. When the clip is
  // back on the timeline is not timed: it may play up to two frames behind
  // the target's line until the wrap.
  expect(sought!.events).toEqual(['target seek', 'play']);
  const [from, to] = sought!.timeline;
  const took = to! - from!;
  expect(took).toBeLessThan(500);
  // The aim is a time in the lap of 2 s, the timeline's counts on.
  const lap = (ms: number) => ((ms % 2000) + 2000) % 2000;
  expect(lap(sought!.aim! - from! + 40)).toBeLessThanOrEqual(took + 80);
  const audible = await lab<[{ laps: number; clip: 'audible' }], LoopResult>(
    page,
    'loopPlay',
    { laps: 5, clip: 'audible' }
  );
  expect(audible.failure).toBe(undefined);
}

/**
 * Page code seeks a silent 50p loop a little ahead of the timeline, mid-lap
 * (issue 1 item 261): the target slows it to 0.75× at the second of two
 * records in a row that read it, at 1×, more than two frames ahead (the
 * check counts records at most 250 ms ahead, the test's own bound; the target
 * jumps over 250 ms only at a wrap or a page seek), keeps it there until it
 * is back, and makes no pause, seek or play() of its own. The page's seek
 * takes time off the lead, so a run with no such write and no two such
 * records shows nothing, and is made again from further ahead.
 */
async function heldBack(page: Page): Promise<void> {
  await open(page);
  const seen: string[] = [];
  for (const pageLead of [160, 200, 240]) {
    const { failure, lead } = await lab<
      [{ laps: number; clip: 'small50'; pageLead: number }],
      LoopResult
    >(page, 'loopPlay', { laps: 2, clip: 'small50', pageLead });
    expect(failure).toBe(undefined);
    const { checked, writes } = lead!;
    const eligible = checked.map(
      (c) => c.rate === 1 && c.ahead > 40 && c.ahead <= 250
    );
    const from = checked[0]?.at ?? 0;
    const log = [
      `${pageLead} ms ahead; the checks (ms, ms ahead, rate):`,
      ...checked.map(
        (c, i) =>
          `${Math.round(c.at - from)}: ${Math.round(c.ahead)} ${c.rate}×${eligible[i] ? ' eligible' : ''}`
      ),
      'the writes:',
      ...writes.map((w) => `${Math.round(w.at - from)}: ${w.rate ?? w.kind}`),
    ].join('\n');
    seen.push(log);
    const slowed = writes.find((w) => w.rate === 0.75);
    const moved = writes.some((w) => w.kind !== 'rate');
    if (!slowed && !moved && !eligible.some((e, i) => e && eligible[i + 1])) {
      continue;
    }
    expect(
      writes.map((w) => w.rate ?? w.kind),
      log
    ).toEqual([0.75, 1]);
    // The record that slowed it is the last one read before the write.
    const entry = checked.findLastIndex((c) => c.at <= slowed!.at);
    expect(
      [eligible[entry - 1], eligible[entry]],
      `the two records up to the 0.75× write are eligible: ${log}`
    ).toEqual([true, true]);
    // And it is the first such pair: a target that waited for a third check
    // would write later.
    expect(
      eligible.findIndex((e, i) => e && eligible[i - 1]),
      `the 0.75× write comes at the first pair of eligible records: ${log}`
    ).toBe(entry);
    return;
  }
  throw new Error(
    `no two records in a row read the clip 40–250 ms ahead at 1×:\n${seen.join('\n')}`
  );
}

/**
 * A 2 s clip on a 5 s track (issue 1 item 337): once the clip has played to
 * its end the element says so at every record, by `ended` or by its duration,
 * and the target writes nothing to it and warns of nothing.
 */
async function pastTheEnd(page: Page): Promise<void> {
  await open(page);
  const { duration, samples, writes, warnings, failure } = await lab<
    [{ clip: 'plain'; to: number; until: number }],
    ClipResult
  >(page, 'clipPlay', { clip: 'plain', to: 5000, until: 4500 });
  const first = samples.findIndex(
    (s) => s.ended || s.position >= duration - 1e-3
  );
  expect(first).toBeGreaterThan(0);
  const past = samples.slice(first);
  const log = [
    `duration ${duration}; the records around the clip's end:`,
    ...samples.slice(first - 2, first + 6).map((s) => JSON.stringify(s)),
    `the last: ${JSON.stringify(samples.at(-1))}`,
    `writes: ${JSON.stringify(writes)}`,
  ].join('\n');
  test.info().annotations.push({ type: 'the end', description: log });
  // More than the second a catch-up is given.
  expect(past.at(-1)!.at - past[0]!.at, log).toBeGreaterThan(2000);
  expect(
    past.filter((s) => !s.ended && s.position < duration - 1e-3),
    log
  ).toEqual([]);
  // A correction that ran when the clip ended may be put back to 1×.
  expect(
    writes.filter((w) => w.at >= past[0]!.at && w.rate !== 1),
    log
  ).toEqual([]);
  expect(warnings, log).toEqual([]);
  expect(failure).toBe(undefined);
}

/**
 * The page holds a clip still for 600 ms (issue 1 item 336). The catch-up that
 * starts meanwhile goes on through the clip's move and ends normally: 1.25×,
 * then 1×, with no warning, seek or second play().
 */
async function heldStill(page: Page): Promise<void> {
  await open(page);
  const { stood, samples, writes, warnings, failure } = await lab<
    [
      {
        clip: 'small50';
        to: number;
        until: number;
        stand: { at: number; ms: number };
      },
    ],
    ClipResult
  >(page, 'clipPlay', {
    clip: 'small50',
    to: 5000,
    until: 4300,
    stand: { at: 500, ms: 600 },
  });
  const catchUp = writes.find((w) => w.at > stood!.from && w.rate === 1.25);
  const start = samples.findIndex((s) => s.at >= (catchUp?.at ?? Infinity) - 1);
  const at = samples[start]?.position ?? NaN;
  const moved = samples.findIndex(
    (s, i) => i > start && Math.abs(s.position - at) > 1
  );
  const log = [
    `held still ${JSON.stringify(stood)}; the first move after the catch-up's start: ${samples[moved]!.position - at} ms`,
    `the steps before it: ${samples
      .slice(start, moved)
      .map((s) => s.position - at)
      .filter((d) => d !== 0)
      .join(', ')}`,
    ...samples.slice(moved - 2, moved + 3).map((s) => JSON.stringify(s)),
    `the last: ${JSON.stringify(samples.at(-1))}`,
    `writes: ${JSON.stringify(writes)}`,
  ].join('\n');
  test.info().annotations.push({ type: 'the first move', description: log });
  // The catch-up started on the clip standing still.
  expect(catchUp!.at, log).toBeGreaterThan(stood!.from);
  expect(catchUp!.at, log).toBeLessThan(stood!.to);
  expect(
    writes.filter((w) => w.at > stood!.from).map((w) => w.rate ?? w.kind),
    log
  ).toEqual([1.25, 1]);
  // Caught up when 1× came back: within two frames at 50 fps.
  const back = samples.findLast((s) => s.at <= writes.at(-1)!.at)!;
  expect(back.value - back.position, log).toBeLessThan(40);
  expect(warnings, log).toEqual([]);
  expect(failure).toBe(undefined);
}

/**
 * The clip's steps from record to record at 1.25×, as parts of the time between
 * them, without the holds and the 100 ms after each: what the catch-up's 0.58,
 * below which a clip counts as standing, is compared with.
 */
function stepsAtFast({ samples, held }: ClipResult): string {
  const steps = samples.flatMap((s, i) => {
    const last = samples[i - 1];
    if (!last || last.rate !== 1.25 || s.rate !== 1.25) return [];
    const dt = s.at - last.at;
    const inHold = held.some((h) => s.at >= h.from && last.at <= h.to + 100);
    if (dt < 10 || inHold) return [];
    return [{ dt, part: (s.position - last.position) / dt }];
  });
  const parts = steps.map((s) => s.part).sort((a, b) => a - b);
  const at = (q: number) => parts[Math.floor(q * (parts.length - 1))];
  const list = (n: readonly (number | undefined)[]) =>
    n.map((x) => x?.toFixed(3)).join(' ');
  return [
    `${parts.length} steps at 1.25×, ${parts.filter((p) => p < 0.58).length} under 0.58`,
    `the smallest: ${list(parts.slice(0, 8))}`,
    `1, 5, 50, 95 and 100 %: ${list([0.01, 0.05, 0.5, 0.95, 1].map(at))}`,
    `all (ms, part): ${steps.map((s) => `${s.dt.toFixed(1)} ${s.part.toFixed(2)}`).join(', ')}`,
  ].join('\n');
}

/**
 * The page holds the clip still for 300 ms, `holds` times, inside the catch-up
 * its play starts with (item 339), which moved the clip before each. The
 * catch-up goes on through them and ends normally: 1.25×, then 1×, with no
 * warning, seek or second play(). A play that lands too close to the timeline
 * to be caught up for that long shows nothing, and is made again.
 */
async function heldInCatchUp(page: Page, holds: number): Promise<void> {
  await open(page);
  const seen: string[] = [];
  for (let k = 0; k < 3; k++) {
    const result = await lab<Parameters<Lab['clipPlay']>, ClipResult>(
      page,
      'clipPlay',
      {
        clip: 'long50',
        to: 10_000,
        until: 2000 + 2000 * holds,
        holds: Array.from({ length: holds }, () => ({ after: 60, ms: 300 })),
      }
    );
    const { held, samples, writes, warnings, failure } = result;
    const log = [
      `held still ${JSON.stringify(held)}`,
      stepsAtFast(result),
      `the last: ${JSON.stringify(samples.at(-1))}`,
      `writes: ${JSON.stringify(writes)}`,
    ].join('\n');
    seen.push(log);
    if (held.length < holds) continue;
    test.info().annotations.push({ type: 'the holds', description: log });
    // One rate all through: the clip moved in it before the first hold, and
    // it was put back after the last.
    const played = writes.findIndex((w) => w.kind === 'play');
    const after = writes.slice(played + 1);
    expect(
      after.map((w) => w.rate ?? w.kind),
      log
    ).toEqual([1.25, 1]);
    const [fast, back] = after;
    expect(fast!.at, log).toBeLessThan(held[0]!.from);
    expect(back!.at, log).toBeGreaterThan(held.at(-1)!.to);
    for (const { from, to } of held) {
      const during = samples.filter((s) => s.at > from + 50 && s.at < to);
      expect(during.length, log).toBeGreaterThan(1);
      const still = during.at(-1)!.position - during[0]!.position;
      expect(Math.abs(still), log).toBeLessThan(1);
    }
    // Caught up when 1× came back: within two frames at 50 fps.
    const last = samples.findLast((s) => s.at <= back!.at)!;
    expect(last.value - last.position, log).toBeLessThan(40);
    expect(warnings, log).toEqual([]);
    expect(failure).toBe(undefined);
    return;
  }
  throw new Error(
    `no play's first catch-up lasted through ${holds} holds:\n${seen.join('\n')}`
  );
}

/**
 * A silent clip under `sync: 'none'` whose rate the page halves 300 ms in
 * (item 332): once it is 500 ms further off than its start left it, it is
 * paused, sought and played on at 1×, with one warning, and stays within that
 * for more than 10 s.
 */
async function drifted(page: Page): Promise<void> {
  await open(page);
  const { slowed, samples, writes, warnings, failure } = await lab<
    Parameters<Lab['clipPlay']>,
    ClipResult
  >(page, 'clipPlay', {
    clip: 'long50',
    to: 20_000,
    until: 14_000,
    sync: 'none',
    slow: { at: 300, rate: 0.5 },
  });
  const after = writes.filter((w) => w.at > slowed!);
  const played = after.find((w) => w.kind === 'play')?.at ?? Infinity;
  const since = samples.filter((s) => s.at > played + 100);
  const off = since.map((s) => s.value - s.position);
  const log = [
    `slowed at ${slowed}; ${since.length} records after the play, off by ${Math.min(...off)} to ${Math.max(...off)} ms`,
    ...samples
      .filter((s) => Math.abs(s.at - after[0]!.at) < 60)
      .map((s) => JSON.stringify(s)),
    `the last: ${JSON.stringify(samples.at(-1))}`,
    `writes: ${JSON.stringify(writes)}`,
    ...warnings,
  ].join('\n');
  test.info().annotations.push({ type: 'the seek', description: log });
  expect(
    after.map((w) => w.kind).filter((k) => k !== 'rate'),
    log
  ).toEqual(['pause', 'seek', 'play']);
  // No rate but 1× is written.
  expect(
    writes.filter((w) => w.kind === 'rate' && w.rate !== 1),
    log
  ).toEqual([]);
  expect(samples.at(-1)!.at - played, log).toBeGreaterThan(10_000);
  expect(
    since.filter((s) => s.rate !== 1 || s.paused),
    log
  ).toEqual([]);
  expect(Math.max(...off.map(Math.abs)), log).toBeLessThan(500);
  expect(warnings, log).toHaveLength(1);
  expect(warnings[0]).toMatch(/behind the timeline.*paused and sought/);
  expect(failure).toBe(undefined);
}

/**
 * A target made while the video is seeking, its readyState dropped to 1 by
 * the seek: a seek by page code, and the old target's own seek, disposed
 * and made again in one task (an export's rewind). The new target's first
 * draw shows its frame, with no wait for a loadeddata that does not come.
 */
async function madeWhileSeeking(page: Page, clip: Clip): Promise<void> {
  await open(page);
  for (const [via, f] of [
    ['page', 33],
    ['target', 7],
    ['page', 0],
    ['target', 0],
  ] as const) {
    await lab(page, 'load', clip);
    expect(await showAndRead(page, clip, 20)).toBe(20);
    const r = await lab<
      [string, number],
      { seeking: boolean; readyState: number; failure?: string }
    >(page, 'remakeWhileSeeking', via, f);
    expect(r, `${via} ${f}`).toEqual({ seeking: true, readyState: 1 });
    expect(await shown(page, clip), `${via} ${f}`).toBe(f);
  }
}

/**
 * A new load and a draw in one task, before `emptied`: from the clip shown, a
 * file that is not found, one that can't be decoded, and a stream. The draw's
 * verdict is the new source's, and the old error stands until then.
 */
async function newLoad(page: Page): Promise<void> {
  await page.route('**/missing.webm', (r) => r.fulfill({ status: 404 }));
  await page.route('**/garbage.webm', (r) =>
    r.fulfill({ contentType: 'video/webm', body: 'x'.repeat(5000) })
  );
  // Not found the first time, then the clip: the same URL loaded again.
  let asked = 0;
  await page.route('**/late.webm', (r) =>
    asked++ === 0
      ? r.fulfill({ status: 404 })
      : r.continue({
          url: new URL('/clips/plain.webm', r.request().url()).href,
        })
  );
  await open(page);
  const failed = /the element failed/;
  const refused = /a stream, which has no frames to seek/;
  for (const [from, how, f, before, after] of [
    ['plain', 'src', 20, undefined, undefined],
    ['plain', 'load', 11, undefined, undefined],
    ['/missing.webm', 'src', 21, failed, undefined],
    ['/late.webm', 'load', 22, failed, undefined],
    ['/garbage.webm', 'src', 23, failed, undefined],
    ['stream', 'src', 24, refused, undefined],
    ['/missing.webm', 'srcObject', 25, failed, refused],
  ] as const) {
    const name = `${from}, then ${how}`;
    const r = await lab<[string, string, number], LoadResult>(
      page,
      'loadAndDraw',
      from,
      how,
      f
    );
    expect(r, name).toMatchObject({
      readyState: 0,
      error: false,
      emptied: 1,
      same: true,
    });
    for (const b of r.before) {
      if (before) expect(b, name).toMatch(before);
      else expect(b, name).toBeUndefined();
    }
    if (after) {
      expect(r.failure, name).toMatch(after);
    } else {
      expect(r.failure, name).toBeUndefined();
      expect(await shown(page, 'plain'), name).toBe(f);
    }
  }
}

/** A seek while hidden, then a showing with no change of time. */
async function showingWithoutSeek(page: Page, clip: Clip): Promise<void> {
  await open(page);
  for (const kind of ['opacity', 'display', 'attaching']) {
    await lab(page, 'load', clip, { hidden: kind });
    const result = await lab<
      [string, number],
      { same: boolean; settled: boolean; failure?: string }
    >(page, 'showSame', kind, 17);
    // Nothing voided and no verdict held: the standing promise, settled.
    expect(result, kind).toEqual({ same: true, settled: true });
    expect(await shown(page, clip), kind).toBe(17);
  }
}

/** Chromium, or Chrome 115, started on one CPU (a wrapper through taskset). */
async function launchOnOneCpu(executable: string): Promise<Browser> {
  const dir = mkdtempSync(join(tmpdir(), 'tempo-media-'));
  const wrapper = join(dir, 'chrome');
  const cpu = cpus().length - 1;
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec taskset -c ${cpu} ${JSON.stringify(executable)} "$@"\n`
  );
  chmodSync(wrapper, 0o755);
  return chromium.launch({
    executablePath: wrapper,
    args: ['--headless=new', '--no-sandbox'],
  });
}

function hasTaskset(): boolean {
  try {
    execFileSync('taskset', ['-p', String(process.pid)], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** How often the page holds the clip in its first catch-up. */
const HOLDS = [
  [1, 'a clip held still for 300 ms in the catch-up its play starts with'],
  [2, 'the same twice, the second after it moved again'],
] as const;

test.describe('in Chromium', () => {
  for (const clip of ['alpha', 'plain'] as const) {
    test(`the frame the target says it shows is on screen: ${clip}`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await delivery(page, clip);
    });
    test(`a seek in the same write as each kind of showing: ${clip}`, async ({
      page,
    }) => {
      test.setTimeout(300_000);
      await showings(page, clip, 2);
    });
    test(`a showing with no seek holds no verdict: ${clip}`, async ({
      page,
    }) => {
      await showingWithoutSeek(page, clip);
    });
    test(`a seek asked for before loadeddata: ${clip}`, async ({ page }) => {
      await earlyRequest(page, clip);
    });
    test(`a target made while the video is seeking: ${clip}`, async ({
      page,
    }) => {
      await madeWhileSeeking(page, clip);
    });
  }

  test('a new load and a draw in one task', async ({ page }) => {
    await newLoad(page);
  });

  test("a native loop's wraps, a page seek on the looping play, an audible loop", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await nativeLoop(page, 2);
  });

  test('a loop a page seek leaves ahead: held back at 0.75×', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await heldBack(page);
  });

  test("a track past its clip's end: no rate written and no warning", async ({
    page,
  }) => {
    await pastTheEnd(page);
  });

  test('a clip the page holds still for 600 ms: caught up at once, with no warning', async ({
    page,
  }) => {
    await heldStill(page);
  });

  for (const [holds, name] of HOLDS) {
    test(name, async ({ page }) => {
      test.setTimeout(60_000);
      await heldInCatchUp(page, holds);
    });
  }

  test("a clip slowed to half its rate under sync: 'none': one seek, then none for 10 s", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await drifted(page);
  });

  test("a player's reset two frames into a play: paused at once, on frame 0", async ({
    page,
  }) => {
    await resetOfAPlay(page);
  });

  test("a seek someone else makes is followed by the target's own, once", async ({
    page,
  }) => {
    await open(page);
    await lab(page, 'load', 'alpha');
    expect(await showAndRead(page, 'alpha', 20)).toBe(20);
    await lab(page, 'rawSeek', 3);
    // The target sought the last record again.
    await page.waitForFunction(
      () =>
        Math.abs(
          (window as unknown as { lab: Lab }).lab.state().currentTime - 0.82
        ) < 1e-6
    );
    expect(await showAndRead(page, 'alpha', 20)).toBe(20);
  });
});

test.describe('in Chrome 115', () => {
  let browser: Browser | undefined;
  test.beforeAll(async () => {
    if (!existsSync(CHROME_115)) return;
    browser = await chromium.launch({
      executablePath: CHROME_115,
      args: ['--headless=new', '--no-sandbox'],
    });
  });
  test.afterAll(async () => {
    await browser?.close();
  });

  for (const clip of ['alpha', 'plain'] as const) {
    test(`the frame the target says it shows is on screen: ${clip}`, async ({
      baseURL,
    }) => {
      test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
      test.setTimeout(180_000);
      expect(browser!.version()).toMatch(/^115\./);
      const page = await browser!.newPage({ baseURL });
      await delivery(page, clip);
      await page.close();
    });
    test(`a seek in the same write as each kind of showing: ${clip}`, async ({
      baseURL,
    }) => {
      test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
      test.setTimeout(300_000);
      const page = await browser!.newPage({ baseURL });
      await showings(page, clip, 2);
      await page.close();
    });
    test(`a showing with no seek holds no verdict: ${clip}`, async ({
      baseURL,
    }) => {
      test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
      const page = await browser!.newPage({ baseURL });
      await showingWithoutSeek(page, clip);
      await page.close();
    });
    test(`a seek asked for before loadeddata: ${clip}`, async ({ baseURL }) => {
      test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
      const page = await browser!.newPage({ baseURL });
      await earlyRequest(page, clip);
      await page.close();
    });
    test(`a target made while the video is seeking: ${clip}`, async ({
      baseURL,
    }) => {
      test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
      const page = await browser!.newPage({ baseURL });
      await madeWhileSeeking(page, clip);
      await page.close();
    });
  }

  test('a new load and a draw in one task', async ({ baseURL }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({ baseURL });
    await newLoad(page);
    await page.close();
  });

  test("a native loop's wraps, a page seek on the looping play, an audible loop", async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    test.setTimeout(120_000);
    const page = await browser!.newPage({ baseURL });
    await nativeLoop(page, 4);
    await page.close();
  });

  test('a loop a page seek leaves ahead: held back at 0.75×', async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    test.setTimeout(60_000);
    const page = await browser!.newPage({ baseURL });
    await heldBack(page);
    await page.close();
  });

  test("a track past its clip's end: no rate written and no warning", async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({ baseURL });
    await pastTheEnd(page);
    await page.close();
  });

  test('a clip the page holds still for 600 ms: caught up at once, with no warning', async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({ baseURL });
    await heldStill(page);
    await page.close();
  });

  for (const [holds, name] of HOLDS) {
    test(name, async ({ baseURL }) => {
      test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
      test.setTimeout(60_000);
      const page = await browser!.newPage({ baseURL });
      await heldInCatchUp(page, holds);
      await page.close();
    });
  }

  test("a clip slowed to half its rate under sync: 'none': one seek, then none for 10 s", async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    test.setTimeout(60_000);
    const page = await browser!.newPage({ baseURL });
    await drifted(page);
    await page.close();
  });

  test("a player's reset two frames into a play: paused at once, on frame 0", async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({ baseURL });
    await resetOfAPlay(page);
    await page.close();
  });
});

test.describe('under page load', () => {
  for (const [name, executable] of [
    ['Chromium', chromium.executablePath()],
    ['Chrome 115', CHROME_115],
  ] as const) {
    for (const clip of ['alpha', 'plain'] as const) {
      test(`${name}: a seek in the same write as each kind of showing: ${clip}`, async ({
        baseURL,
      }) => {
        test.skip(!existsSync(executable), `no browser at ${executable}`);
        test.skip(!hasTaskset(), 'no taskset to start the browser on one CPU');
        test.setTimeout(600_000);
        const browser = await launchOnOneCpu(executable);
        try {
          const page = await browser.newPage({ baseURL });
          await showings(page, clip, 2, true);
        } finally {
          await browser.close();
        }
      });
    }
  }
});
