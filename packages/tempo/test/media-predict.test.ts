import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  drawTarget,
  drawVerdict,
  repeat,
  speed,
  type Player,
} from '../src/index.ts';
import { createMedia, mediaTime, type Media } from '../src/media.ts';
import { Follower, type FollowPort } from '../src/media-follow.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';

// Captures and predictions (§6): a capture before a record acts is the
// promise a capture after it gives, captures change nothing, predict()
// leaves the follower as it was, and a reserved seek settles with the work
// that takes it. On the fake element, through a native loop's wraps.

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
  vi.spyOn(console, 'warn').mockImplementation(
    (m: unknown) => void warnings.push(String(m))
  );
  vi.stubGlobal('reportError', () => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const verdict = (el: FakeMedia): Promise<unknown> => (el as any)[drawVerdict]();
async function state(p: Promise<unknown>) {
  const pending = Symbol('pending');
  const v = await Promise.race([p, settle().then(() => pending)]);
  return v === pending ? 'pending' : v instanceof Error ? v.message : v;
}

interface L {
  el: FakeMedia;
  media: Media;
  player: Player;
  rates: number[];
  run(ms: number): Promise<void>;
  caps: Promise<unknown>[];
}

async function looping(o: {
  wrap?: FakeMedia['nativeWrap'];
  capture: boolean;
  sync?: 'auto' | 'catch-up' | 'none';
  stallEvery?: number;
}): Promise<L> {
  const el = new FakeMedia();
  el.loop = true;
  el.muted = true;
  el.nativeWrap = o.wrap;
  el.load({ duration: 2 });
  await vi.advanceTimersByTimeAsync(0);
  const media = createMedia(el as unknown as HTMLMediaElement, {
    frameRate: 25,
    frames: 50,
    ...(o.sync ? { sync: o.sync } : {}),
  });
  const caps: Promise<unknown>[] = [];
  if (o.capture) {
    const orig = (media as any)[drawTarget].bind(media);
    (media as any)[drawTarget] = (info: unknown) => {
      orig(info);
      caps.push(verdict(el));
    };
  }
  const rates: number[] = [];
  const rate = Object.getOwnPropertyDescriptor(
    FakeMedia.prototype,
    'playbackRate'
  )!;
  Object.defineProperty(el, 'playbackRate', {
    get: () => rate.get!.call(el),
    set: (r: number) => {
      rates.push(r);
      rate.set!.call(el, r);
    },
  });
  const clock = new FakeClock();
  clock.t = Date.now();
  const player = createPlayer({ clock });
  let n = 0;
  const run = async (ms: number) => {
    for (let done = 0; done < ms; done += 16) {
      await vi.advanceTimersByTimeAsync(16);
      if (o.stallEvery && ++n % o.stallEvery === 0) el.stall(30);
      el.checkWrap();
      clock.advance(Date.now());
      await settle();
      clock.tick(Date.now());
      await settle();
      frames.frame();
      await settle();
    }
  };
  await run(300);
  el.seeks.length = 0;
  return { el, media, player, rates, run, caps };
}

const scenarios = [
  'early',
  'earlyNone',
  'loss',
  'lossNone',
  'stall',
  'fallback',
];

async function scenario(name: string, capture: boolean) {
  const cfg: Record<string, Parameters<typeof looping>[0]> = {
    early: { wrap: { early: 100 }, capture },
    earlyNone: { wrap: { early: 100 }, capture, sync: 'none' },
    loss: { wrap: { loss: 120 }, capture },
    lossNone: { wrap: { loss: 120 }, capture, sync: 'none' },
    stall: { wrap: { loss: 60 }, capture, stallEvery: 5 },
    fallback: { wrap: {}, capture },
  };
  const l = await looping(cfg[name]!);
  if (name === 'fallback') {
    const pb = l.player.play(speed(mediaTime(l.media), 2));
    await l.run(600);
    pb.cancel();
    await l.run(200);
    l.player.play(repeat(mediaTime(l.media), { iterations: 3 }));
  } else {
    l.player.play(repeat(mediaTime(l.media), { iterations: 5 }));
  }
  await l.run(9000);
  const out = {
    seeks: l.el.seeks.map((s) => Math.round(s * 1000)),
    rates: l.rates,
    plays: l.el.plays,
    pauses: l.el.pauses,
    wraps: l.el.wraps,
    warnings: warnings.length,
    failure: l.media.failure?.message,
  };
  const pending: number[] = [];
  for (let i = 0; i < l.caps.length; i++) {
    if ((await state(l.caps[i]!)) === 'pending') pending.push(i);
  }
  l.media.dispose();
  return { out, captures: l.caps.length, pending };
}

for (const name of scenarios) {
  test(`${name}: captures after each draw change nothing, and every one settles`, async () => {
    const plain = await scenario(name, false);
    warnings.length = 0;
    const caught = await scenario(name, true);
    expect(caught.out).toEqual(plain.out);
    expect(caught.pending).toEqual([]);
    // An early wrap is held back, or a jump where no correction is allowed.
    if (name === 'early') {
      expect(plain.out.rates).toContain(0.75);
      expect(plain.out.seeks).toEqual([]);
    }
    if (name === 'earlyNone') {
      expect(plain.out.rates).toEqual([]);
      expect(plain.out.seeks.length).toBeGreaterThan(1);
    }
  });
}

/** The follower's port of media-follow.test.ts: 50 fps, a 2000 ms loop. */
function follower(catchUp = true) {
  const log = {
    plays: 0,
    pauses: 0,
    seeks: [] as number[],
    warns: [] as string[],
    rates: [] as number[],
  };
  const state = { pos: 0 };
  const port: FollowPort = {
    frameMs: 20,
    loopMs: () => 2000,
    frameOf: (v) => Math.floor((((v % 2000) + 2000) % 2000) / 20 + 1e-6),
    position: () => state.pos,
    atEnd: () => false,
    endMs: () => undefined,
    silent: () => true,
    toJudge: () => false,
    pendingSeek: () => undefined,
    correctionAllowed: () => catchUp,
    pause: () => void log.pauses++,
    play: () => void log.plays++,
    seek: (f) => {
      log.seeks.push(f);
      state.pos = (f + 0.5) * 20;
    },
    rate: (r) => void log.rates.push(r),
    warn: (m) => void log.warns.push(m),
  };
  const f = new Follower(port);
  f.record(0, 0);
  state.pos = 20;
  f.record(20, 20);
  return { f, log, state };
}

test("a judged wrap on the catch-up's one-second check: left to the catch-up first, then the check gives it up, and the play goes on", () => {
  const { f, log: l, state } = follower(true);
  // 60 ms behind at t = 40: the catch-up starts.
  state.pos = 40 - 60;
  f.record(40, 40);
  // It hardly closes (a stalling decoder): 55 ms behind through the second.
  for (let t = 60; t < 1040; t += 20) {
    state.pos = t - 55;
    f.record(t, t);
  }
  // 10 ms closer at the first check: it warns, and the next second starts.
  state.pos = 1040 - 50;
  f.record(1040, 1040);
  const slow =
    'media: the clip came no more than 20 ms closer to the timeline (50 ms) through a second at 1.25×; it stays at 1.25×, but the browser may ignore the rate, or only just keep up';
  expect(l.warns).toEqual([slow]);
  expect(l.rates).toEqual([1.25]);
  for (let t = 1060; t < 2040; t += 20) {
    state.pos = t - 50;
    f.record(t, t);
  }
  // A wrap lost 8 ms: 58 behind at the record that judges it, the check's record.
  state.pos = 2040 - 2000 - 58 + 2000;
  f.record(2040, 2040, true);
  // Judged first: 58 ms behind, a catch-up running and not given up, so
  // left to it (no seek). Then the catch-up's own check: further behind
  // after a second, so back to 1×, and the play goes on.
  expect(l.seeks).toEqual([]);
  expect(l.warns).toEqual([
    slow,
    'media: the clip fell further behind (58 ms) through a second at 1.25×; it plays at 1×, and may be corrected again after 10 s, then after twice as long each time that fails',
  ]);
  expect(l.rates.at(-1)).toBe(1);
  expect(f.mode).toBe('playing');
});

test('predict() leaves nothing behind across a fallback entry, a hold-back, a give-up and a judgement', () => {
  const { f, log: l, state } = follower(true);
  const snap = () => JSON.stringify({ mode: f.mode, fb: f.inFallback, l });
  // predict at every record; compare with a twin follower without predicts.
  const twin = follower(true);
  const steps: [number, number, number, boolean][] = [];
  for (let t = 40; t < 3000; t += 20) {
    const v = t < 600 ? t : t < 900 ? 600 + (t - 600) * 2 : 1200 + (t - 900);
    // Behind, ahead (60 ms read 10 ms late), then behind at a wrap.
    const by = t < 300 ? -70 : t < 600 ? 60 : -70;
    const pos = t < 1500 ? v + by : (((v - 300) % 2000) + 2000) % 2000;
    steps.push([v, t, pos, t === 1520]);
  }
  for (const [v, t, pos, judge] of steps) {
    state.pos = pos;
    twin.state.pos = pos;
    const now = () => t + 10;
    const before = snap();
    f.predict(v, t, (x) => x, judge, now);
    f.predict(v, t, (x) => x, !judge, now);
    expect(snap()).toBe(before);
    f.record(v, t, judge, now);
    twin.f.record(v, t, judge, now);
    state.pos = twin.state.pos;
  }
  expect(l.rates).toContain(1.25);
  expect(l.rates).toContain(0.75);
  expect(JSON.stringify(l)).toBe(JSON.stringify(twin.log));
});

test('predict() counts nothing towards a hold-back: many before one real record leave it the first of two', () => {
  const { f, log: l, state } = follower(true);
  const now = (t: number) => () => t;
  state.pos = 40 + 60;
  for (let i = 0; i < 5; i++) f.predict(40, 40, (x) => x, false, now(40));
  f.record(40, 40, false, now(40));
  expect(l.rates).toEqual([]);
  state.pos = 60 + 60;
  for (let i = 0; i < 5; i++) f.predict(60, 60, (x) => x, false, now(60));
  expect(l.rates).toEqual([]);
  f.record(60, 60, false, now(60));
  expect(l.rates).toEqual([0.75]);
});

const FPS = 25;
const centre = (f: number) => (f + 0.5) / FPS;
async function runFrames(ms: number, every = 16) {
  for (let d = 0; d < ms; d += every) {
    await vi.advanceTimersByTimeAsync(Math.min(every, ms - d));
    frames.frame();
    await settle();
  }
}
function drawSeek(media: Media, time: number) {
  media.time = time;
  (media as any)[drawTarget]({ time: 0, realTime: false });
}

test('a reserved seek the record did not need, its replacement on the running seek: it waits for that seek', async () => {
  const el = new FakeMedia();
  el.seekMs = 100;
  el.load({ duration: 4 });
  await vi.advanceTimersByTimeAsync(0);
  const media = createMedia(el as unknown as HTMLMediaElement, {
    frameRate: FPS,
  });
  await runFrames(300);
  el.seeks.length = 0;
  drawSeek(media, 400); // frame 10
  await settle();
  for (let i = 0; i < 20 && el.seeks.length === 0; i++) await runFrames(16);
  const sentAt = [...el.seeks];
  drawSeek(media, 800); // frame 20: a capture reserves new work
  const p = verdict(el);
  drawSeek(media, 400); // back to the running seek's frame, same task
  await settle();
  const right = await state(p);
  const after = verdict(el);
  await runFrames(400);
  expect(sentAt).toEqual([centre(10)]);
  expect(right).toBe('pending');
  // A capture of the replacement gives the running seek's own promise.
  expect(await state(after)).toBe(undefined);
  expect(await state(p)).toBe(undefined);
  expect(el.seeks).toEqual([centre(10)]);
  media.dispose();
});

for (const name of scenarios) {
  test(`${name}: a capture before each record acts is the promise a capture after it gives`, async () => {
    const cfg: Record<string, Parameters<typeof looping>[0]> = {
      early: { wrap: { early: 100 }, capture: false },
      earlyNone: { wrap: { early: 100 }, capture: false, sync: 'none' },
      loss: { wrap: { loss: 120 }, capture: false },
      lossNone: { wrap: { loss: 120 }, capture: false, sync: 'none' },
      stall: { wrap: { loss: 60 }, capture: false, stallEvery: 5 },
      fallback: { wrap: {}, capture: false },
    };
    const l = await looping(cfg[name]!);
    // A capture before each record acts, and one after it: the same promise,
    // unless a seek started in between (another draw replaced the record).
    const mism: unknown[] = [];
    const orig = (l.media as any)[drawTarget].bind(l.media);
    (l.media as any)[drawTarget] = (info: { time: number }) => {
      orig(info);
      const before = verdict(l.el);
      const seeks = l.el.seeks.length;
      queueMicrotask(() => {
        const after = verdict(l.el);
        if (after !== before && seeks === l.el.seeks.length) {
          mism.push({ t: Math.round(info.time), seeks });
        }
      });
    };
    if (name === 'fallback') {
      const pb = l.player.play(speed(mediaTime(l.media), 2));
      await l.run(600);
      pb.cancel();
      await l.run(200);
      l.player.play(repeat(mediaTime(l.media), { iterations: 3 }));
    } else {
      l.player.play(repeat(mediaTime(l.media), { iterations: 5 }));
    }
    await l.run(9000);
    l.media.dispose();
    expect(mism).toEqual([]);
  });
}

test('within two frames ahead of the line (between one and two): nothing; past them with no correction allowed, a jump', () => {
  const { f, log: l, state } = follower(false);
  state.pos = 1000 + 30;
  f.record(1000, 1000, true);
  expect(l.seeks).toEqual([]);
  expect(f.mode).toBe('playing');
  state.pos = 1020 + 41;
  f.record(1020, 1020, true);
  expect(l.seeks).toEqual([51]);
});

test('a judged wrap within two frames starts or ends no catch-up on its record; the next record’s own check does', () => {
  const { f, log: l, state } = follower(true);
  // 90 ms behind: the catch-up starts.
  state.pos = 40 - 90;
  f.record(40, 40);
  expect(l.rates).toEqual([1.25]);
  // A wrap lands the clip 10 ms behind, judged on this record: nothing.
  state.pos = 60 - 10;
  f.record(60, 60, true);
  expect(l.rates).toEqual([1.25]);
  // The next record's check: within a frame, back to 1×.
  state.pos = 80 - 10;
  f.record(80, 80);
  expect(l.rates).toEqual([1.25, 1]);
});

describe('the page changes the element between a capture and its record: the verdict captured is the record’s', () => {
  /** A target at 50 fps on a clip of 3 s, with no `frames`, drawn by hand. */
  async function byHand(o: { loop?: boolean } = {}) {
    const el = new FakeMedia();
    el.loop = o.loop ?? false;
    el.muted = true;
    el.load({ duration: 3 });
    await vi.advanceTimersByTimeAsync(0);
    const media = createMedia(el as unknown as HTMLMediaElement, {
      frameRate: 50,
      sync: 'none',
    });
    const wait = async (ms: number) => {
      for (let done = 0; done < ms; done += 16) {
        await vi.advanceTimersByTimeAsync(16);
        frames.frame();
        await settle();
      }
    };
    const put = (v: number, time: number, info: object = {}) => {
      media.time = v;
      (media as any)[drawTarget]({ time, realTime: true, ...info });
    };
    /** A draw, a capture, `change`, and the record: the capture's verdict. */
    const draw = async (
      v: number,
      time: number,
      change: () => void = () => {},
      info: object = {}
    ) => {
      put(v, time, info);
      const captured = verdict(el);
      change();
      await settle();
      expect(verdict(el)).toBe(captured);
      return { captured };
    };
    await wait(300);
    el.seeks.length = 0;
    return { el, media, wait, put, draw };
  }

  const changes: [string, (el: FakeMedia) => void][] = [
    ['`loop` taken off', (el) => (el.loop = false)],
    ['another duration', (el) => (el.duration = 2.2)],
  ];

  // 3500 is frame 25 on the loop of 3 s.
  test.each(changes)('%s: a draw off real time', async (_, change) => {
    const r = await byHand({ loop: true });
    const off = { realTime: false };
    await r.draw(500, 0, undefined, off);
    await r.wait(300);
    expect(r.el.seeks).toEqual([0.51]);
    await r.draw(3500, 0, () => change(r.el), off);
    await r.wait(300);
    expect(r.el.seeks).toEqual([0.51]);
    // The next draw goes by the element as it is.
    await r.draw(3500, 0, undefined, off);
    await r.wait(300);
    expect(r.el.seeks).toHaveLength(2);
  });

  test.each(
    changes.flatMap(([name, change]) => [
      { name, change, stop: 'a stop', info: {} },
      { name, change, stop: 'an unbound turn’s stop', info: { unbound: true } },
    ])
  )('$name: $stop', async ({ change, info }) => {
    const r = await byHand({ loop: true });
    await r.draw(3500, 0);
    await r.wait(300);
    expect(r.el.seeks).toEqual([0.51]);
    await r.draw(3500, 300, () => change(r.el), info);
    await r.wait(300);
    expect(r.el.seeks).toEqual([0.51]);
  });

  test('a clip at rest sought by the page: the play captured starts', async () => {
    const r = await byHand();
    await r.draw(0, 0);
    await r.draw(16, 16, () => (r.el.currentTime = 2));
    expect(r.el.plays).toBe(1);
  });

  test('a clip the page plays, as the fallback ends on the frame shown: the play is captured', async () => {
    const r = await byHand();
    let v = 2980;
    let t = 0;
    const by = async (dv: number) => r.draw((v += dv), (t += 16));
    await by(0);
    // Past the end each value shows the last frame.
    for (let i = 0; i < 3; i++) await by(32);
    await r.wait(300);
    expect(r.el.paused).toBe(true);
    void r.el.play();
    await by(16);
    await by(16);
    const shown = verdict(r.el);
    const { captured } = await by(16);
    expect(captured).not.toBe(shown);
  });
});
