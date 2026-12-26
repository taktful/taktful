import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMedia, type Media } from '../src/media.ts';
import { Follower, type FollowPort } from '../src/media-follow.ts';
import { drawTarget, drawVerdict } from '../src/keys.ts';
import { FakeMedia, Frames, settle } from './support/fake-media.ts';
// Boundaries of the loop judgement, the reservations and predict() (§6,
// §7): each case reaches a branch a fault would change.

let frames: Frames;
const targets: Media[] = [];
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
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  targets.splice(0).forEach((m) => m.dispose());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function run(ms: number) {
  for (let t = 0; t < ms; t += 16) {
    await vi.advanceTimersByTimeAsync(Math.min(16, ms - t));
    frames.frame();
    await settle();
  }
}
function draw(m: Media, v: number, t = 0, realTime = true) {
  m.time = v;
  (m as any)[drawTarget]({ time: t, realTime });
}
function cap(e: FakeMedia): Promise<any> {
  return (e as any)[drawVerdict]();
}
async function result(p: Promise<any>) {
  let v: any = 'pending';
  void p.then((x) => (v = x));
  await settle();
  return v;
}
async function loaded(loop = true) {
  const e = new FakeMedia();
  e.muted = true;
  e.loop = loop;
  e.load({ duration: 4 });
  const m = createMedia(e as any, {
    frameRate: 25,
    timeoutMs: 150,
    renderTimeoutMs: 150,
  });
  targets.push(m);
  await run(300);
  e.seeks.length = 0;
  return { e, m };
}
async function play() {
  const a = await loaded();
  draw(a.m, 0, 0);
  await settle();
  await run(16);
  draw(a.m, 16, 16);
  await settle();
  return a;
}

test('repeated predictions are inert and agree with actual actions across 3000 classifier records', () => {
  const make = () => {
    const s = {
      pos: 20,
      pending: undefined as number | undefined,
      allowed: true,
    };
    const log: any[] = [];
    const port: FollowPort = {
      frameMs: 40,
      loopMs: () => 4000,
      frameOf: (v) => Math.floor((((v % 4000) + 4000) % 4000) / 40),
      position: () => s.pos,
      atEnd: () => false,
      endMs: () => undefined,
      silent: () => true,
      toJudge: () => false,
      pendingSeek: () => s.pending,
      correctionAllowed: () => s.allowed,
      pause: () => log.push(['pause']),
      play: () => log.push(['play']),
      seek: (frame, kind) => {
        log.push(['seek', frame, kind]);
        s.pending = frame;
      },
      rate: (r) => log.push(['rate', r]),
      warn: (m) => log.push(['warn', m]),
    };
    return { s, log, f: new Follower(port) };
  };
  const a = make(),
    b = make();
  let seed = 51,
    t = 0,
    v = 0;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let i = 0; i < 3000; i++) {
    const dt = [16, 16, 16, 0.5, -2][rnd() % 5]!;
    t += dt;
    v += [16, 16, 32, 0, -16, 500][rnd() % 6]!;
    const pos = (((v + (rnd() % 601) - 300) % 4000) + 4000) % 4000;
    for (const x of [a, b]) {
      x.s.pos = pos;
      x.s.allowed = i % 13 !== 0;
      if (i % 7 === 0) x.s.pending = undefined;
    }
    const k = rnd() % 73;
    for (const x of [a, b]) {
      if (k === 0) x.f.watchdog();
      if (k === 1) x.f.reset();
      if (k === 2) x.f.seekFailed();
      if (k === 3) x.f.seekConfirmed();
      if (k === 4) x.f.playRefused();
      if (k === 5) x.f.volumeChanged();
      if (k === 6) x.f.interrupted();
      x.log.length = 0;
    }
    const judge = i % 5 === 0;
    const pre = {
      mode: a.f.mode,
      fb: a.f.inFallback,
      pending: a.s.pending,
      pos: a.s.pos,
    };
    const predicted = a.f.predict(v, t, (f) => f, judge);
    expect(a.f.predict(v, t, (f) => f, judge)).toEqual(predicted);
    expect(a.log).toEqual([]);
    expect({
      mode: a.f.mode,
      fb: a.f.inFallback,
      pending: a.s.pending,
      pos: a.s.pos,
    }).toEqual(pre);
    a.f.record(v, t, judge);
    b.f.record(v, t, judge);
    expect(a.log).toEqual(b.log);
    expect(a.f.mode).toBe(b.f.mode);
    expect(a.f.inFallback).toBe(b.f.inFallback);
    expect(predicted).toEqual(
      a.log
        .filter((x) => x[0] === 'play' || x[0] === 'seek')
        .map((x) =>
          x[0] === 'play'
            ? { kind: 'play' }
            : { kind: 'seek', frame: x[1], seek: x[2] }
        )
    );
  }
});

test('800 pre-act captures retain identity through changes, fallback, catch-up and stop', async () => {
  const { e, m } = await loaded();
  let v = 0,
    t = 0;
  const ps: Promise<any>[] = [];
  for (let i = 0; i < 800; i++) {
    await run(16);
    t += 16;
    v += [16, 16, 16, 16, 0, 32, 16, -16, 240, 16][Math.floor(i / 9) % 10]!;
    if (i % 37 === 0) e.stall(120);
    if (i % 71 === 0) e.setVolume({ muted: !e.muted });
    draw(m, v, t);
    const p = cap(e);
    ps.push(p);
    expect(cap(e)).toBe(p);
    await settle();
    expect(cap(e)).toBe(p);
  }
  m.dispose();
  await settle();
  for (const p of ps) expect(await result(p)).not.toBe('pending');
});

for (const event of ['foreign', 'emptied', 'error', 'dispose'] as const) {
  test(`a reserved jump survives ${event} before the record acts`, async () => {
    const { e, m } = await loaded();
    draw(m, 800, 0);
    const p = cap(e);
    if (event === 'foreign') e.foreignSeek(3);
    if (event === 'emptied') {
      e.empty();
      e.load({ duration: 4 });
    }
    if (event === 'error') e.fail('decode');
    if (event === 'dispose') m.dispose();
    await run(600);
    expect(await result(p)).not.toBe('pending');
    if (event === 'error') expect((await p)?.message).toMatch(/decode/);
    else if (event === 'dispose')
      expect((await p)?.message).toMatch(/disposed/);
    else {
      expect(await p).toBeUndefined();
      expect(e.seeks.at(-1)).toBe(20.5 / 25);
    }
  });
}

for (const drop of [
  'seek-mode',
  'discontinuity',
  'fallback',
  'watchdog',
  'error',
  'emptied',
  'dispose',
] as const) {
  test(`${drop} drops a pending loop judgement and its timeout`, async () => {
    const { e, m } = await play();
    e.seekMs = 80;
    e.foreignSeek(2);
    if (drop === 'seek-mode') {
      draw(m, 400, 32, false);
      await settle();
    }
    if (drop === 'discontinuity') {
      draw(m, 16, -20);
      await settle();
    }
    if (drop === 'fallback') {
      for (let i = 2; i < 5; i++) {
        await run(16);
        draw(m, 16 + 32 * (i - 1), 16 * i);
        await settle();
      }
    }
    if (drop === 'error') e.fail('decode');
    if (drop === 'emptied') {
      e.empty();
      e.load({ duration: 4 });
    }
    if (drop === 'dispose') m.dispose();
    await run(700);
    const n = e.seeks.length;
    await run(700);
    expect(e.seeks.length).toBe(n);
    expect(m.failure?.message ?? '').not.toMatch(/lost twice/);
  });
}

test('a late older seeked while another seek remains in flight does not judge early', async () => {
  const { e, m } = await play();
  e.seekMs = 30;
  e.foreignSeek(2);
  await run(16);
  e.seekMs = 80;
  e.foreignSeek(3);
  for (let t = 32; t <= 80; t += 16) {
    await run(16);
    draw(m, t, t);
    await settle();
    expect(e.seeks).toEqual([]);
  }
  await run(48);
  draw(m, 128, 128);
  const p = cap(e);
  await settle();
  expect(cap(e)).toBe(p);
  await run(400);
  expect(e.seeks).toHaveLength(1);
  expect(await p).toBeUndefined();
});

test('a further page seek on a paused clip is a void even with an earlier judgement pending', async () => {
  const { e, m } = await play();
  e.seekMs = 100;
  e.foreignSeek(2); // starts the judgement on the looping play
  e.pause(); // page code has paused it before another seek
  e.foreignSeek(3); // a seeking on a paused clip: the first void
  expect(m.failure).toBeUndefined();
  const p = cap(e);
  e.foreignSeek(1); // another void before recovery confirms
  expect(m.failure?.message).toMatch(/lost twice/);
  expect((await p)?.message).toMatch(/lost twice/);
});

test('a prediction leaves the watchdog on the last acted-on record', () => {
  const seeks: number[] = [];
  let pos = 0;
  const f = new Follower({
    frameMs: 40,
    loopMs: () => undefined,
    frameOf: (v) => Math.floor(v / 40),
    position: () => pos,
    atEnd: () => false,
    endMs: () => undefined,
    silent: () => true,
    toJudge: () => false,
    pendingSeek: () => undefined,
    correctionAllowed: () => true,
    pause: () => {},
    play: () => {},
    seek: (x) => seeks.push(x),
    rate: () => {},
    warn: () => {},
  });
  f.record(0, 0);
  pos = 16;
  f.record(16, 16);
  f.predict(1200, 32, (x) => x);
  expect(seeks).toEqual([]);
  f.watchdog();
  expect(seeks).toEqual([0]);
});

test('further seeks after loop is disabled are voids even with an earlier judgement pending', async () => {
  const { e, m } = await play();
  e.seekMs = 100;
  e.foreignSeek(2);
  e.loop = false;
  e.foreignSeek(3);
  expect(m.failure).toBeUndefined();
  const p = cap(e);
  e.foreignSeek(1);
  expect(m.failure?.message).toMatch(/lost twice/);
  expect((await p)?.message).toMatch(/lost twice/);
});

test('predicting the first catch-up leaves its actual rate change for the record', () => {
  let pos = 0;
  const rates: number[] = [];
  const f = new Follower({
    frameMs: 40,
    loopMs: () => undefined,
    frameOf: (v) => Math.floor(v / 40),
    position: () => pos,
    atEnd: () => false,
    endMs: () => undefined,
    silent: () => true,
    toJudge: () => false,
    pendingSeek: () => undefined,
    correctionAllowed: () => true,
    pause: () => {},
    play: () => {},
    seek: () => {},
    rate: (r) => rates.push(r),
    warn: () => {},
  });
  f.record(0, 0);
  pos = 20;
  f.record(20, 20);
  pos = -80;
  f.predict(40, 40, (x) => x);
  expect(rates).toEqual([]);
  f.record(40, 40);
  expect(rates).toEqual([1.25]);
});

test('captures do not count extra 1x intervals toward the fallback exit', () => {
  let pos = 0,
    pending: number | undefined;
  const f = new Follower({
    frameMs: 40,
    loopMs: () => undefined,
    frameOf: (v) => Math.floor(v / 40),
    position: () => pos,
    atEnd: () => false,
    endMs: () => undefined,
    silent: () => true,
    toJudge: () => false,
    pendingSeek: () => pending,
    correctionAllowed: () => true,
    pause: () => {},
    play: () => {},
    seek: (x) => {
      pending = x;
    },
    rate: () => {},
    warn: () => {},
  });
  for (let i = 0; i <= 3; i++) f.record(32 * i, 16 * i);
  expect(f.inFallback).toBe(true);
  for (let i = 1; i <= 3; i++) {
    const v = 96 + 16 * i,
      t = 48 + 16 * i;
    f.predict(v, t, (x) => x);
    f.record(v, t);
    expect(f.inFallback).toBe(i < 3);
  }
});

test('a judgement jump on a sub-ms record establishes the reference for its next 1x interval', () => {
  let pos = 0;
  let plays = 0;
  const seeks: number[] = [];
  const f = new Follower({
    frameMs: 40,
    loopMs: () => 2000,
    frameOf: (v) => Math.floor((((v % 2000) + 2000) % 2000) / 40),
    position: () => pos,
    atEnd: () => false,
    endMs: () => undefined,
    silent: () => true,
    toJudge: () => false,
    pendingSeek: () => undefined,
    correctionAllowed: () => false,
    pause: () => {},
    play: () => {
      plays++;
    },
    seek: (x) => {
      seeks.push(x);
      pos = (x + 0.5) * 40;
    },
    rate: () => {},
    warn: () => {},
  });
  f.record(0, 0);
  pos = 20;
  f.record(20, 20);
  expect(plays).toBe(1);
  pos = 1000;
  f.record(30, 20.5, true);
  expect(seeks).toEqual([0]);
  expect(f.mode).toBe('paused');
  f.record(130, 120.5);
  expect(plays).toBe(2);
  expect(f.mode).toBe('playing');
});
