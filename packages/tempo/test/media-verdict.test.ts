import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { drawFailure, drawTarget, drawVerdict } from '../src/index.ts';
import { createMedia, type Media } from '../src/media.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// What a seek that fails leaves behind: the verdict a capture gives, and
// `media.failure`. A jump's, a stop's and a seek-mode draw's seek has a
// verdict of its own; a live fallback's or the watchdog's has none. A later
// seek that shows its frame ends the failure, with no draw.

let frames: Frames;
let warnings: string[];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
      'performance',
    ],
  });
  frames = new Frames();
  frames.install();
  warnings = [];
  vi.spyOn(console, 'warn').mockImplementation((m: unknown) => {
    warnings.push(String(m));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FPS = 25;
/** A seek's target for frame `f` (s). */
const centre = (f: number) => (f + 0.5) / FPS;

/** Runs `ms` of fake time with an animation frame every 16 ms. */
async function run(ms: number): Promise<void> {
  for (let done = 0; done < ms; done += 16) {
    await vi.advanceTimersByTimeAsync(16);
    frames.frame();
    await settle();
  }
}

/** Whether the promise has settled, and how. */
async function state(p: Promise<unknown>): Promise<unknown> {
  const pending = Symbol('pending');
  const v = await Promise.race([p, settle().then(() => pending)]);
  return v === pending ? 'pending' : v;
}

/** A target with `timeoutMs` 100, and records drawn on it by hand. */
class Rig {
  readonly el = new FakeMedia();
  readonly media: Media;
  /** The last record's value and time (ms). */
  value = 0;
  time = 0;

  constructor() {
    this.el.muted = true;
    this.media = createMedia(this.el as unknown as HTMLMediaElement, {
      frameRate: FPS,
      timeoutMs: 100,
    });
  }

  /** A target whose initial seek is done and off the log. */
  static async loaded(): Promise<Rig> {
    const rig = new Rig();
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(0)]);
    rig.el.seeks.length = 0;
    return rig;
  }

  /** A target whose clip plays, started by 1× records. */
  static async playing(): Promise<Rig> {
    const rig = await Rig.loaded();
    await rig.draw(0, 0);
    await rig.records(1, 3);
    expect(rig.el.paused).toBe(false);
    expect(await state(rig.verdict())).toBe(undefined);
    return rig;
  }

  /** A playing clip taken into the fallback by records at 2×. */
  static async fallback(): Promise<Rig> {
    const rig = await Rig.playing();
    await rig.records(2, 5);
    rig.expectFallback();
    return rig;
  }

  expectFallback(): void {
    expect(warnings.join('\n')).toMatch(/seeks each frame/);
    expect(this.el.paused).toBe(true);
  }

  verdict(): Promise<unknown> {
    return (this.el as unknown as { [drawVerdict](): Promise<unknown> })[
      drawVerdict
    ]();
  }

  /** The failure outstanding, the same by `media.failure` and the element. */
  failure(): Error | undefined {
    const failure = this.media.failure;
    expect((this.el as unknown as Record<symbol, unknown>)[drawFailure]).toBe(
      failure
    );
    return failure;
  }

  /**
   * A record, acted on; a capture before and after gives one promise (unless
   * it starts a play the element refuses, which is published at once).
   */
  async draw(value: number, time: number, realTime = true): Promise<void> {
    this.value = value;
    this.time = time;
    this.#idle = 0;
    this.media.time = value;
    (this.media as unknown as { [drawTarget](i: unknown): void })[drawTarget]({
      time,
      realTime,
    });
    const before = this.verdict();
    const refused = /refused/.test(this.failure()?.message ?? '');
    await settle();
    if (this.el.refusePlay && !refused) return;
    expect(this.verdict()).toBe(before);
  }

  /** Time passed with no record: the next record's interval includes it. */
  #idle = 0;

  async idle(ms: number): Promise<void> {
    await run(ms);
    this.#idle += ms;
  }

  /** `count` records, 16 ms apart, moving the clip at `rate`. */
  async records(
    rate: number,
    count: number,
    each: () => void = () => {}
  ): Promise<void> {
    for (let i = 0; i < count; i++) {
      await this.idle(16);
      const dt = this.#idle;
      await this.draw(this.value + dt * rate, this.time + dt);
      each();
    }
  }

  /**
   * One more fallback record at `rate`, once no seek runs: its seek is sent
   * and takes `ms` to reach seeked; those after it take 10 ms.
   */
  async slowSeek(rate: number, ms: number): Promise<void> {
    await this.idle(208);
    const sent = this.el.seeks.length;
    this.el.seekMs = ms;
    await this.records(rate, 1);
    await this.idle(16);
    expect(this.el.seeks.length).toBe(sent + 1);
    this.el.seekMs = 10;
  }

  /** From a play, a jump to 8000 ms whose seek is sent and takes `ms`. */
  async jump(ms: number): Promise<void> {
    const play = this.verdict();
    this.el.seekMs = ms;
    await this.idle(16);
    await this.draw(8000, this.time + 16);
    expect(this.verdict()).not.toBe(play);
    await this.idle(48);
    expect(this.el.seeks).toEqual([centre(200)]);
    this.el.seekMs = 10;
  }
}

const LATE = /did not reach seeked within 100 ms/;

describe('a live seek with no verdict of its own that times out', () => {
  test("the fallback: the play's verdict stays, and media.failure has the timeout until the next record", async () => {
    const rig = await Rig.fallback();
    const play = rig.verdict();
    await rig.slowSeek(2, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(play);
    await rig.records(2, 1);
    expect(rig.failure()).toBe(undefined);
    const sent = rig.el.seeks.length;
    await rig.records(2, 30, () => {
      expect(rig.verdict()).toBe(play);
      expect(rig.failure()).toBe(undefined);
    });
    expect(rig.el.seeks.length).toBeGreaterThan(sent);
    expect(await state(play)).toBe(undefined);
    rig.media.dispose();
  });

  test("the watchdog: the play's verdict stays, and a later 1× plays again", async () => {
    const rig = await Rig.playing();
    const play = rig.verdict();
    rig.el.seekMs = 150;
    // The writer stops: the watchdog pauses the clip and seeks.
    for (let i = 0; i < 20 && rig.el.seeks.length === 0; i++) {
      await rig.idle(16);
    }
    expect(rig.el.paused).toBe(true);
    expect(rig.el.seeks.length).toBe(1);
    rig.el.seekMs = 10;
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(play);
    expect(await state(play)).toBe(undefined);
    await rig.records(1, 30);
    expect(rig.el.plays).toBe(2);
    expect(rig.failure()).toBe(undefined);
    expect(await state(rig.verdict())).toBe(undefined);
    rig.media.dispose();
  });

  test("after a refused play(): the refusal's verdict stays, and the next record shows the refusal again", async () => {
    const rig = await Rig.loaded();
    rig.el.refusePlay = true;
    await rig.draw(0, 0);
    await rig.records(1, 5);
    const refusal = rig.verdict();
    const refused = rig.failure();
    expect(refused?.message).toMatch(/play\(\) was refused/);
    expect(await state(refusal)).toBe(refused);
    await rig.slowSeek(1, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(refusal);
    await rig.records(1, 30, () => {
      expect(rig.verdict()).toBe(refusal);
      expect(rig.failure()).toBe(refused);
    });
    rig.media.dispose();
  });

  test("a fallback that starts during a jump's seek shares the jump's verdict, and keeps it when a later seek times out", async () => {
    const rig = await Rig.playing();
    await rig.jump(90);
    const jump = rig.verdict();
    await rig.records(2, 3, () => expect(rig.verdict()).toBe(jump));
    rig.expectFallback();
    expect(await state(jump)).toBe('pending');
    await rig.records(2, 10, () => expect(rig.verdict()).toBe(jump));
    expect(await state(jump)).toBe(undefined);
    await rig.slowSeek(2, 150);
    await rig.idle(112);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(rig.verdict()).toBe(jump);
    rig.media.dispose();
  });

  test("a stop that takes over the fallback's seek reports its timeout", async () => {
    const rig = await Rig.fallback();
    const play = rig.verdict();
    await rig.slowSeek(2, 150);
    const sent = rig.el.seeks.length;
    await rig.records(0, 1);
    const stop = rig.verdict();
    expect(stop).not.toBe(play);
    expect(await state(stop)).toBe('pending');
    await rig.idle(112);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    expect(await state(stop)).toBe(failure);
    expect(rig.verdict()).toBe(stop);
    // One native seek served both.
    expect(rig.el.seeks.length).toBe(sent);
    expect(await state(play)).toBe(undefined);
    rig.media.dispose();
  });
});

test.each([
  ['draws off real time', false],
  ['live jumps', true],
])(
  "two %s: the first one's seek times out, and the verdict stays the second's",
  async (_, realTime) => {
    const rig = await Rig.loaded();
    if (realTime) await rig.records(0, 1);
    await run(16);
    rig.el.seekMs = 150;
    await rig.draw(4000, 32, realTime);
    const first = rig.verdict();
    await run(48);
    rig.el.seekMs = 10;
    await rig.draw(8000, 80, realTime);
    const second = rig.verdict();
    expect(second).not.toBe(first);
    await run(64);
    expect(String(await state(first))).toMatch(LATE);
    expect(rig.failure()).toBe(await first);
    expect(rig.verdict()).toBe(second);
    expect(await state(second)).toBe('pending');
    await run(300);
    expect(await state(second)).toBe(undefined);
    expect(rig.verdict()).toBe(second);
    expect(rig.el.seeks.at(-1)).toBe(centre(200));
    rig.media.dispose();
  }
);

// Kept as it is (taktful#1 item 326): the fallback's seeks have no verdict to
// put in place of a failed one.
describe("a failed seek's own verdict stands through the fallback that follows", () => {
  test("a jump's, over a cut too, until a stop", async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    await rig.records(2, 40, () => expect(rig.verdict()).toBe(jump));
    rig.expectFallback();
    expect(String(await state(jump))).toMatch(LATE);
    // The clip has recovered: later frames show, and nothing is outstanding.
    expect(rig.el.seeks.length).toBeGreaterThan(5);
    expect(rig.failure()).toBe(undefined);
    // A cut during the fallback is one more fallback seek, not a jump.
    await rig.draw(rig.value + 5000, rig.time + 16);
    await rig.records(2, 10);
    expect(rig.el.seeks.at(-1)).toBeGreaterThan(13);
    expect(rig.verdict()).toBe(jump);
    // The timeline stops.
    await rig.records(0, 1);
    const stop = rig.verdict();
    expect(stop).not.toBe(jump);
    await rig.idle(200);
    expect(await state(stop)).toBe(undefined);
    expect(rig.verdict()).toBe(stop);
    rig.media.dispose();
  });

  test("a draw's off real time, until the clip plays", async () => {
    const rig = await Rig.loaded();
    rig.el.seekMs = 150;
    await rig.draw(4000, 0, false);
    const own = rig.verdict();
    await run(208);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(await state(own)).toBe(rig.failure());
    rig.el.seekMs = 10;
    await rig.records(2, 30, () => expect(rig.verdict()).toBe(own));
    rig.expectFallback();
    expect(rig.el.seeks.length).toBeGreaterThan(5);
    expect(rig.failure()).toBe(undefined);
    await rig.records(1, 20);
    expect(rig.el.paused).toBe(false);
    expect(rig.verdict()).not.toBe(own);
    expect(await state(rig.verdict())).toBe(undefined);
    rig.media.dispose();
  });
});

describe('a later seek that shows its frame ends the failure, with no draw after it', () => {
  test.each([
    ['draws off real time', false],
    ['live jumps', true],
  ])('two %s: the second one was queued', async (_, realTime) => {
    const rig = await Rig.loaded();
    if (realTime) await rig.records(0, 1);
    await run(16);
    rig.el.seekMs = 150;
    await rig.draw(4000, 32, realTime);
    const first = rig.verdict();
    await run(48);
    rig.el.seekMs = 10;
    await rig.draw(8000, 80, realTime);
    const second = rig.verdict();
    await run(64);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    await run(300);
    expect(rig.el.seeks).toEqual([centre(100), centre(200)]);
    expect(rig.failure()).toBe(undefined);
    // The first capture keeps its error.
    expect(await state(first)).toBe(failure);
    expect(rig.verdict()).toBe(second);
    expect(await state(second)).toBe(undefined);
    rig.media.dispose();
  });

  test("a stop queued behind the fallback's stuck seek", async () => {
    const rig = await Rig.fallback();
    await rig.slowSeek(2, 150);
    const sent = rig.el.seeks.length;
    await rig.records(2, 2);
    await rig.records(0, 1);
    const stop = rig.verdict();
    await rig.idle(64);
    expect(rig.failure()?.message).toMatch(LATE);
    expect(await state(stop)).toBe('pending');
    await rig.idle(300);
    expect(rig.el.seeks.length).toBe(sent + 1);
    expect(rig.el.seeks.at(-1)).not.toBe(rig.el.seeks.at(-2));
    expect(rig.failure()).toBe(undefined);
    expect(rig.verdict()).toBe(stop);
    expect(await state(stop)).toBe(undefined);
    rig.media.dispose();
  });

  test('a refused play() that still stands shows again', async () => {
    const rig = await Rig.loaded();
    rig.el.refusePlay = true;
    await rig.draw(0, 0);
    await rig.records(1, 5);
    const refusal = rig.verdict();
    const refused = rig.failure();
    expect(refused?.message).toMatch(/play\(\) was refused/);
    await rig.slowSeek(1, 150);
    const sent = rig.el.seeks.length;
    await rig.records(1, 4);
    expect(rig.failure()).toBe(refused);
    await rig.idle(48);
    expect(rig.failure()?.message).toMatch(LATE);
    await rig.idle(300);
    expect(rig.el.seeks.length).toBe(sent + 1);
    expect(rig.failure()).toBe(refused);
    expect(rig.verdict()).toBe(refusal);
    expect(await state(refusal)).toBe(refused);
    rig.media.dispose();
  });

  test.each([
    ['off real time', false],
    ['live', true],
  ])(
    "no data in time for a draw %s, then the late data's initial seek",
    async (_, realTime) => {
      const rig = new Rig();
      await rig.draw(1000, 0, realTime);
      const first = rig.verdict();
      await run(112);
      const failure = rig.failure();
      expect(failure?.message).toMatch(/no data \(loadeddata\) within 100 ms/);
      expect(rig.el.seeks).toEqual([]);
      rig.el.load({ duration: 40 });
      await run(300);
      expect(rig.el.seeks).toEqual([centre(25)]);
      expect(rig.failure()).toBe(undefined);
      expect(await state(first)).toBe(failure);
      rig.media.dispose();
    }
  );

  test("an element error, then a new source: the target's own seek", async () => {
    const rig = await Rig.loaded();
    await rig.draw(1000, 0, false);
    await run(200);
    expect(rig.failure()).toBe(undefined);
    rig.el.fail('decode');
    await settle();
    const failure = rig.failure();
    expect(failure?.message).toMatch(/the element failed: decode/);
    rig.el.error = null;
    rig.el.empty();
    rig.el.load({ duration: 40 });
    await run(300);
    expect(rig.el.seeks).toEqual([centre(25), centre(25)]);
    expect(rig.failure()).toBe(undefined);
    rig.media.dispose();
  });

  // Kept as it is (taktful#1 item 326).
  test("a failed jump's verdict stays when the fallback seek queued behind it shows", async () => {
    const rig = await Rig.playing();
    await rig.jump(150);
    const jump = rig.verdict();
    await rig.records(2, 4);
    rig.expectFallback();
    expect(rig.failure()).toBe(undefined);
    await rig.idle(32);
    const failure = rig.failure();
    expect(failure?.message).toMatch(LATE);
    await rig.idle(300);
    expect(rig.el.seeks.length).toBe(2);
    expect(rig.failure()).toBe(undefined);
    expect(rig.verdict()).toBe(jump);
    expect(await state(jump)).toBe(failure);
    rig.media.dispose();
  });
});

describe('each wait for data gets the full timeoutMs', () => {
  const NO_DATA = /no data \(loadeddata\) within 100 ms/;

  /** The standing verdict is pending 96 ms from now, and has failed at 112. */
  async function expectFullWait(rig: Rig): Promise<void> {
    const own = rig.verdict();
    await run(96);
    expect(await state(own)).toBe('pending');
    expect(rig.failure()).toBe(undefined);
    await run(16);
    expect(String(await state(own))).toMatch(NO_DATA);
    expect(rig.failure()).toBe(await own);
    rig.media.dispose();
  }

  test('a draw after two source changes 80 ms apart', async () => {
    const rig = await Rig.loaded();
    rig.el.empty();
    await run(80);
    rig.el.empty();
    await rig.draw(1000, 0, false);
    await expectFullWait(rig);
  });

  test('a source change while a draw waits for the first data', async () => {
    const rig = new Rig();
    await rig.draw(1000, 0, false);
    await run(80);
    rig.el.empty();
    await expectFullWait(rig);
  });

  test("a draw after a page's seek that lost a new source's frame again", async () => {
    const rig = await Rig.loaded();
    rig.el.empty();
    await run(16);
    rig.el.load({ duration: 40, data: false });
    await run(64);
    rig.el.pageSeek(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.failure()?.message).toMatch(/was lost twice/);
    await rig.draw(1000, 0, false);
    await expectFullWait(rig);
  });

  test("one more draw doesn't extend the wait", async () => {
    const rig = new Rig();
    await rig.draw(1000, 0, false);
    const first = rig.verdict();
    await run(64);
    await rig.draw(2000, 64, false);
    expect(rig.verdict()).toBe(first);
    await run(32);
    expect(await state(first)).toBe('pending');
    await run(16);
    expect(String(await state(first))).toMatch(NO_DATA);
    rig.media.dispose();
  });
});
