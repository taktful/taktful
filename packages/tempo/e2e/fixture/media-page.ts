// The media target's page: a <video> per test inside a box (its ancestor),
// a program to draw it in seek mode, the ways to hide and show it, and a
// reader that tells which frame a screenshot of the video shows.
// media.spec.ts drives it through `window.lab`.
import alphaUrl from './clips/alpha.webm?url';
import plainUrl from './clips/plain.webm?url';
import audibleUrl from './clips/audible.webm?url';
import small50Url from './clips/small50.webm?url';
import long50Url from './clips/long50.webm?url';
import {
  createPlayer,
  createProgram,
  drawVerdict,
  repeat,
  to,
  type Program,
} from '../../src/index.ts';
import { Follower } from '../../src/media-follow.ts';
import {
  createMedia,
  mediaTime,
  type Media,
  type MediaSync,
} from '../../src/media.ts';

const CLIPS = { alpha: alphaUrl, plain: plainUrl } as const;
type Clip = keyof typeof CLIPS;

/** The clips a looping play takes; `audible` is played with its sound. */
const LOOPS = {
  plain: { url: plainUrl, frameRate: 25, frames: 50 },
  audible: { url: audibleUrl, frameRate: 25, frames: 50 },
  small50: { url: small50Url, frameRate: 50, frames: 200 },
} as const;
type LoopClip = keyof typeof LOOPS;
/** The clips a play without `loop` takes. */
const LONG = {
  plain: LOOPS.plain,
  small50: LOOPS.small50,
  long50: { url: long50Url, frameRate: 50, frames: 1000 },
} as const;

let box: HTMLDivElement | undefined;
let video: HTMLVideoElement | undefined;
let media: Media | undefined;
let program: Program | undefined;
let sources = 0;

type Way = (v: HTMLVideoElement, b: HTMLDivElement) => void;

/**
 * The ways a picture is hidden and shown: each a style (or an attachment)
 * on the video or its box, hidden, then shown in one write.
 */
const KINDS: Record<string, { hide: Way; show: Way }> = {
  opacity: {
    hide: (v) => (v.style.opacity = '0'),
    show: (v) => (v.style.opacity = '1'),
  },
  'ancestor opacity': {
    hide: (_, b) => (b.style.opacity = '0'),
    show: (_, b) => (b.style.opacity = '1'),
  },
  visibility: {
    hide: (v) => (v.style.visibility = 'hidden'),
    show: (v) => (v.style.visibility = 'visible'),
  },
  'ancestor visibility': {
    hide: (_, b) => (b.style.visibility = 'hidden'),
    show: (_, b) => (b.style.visibility = 'visible'),
  },
  display: {
    hide: (v) => (v.style.display = 'none'),
    show: (v) => (v.style.display = 'block'),
  },
  'ancestor display': {
    hide: (_, b) => (b.style.display = 'none'),
    show: (_, b) => (b.style.display = 'block'),
  },
  attaching: {
    hide: (v) => v.remove(),
    show: (v, b) => b.append(v),
  },
  "an ancestor's clip-path opening": {
    hide: (_, b) => (b.style.clipPath = 'inset(50%)'),
    show: (_, b) => (b.style.clipPath = 'none'),
  },
  "an ancestor's overflow clip opening": {
    hide: (_, b) => (b.style.width = '0px'),
    show: (_, b) => (b.style.width = '256px'),
  },
  'an ancestor moved on-stage': {
    hide: (_, b) => (b.style.left = '-10000px'),
    show: (_, b) => (b.style.left = '0px'),
  },
  "an ancestor's scale from 0": {
    hide: (_, b) => (b.style.transform = 'scale(0)'),
    show: (_, b) => (b.style.transform = 'none'),
  },
  // The workarounds: hidden, but the picture stays rendered.
  'opacity 0.001': {
    hide: (v) => (v.style.opacity = '0.001'),
    show: (v) => (v.style.opacity = '1'),
  },
  'a 1 px sliver': {
    hide: (_, b) => (b.style.clipPath = 'inset(0 0 0 255px)'),
    show: (_, b) => (b.style.clipPath = 'none'),
  },
};

function loaded(v: HTMLVideoElement): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    v.addEventListener('loadeddata', () => resolve(), { once: true });
    v.addEventListener('error', () => reject(new Error('load')), {
      once: true,
    });
  });
}

/** A new <video> with no source in a new box, in place of the last one. */
function element(): { box: HTMLDivElement; video: HTMLVideoElement } {
  media?.dispose();
  box?.remove();
  media = undefined;
  box = document.createElement('div');
  box.className = 'box';
  video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  box.append(video);
  document.body.append(box);
  return { box, video };
}

/**
 * A new <video> of `clip` in a new box, hidden by `hidden` when given, and
 * its target: made once the clip has data, or with `early` before it.
 */
async function load(
  clip: Clip,
  opts: { target?: boolean; early?: boolean; hidden?: string } = {}
): Promise<void> {
  const { box, video } = element();
  if (opts.hidden) KINDS[opts.hidden]!.hide(video, box);
  const data = loaded(video);
  video.src = CLIPS[clip];
  if (opts.early) attach();
  await data;
  if (opts.target !== false && !opts.early) attach();
}

function attach(): void {
  media = createMedia(video!, { frameRate: 25, frames: 50 });
  program = createProgram();
  program.place(mediaTime(media), { at: 0 });
}

function capture(): Promise<Error | undefined> {
  return (video as unknown as { [drawVerdict](): Promise<Error | undefined> })[
    drawVerdict
  ]();
}

/** Draws frame `f` in seek mode and awaits its verdict, as an export does. */
async function show(f: number): Promise<string | undefined> {
  program!.update(f * 40 + 20);
  const failure = await capture();
  return failure?.message;
}

/**
 * A new target made while the video is seeking, in the task that started
 * the seek: a seek by page code (`'page'`), or the old target's own seek,
 * which it is disposed during (`'target'`, as an export's rewind does). The
 * new target draws `f`; its verdict, and the element's state at the making.
 */
async function remakeWhileSeeking(
  via: 'page' | 'target',
  f: number
): Promise<{ seeking: boolean; readyState: number; failure?: string }> {
  const v = video!;
  if (via === 'page') {
    v.currentTime = (f === 0 ? 30.5 : 0.5) / 25;
  } else {
    // The old target's seek starts in its draw's microtask.
    program!.update((f === 0 ? 30 : 0) * 40 + 20);
    for (let i = 0; i < 20 && !v.seeking; i++) await Promise.resolve();
  }
  const at = { seeking: v.seeking, readyState: v.readyState };
  media!.dispose();
  attach();
  program!.update(f * 40 + 20);
  const failure = await capture();
  return { ...at, failure: failure?.message };
}

/** Shows the picture and draws frame `f` in one task, then awaits the verdict. */
async function showWith(kind: string, f: number): Promise<string | undefined> {
  KINDS[kind]!.show(video!, box!);
  program!.update(f * 40 + 20);
  const failure = await capture();
  return failure?.message;
}

/**
 * Draws `f` while hidden, then shows the picture with no change of time,
 * captured in the same task: whether the verdict is the same promise and
 * already settled.
 */
async function showSame(
  kind: string,
  f: number
): Promise<{ same: boolean; settled: boolean; failure?: string }> {
  const before = await show(f);
  if (before) return { same: false, settled: true, failure: before };
  const standing = capture();
  KINDS[kind]!.show(video!, box!);
  program!.update(f * 40 + 20);
  const after = capture();
  let settled = false;
  void after.then(() => (settled = true));
  await Promise.resolve();
  await Promise.resolve();
  return { same: after === standing, settled };
}

/** A new source on the same element (a source change), then its data. */
async function changeSource(clip: Clip): Promise<void> {
  const data = loaded(video!);
  video!.src = `${CLIPS[clip]}?change=${++sources}`;
  await data;
}

/** A stream that keeps coming: a canvas painted every 30 ms. */
let stream: MediaStream | undefined;
function canvasStream(): MediaStream {
  if (stream) return stream;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  let n = 0;
  setInterval(() => {
    ctx.fillStyle = `rgb(${n++ % 255}, 0, 0)`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }, 30);
  return (stream = canvas.captureStream(25));
}

/**
 * A new load and a draw of `f` in one task. The element had `from`: the plain
 * clip shown, a stream, or a URL that fails, which two draws find before it.
 * The load is a new `src`, `load()`, or a stream as `srcObject`.
 */
async function loadAndDraw(
  from: string,
  how: 'src' | 'load' | 'srcObject',
  f: number
): Promise<{
  before: (string | undefined)[];
  readyState: number;
  error: boolean;
  emptied: number;
  same: boolean;
  failure?: string;
}> {
  if (from === 'plain') {
    await load('plain');
  } else {
    const { video } = element();
    attach();
    const ended = new Promise<void>((resolve) => {
      video.addEventListener('error', () => resolve(), { once: true });
      video.addEventListener('loadeddata', () => resolve(), { once: true });
    });
    if (from === 'stream') video.srcObject = canvasStream();
    else video.src = from;
    await ended;
  }
  const v = video!;
  const before = [await show(10), await show(11)];
  let emptied = 0;
  v.addEventListener('emptied', () => emptied++);
  if (how === 'load') v.load();
  else if (how === 'srcObject') v.srcObject = canvasStream();
  else {
    v.srcObject = null;
    v.src = `${CLIPS.plain}?change=${++sources}`;
  }
  const { readyState, error } = v;
  program!.update(f * 40 + 20);
  const own = capture();
  const failure = await own;
  return {
    before,
    readyState,
    error: error !== null,
    emptied,
    same: capture() === own,
    failure: failure?.message,
  };
}

/**
 * Which frame a PNG of the video shows: block k's centre is white for a set
 * bit; the eighth block is always white; -1 when the picture is not one of
 * the clip's (a block neither white nor its unset colour).
 */
async function read(png: string, clip: Clip): Promise<number> {
  const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  const block = bitmap.width / 8;
  const y = Math.floor(bitmap.height / 2);
  const kind = (x: number): 'set' | 'unset' | 'other' => {
    const [r, g, b] = ctx.getImageData(Math.floor(x), y, 1, 1).data;
    if (r! > 200 && g! > 200 && b! > 200) return 'set';
    const unset =
      clip === 'alpha'
        ? r! > 200 && g! < 60 && b! > 200
        : r! < 60 && g! < 60 && b! < 60;
    return unset ? 'unset' : 'other';
  };
  if (kind(7.5 * block) !== 'set') return -1;
  let f = 0;
  for (let k = 0; k < 7; k++) {
    const v = kind((k + 0.5) * block);
    if (v === 'other') return -1;
    if (v === 'set') f |= 1 << k;
  }
  return f;
}

/** What follows page code's seek on a looping play. */
interface PageSeek {
  /**
   * Until the target has sought and plays again: its seeks, its plays, and
   * the clip's own wraps.
   */
  events: ('target seek' | 'play' | 'wrap')[];
  /** The time the target sought first (ms). */
  aim?: number;
  /**
   * The timeline at the page's seek and at the target's first (ms), counted
   * on through the laps.
   */
  timeline: number[];
}

/** One wrap of a looping play, at the record that judged it. */
interface Wrap {
  /** `performance.now()` at the record. */
  at: number;
  /** The clip minus the timeline, modulo the loop (ms): positive is ahead. */
  offset: number;
  /** The clip minus the play's line as read (ms). */
  offLine: number;
  /**
   * How far ahead of the play's line the clip was at the record's time (ms):
   * `offLine` less what it played until the position was read. 0 when it
   * isn't ahead.
   */
  ahead: number;
  /** How long after the record's time the position was read (ms). */
  late: number;
  /** Beyond two frames without a jump, the rate correction is left to act. */
  verdict: 'none' | 'left to the correction' | 'jump';
  /** From the jump's pause() to the play() after it (ms). */
  pausedMs?: number;
  /** How long the clip played at 1.25× or 0.75× before the next wrap (ms). */
  correctedMs: number;
}

/** A record on the playing clip: what the target reads it as. */
interface Checked {
  at: number;
  /** The clip minus the play's line as read, and at the record's time (ms). */
  offLine: number;
  ahead: number;
  /** The clip's rate before the record's own writes. */
  rate: number;
  /** The first record after a wrap or a page seek landed. */
  judged: boolean;
  jump: boolean;
}

/** A write the target made on the element. */
interface Write {
  at: number;
  kind: 'pause' | 'play' | 'seek' | 'rate';
  /** The rate written, only when it differs from the one before. */
  rate?: number;
}

interface Watch {
  wraps: Wrap[];
  checked: Checked[];
  writes: Write[];
  /** Where the play's line is at a time on the records' clock (ms). */
  lineAt(t: number): number | undefined;
  stop(): void;
}

/**
 * Tells what the target does on `el`'s looping play, at each record and each
 * wrap: wraps the follower's `record()`, and asks its `predict()` for the
 * verdict first. The play's line is private, so it is kept here by the
 * follower's own rule: the jump's frame centre at the jump, else the clip's
 * position when it plays (the frame of the seek it waited for, or where it
 * stood) at the start's record.
 */
function watchLoop(el: HTMLVideoElement, frameMs: number, lap: number): Watch {
  const wraps: Wrap[] = [];
  const checked: Checked[] = [];
  const writes: Write[] = [];
  const write = (kind: Write['kind'], rate?: number) =>
    void writes.push({ at: performance.now(), kind, rate });
  let line: { t: number; v: number } | undefined;
  let jumped = false;
  let startedAt: number | undefined;
  let pausedAt: number | undefined;
  let correctedFrom: number | undefined;
  let predicting = false;
  const nearest = (d: number) => d - lap * Math.round(d / lap);
  const lineAt = (t: number) => line && line.v + (t - line.t);
  const { record } = Follower.prototype;
  Follower.prototype.record = function (v, t, judge = false, now) {
    if (predicting) return record.call(this, v, t, judge, now);
    const before = this.mode;
    const rate = el.playbackRate;
    const position = el.currentTime * 1000;
    const late = now ? now() - t : 0;
    const at = performance.now();
    predicting = true;
    const actions = this.predict(v, t, (f) => f, judge, now);
    predicting = false;
    const jump = actions.find((a) => a.kind === 'seek' && a.seek === 'jump');
    if (before === 'playing' && line) {
      const offLine = nearest(position - lineAt(t)!);
      const ahead = Math.max(0, offLine - rate * Math.max(0, late));
      checked.push({ at, offLine, ahead, rate, judged: judge, jump: !!jump });
      if (judge) {
        wraps.push({
          at,
          offset: nearest(position - v),
          offLine,
          ahead,
          late,
          verdict: jump
            ? 'jump'
            : Math.max(ahead, -offLine) > 2 * frameMs
              ? 'left to the correction'
              : 'none',
          correctedMs: 0,
        });
      }
    }
    // The start plays inside the record, or later when it waits for a seek.
    if (before === 'paused' && !jumped) startedAt = t;
    record.call(this, v, t, judge, now);
    if (jump?.kind === 'seek') {
      line = { t, v: (jump.frame + 0.5) * frameMs };
      jumped = true;
    }
  };
  const pause = el.pause.bind(el);
  el.pause = () => {
    pausedAt = performance.now();
    write('pause');
    pause();
  };
  const play = el.play.bind(el);
  el.play = () => {
    write('play');
    if (!jumped && startedAt !== undefined) {
      line = { t: startedAt, v: el.currentTime * 1000 };
    }
    const wrap = wraps.at(-1);
    if (wrap?.verdict === 'jump' && pausedAt !== undefined) {
      wrap.pausedMs ??= performance.now() - pausedAt;
    }
    return play();
  };
  onWrite(el, 'currentTime', () => write('seek'));
  onWrite(el, 'playbackRate', (rate) => {
    if (rate === el.playbackRate) return;
    write('rate', rate);
    const wrap = wraps.at(-1);
    if (correctedFrom !== undefined && wrap) {
      wrap.correctedMs += performance.now() - correctedFrom;
    }
    correctedFrom = rate === 1 ? undefined : performance.now();
  });
  return {
    wraps,
    checked,
    writes,
    lineAt,
    stop: () => void (Follower.prototype.record = record),
  };
}

/**
 * Calls `told` before each write of a property on this element. The
 * prototype's own setter (`setNative()`) isn't told.
 */
function onWrite(
  el: HTMLVideoElement,
  name: 'currentTime' | 'playbackRate',
  told: (v: number) => void
): void {
  const { get } = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    name
  )!;
  Object.defineProperty(el, name, {
    configurable: true,
    get,
    set(v: number) {
      told(v);
      setNative(el, name, v);
    },
  });
}

function setNative(
  el: HTMLVideoElement,
  name: 'currentTime' | 'playbackRate',
  v: number
): void {
  Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, name)!.set!.call(
    el,
    v
  );
}

/** What follows page code's seek a little ahead on a looping play. */
interface PageLead {
  /** The target's writes, up to its return to 1×. */
  writes: Write[];
  /** The records on the playing clip over the same time. */
  checked: Checked[];
}

/**
 * A looping play on a real clock: a `loop` element (the clip `plain` when
 * none is given), played by a player for `laps` laps. With `pageSeek`, page
 * code seeks the playing element half a lap off the timeline once the
 * timeline is half a lap in, and what follows is told in order.
 */
async function loopPlay(opts: {
  clip?: LoopClip;
  laps: number;
  pageSeek?: boolean;
  pageLead?: number;
}): Promise<{
  plays: number;
  failure?: string;
  paused: boolean;
  wraps: Wrap[];
  checked: Checked[];
  writes: Write[];
  sought?: PageSeek;
  lead?: PageLead;
}> {
  const { url, frameRate, frames } = LOOPS[opts.clip ?? 'plain'];
  const lap = (frames / frameRate) * 1000;
  media?.dispose();
  box?.remove();
  media = undefined;
  box = document.createElement('div');
  box.className = 'box';
  video = document.createElement('video');
  video.loop = true;
  video.muted = opts.clip !== 'audible';
  video.preload = 'auto';
  box.append(video);
  document.body.append(box);
  const data = loaded(video);
  video.src = url;
  await data;
  const target = createMedia(video, { frameRate, frames });
  media = target;
  const el = video;
  const watch = watchLoop(el, 1000 / frameRate, lap);
  let plays = 0;
  const play = el.play.bind(el);
  el.play = () => {
    plays++;
    return play();
  };
  const player = createPlayer();
  player.play(repeat(mediaTime(target), { iterations: opts.laps }));
  // The same timeline counted on through the laps: `target.time` starts over
  // at each.
  const line = { ms: 0 };
  const duration = opts.laps * lap;
  player.play(to(line, { ms: duration, duration, ease: 'linear' }));
  try {
    const sought = opts.pageSeek
      ? await seekByPage(el, target, line, lap)
      : undefined;
    const lead = opts.pageLead
      ? await leadByPage(el, target, watch, lap, opts.pageLead)
      : undefined;
    await new Promise((r) => setTimeout(r, duration + 500));
    return {
      plays,
      failure: target.failure?.message,
      paused: el.paused,
      wraps: watch.wraps,
      checked: watch.checked,
      writes: watch.writes,
      sought,
      lead,
    };
  } finally {
    player.dispose();
    watch.stop();
  }
}

/**
 * Seeks the looping play `ahead` ms past the play's line, a quarter of a lap
 * in so that the clip's own wrap is far off, and tells what the target does
 * until it is back at 1× after a hold-back, or for half a lap.
 */
async function leadByPage(
  el: HTMLVideoElement,
  target: Media,
  watch: Watch,
  lap: number,
  ahead: number
): Promise<PageLead> {
  const ready = () =>
    target.time >= lap / 4 &&
    target.time < lap / 3 &&
    !el.paused &&
    !el.seeking &&
    el.playbackRate === 1;
  if (!(await until(ready, 2.5 * lap)))
    throw new Error('the loop did not play at 1× a quarter of a lap in');
  const writes = watch.writes.length;
  const checked = watch.checked.length;
  const line = watch.lineAt(performance.now())!;
  setNative(el, 'currentTime', ((line + ahead) % lap) / 1000);
  const rates = () => watch.writes.slice(writes).map((w) => w.rate);
  await until(() => rates().includes(0.75) && rates().at(-1) === 1, lap / 2);
  return {
    writes: watch.writes.slice(writes),
    checked: watch.checked.slice(checked),
  };
}

/** Whether `over()` came true within `ms`, checked each animation frame. */
function until(over: () => boolean, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const from = performance.now();
    const check = () => {
      if (over()) resolve(true);
      else if (performance.now() - from > ms) resolve(false);
      else requestAnimationFrame(check);
    };
    check();
  });
}

/** Seeks the looping play half a lap off, and tells what follows. */
async function seekByPage(
  el: HTMLVideoElement,
  target: Media,
  line: { readonly ms: number },
  lap: number
): Promise<PageSeek> {
  if (
    !(await until(
      () => target.time >= lap / 2 && !el.paused && !el.seeking,
      2.5 * lap
    ))
  )
    throw new Error('the loop did not play in the second half of a lap');
  const events: PageSeek['events'] = [];
  const timeline = [line.ms];
  let aim: number | undefined;
  // A `seeking` that no write of currentTime accounts for is the clip's wrap:
  // Chromium and Chrome 115 fire one for each write, also for several in one
  // task.
  let writes = 1;
  const { get, set } = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    'currentTime'
  )!;
  set!.call(el, ((target.time + lap / 2) % lap) / 1000);
  Object.defineProperty(el, 'currentTime', {
    configurable: true,
    get,
    set(v: number) {
      writes++;
      events.push('target seek');
      if (aim === undefined) {
        aim = v * 1000;
        timeline.push(line.ms);
      }
      set!.call(el, v);
    },
  });
  el.addEventListener('seeking', () => {
    if (writes > 0) writes--;
    else events.push('wrap');
  });
  const play = el.play.bind(el);
  el.play = () => {
    events.push('play');
    return play();
  };
  await until(
    () => events.includes('target seek') && events.at(-1) === 'play',
    3000
  );
  return { events: [...events], aim, timeline };
}

/** A record on a clip played once: the element as the record finds it. */
interface ClipSample {
  at: number;
  /** The timeline's value and the clip's position (ms). */
  value: number;
  position: number;
  rate: number;
  ended: boolean;
  paused: boolean;
}

/**
 * A silent clip without `loop`, played by a player on a real clock along a 1×
 * track to `to` ms, up to `until` on the track: what each record found, the
 * target's writes to the element, and the console's warnings. With `stand` the
 * page pauses the clip, once the track is at `at` ms and the catch-up a play
 * starts with is over, and plays it on `ms` later. With `holds` the page pauses
 * the clip in the catch-up the play starts with: for each, once the clip has
 * moved `after` ms at 1.25× since the catch-up began, or since the hold before
 * ended, for `ms`. With `slow` the page sets the clip's rate, once, when the
 * track is at `at` ms.
 */
async function clipPlay(opts: {
  clip: keyof typeof LONG;
  to: number;
  until: number;
  sync?: MediaSync;
  stand?: { at: number; ms: number };
  holds?: { after: number; ms: number }[];
  slow?: { at: number; rate: number };
}): Promise<{
  duration: number;
  /** When the page paused the clip, and when it played it on. */
  stood?: { from: number; to: number };
  /** The same for each of `holds`; fewer if the catch-up was over by then. */
  held: { from: number; to: number }[];
  /** When the page set the rate. */
  slowed?: number;
  samples: ClipSample[];
  writes: Write[];
  warnings: string[];
  failure?: string;
}> {
  const { url, frameRate, frames } = LONG[opts.clip];
  media?.dispose();
  box?.remove();
  media = undefined;
  box = document.createElement('div');
  box.className = 'box';
  video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  box.append(video);
  document.body.append(box);
  const data = loaded(video);
  video.src = url;
  await data;
  const target = createMedia(video, {
    frameRate,
    frames,
    sync: opts.sync,
  });
  media = target;
  const el = video;
  const samples: ClipSample[] = [];
  const writes: Write[] = [];
  const warnings: string[] = [];
  const write = (kind: Write['kind'], rate?: number) =>
    void writes.push({ at: performance.now(), kind, rate });
  onWrite(el, 'currentTime', () => write('seek'));
  onWrite(el, 'playbackRate', (rate) => write('rate', rate));
  for (const kind of ['play', 'pause'] as const) {
    const native = el[kind].bind(el) as () => Promise<void>;
    el[kind] = () => {
      write(kind);
      return native();
    };
  }
  const { record } = Follower.prototype;
  Follower.prototype.record = function (v, ...rest) {
    samples.push({
      at: performance.now(),
      value: v,
      position: el.currentTime * 1000,
      rate: el.playbackRate,
      ended: el.ended,
      paused: el.paused,
    });
    record.call(this, v, ...rest);
  };
  const { warn } = console;
  console.warn = (...args) => void warnings.push(args.join(' '));
  const player = createPlayer();
  try {
    player.play(mediaTime(target, { to: opts.to }));
    let stood: { from: number; to: number } | undefined;
    const { stand, holds = [], slow } = opts;
    // The page's own calls, not among the target's writes.
    const own = HTMLMediaElement.prototype;
    const hold = async (ms: number) => {
      own.pause.call(el);
      const from = performance.now();
      await new Promise((resolve) => setTimeout(resolve, ms));
      const to = performance.now();
      await own.play.call(el);
      return { from, to };
    };
    const held: { from: number; to: number }[] = [];
    const catching = () => el.playbackRate === 1.25;
    for (const { after, ms } of holds) {
      if (!held.length) await until(catching, 1000);
      const start = el.currentTime * 1000;
      const moved = () => el.currentTime * 1000 >= start + after;
      await until(() => !catching() || moved(), 5000);
      if (!catching() || !moved()) break;
      held.push(await hold(ms));
    }
    if (stand) {
      const steady = () => target.time >= stand.at && el.playbackRate === 1;
      if (!(await until(steady, stand.at + 5000)))
        throw new Error(`no 1× at ${stand.at} ms or after`);
      stood = await hold(stand.ms);
    }
    let slowed: number | undefined;
    if (slow) {
      if (!(await until(() => target.time >= slow.at, slow.at + 5000)))
        throw new Error(`the track did not reach ${slow.at} ms`);
      setNative(el, 'playbackRate', slow.rate);
      slowed = performance.now();
    }
    if (!(await until(() => target.time >= opts.until, opts.until + 5000)))
      throw new Error(`the track did not reach ${opts.until} ms`);
    return {
      stood,
      held,
      slowed,
      duration: el.duration * 1000,
      samples: [...samples],
      writes: [...writes],
      warnings,
      failure: target.failure?.message,
    };
  } finally {
    player.dispose();
    Follower.prototype.record = record;
    console.warn = warn;
  }
}

/**
 * A player's reset of a playing clip (§7's unbound turn): the clip (silent,
 * or with a tone and not muted) played by a player on a real clock until it
 * plays and two frames more, then reset. Its state in the reset's task, in
 * the next task, once the verdict captured in the reset's task settles, and
 * 500 ms later.
 */
async function resetPlay(opts: { audible?: boolean }): Promise<{
  playing: boolean;
  pausedInTask: boolean;
  pausedNextTask: boolean;
  failure?: string;
  currentTime: number;
  pausedAfter: boolean;
  currentTimeAfter: number;
}> {
  media?.dispose();
  box?.remove();
  media = undefined;
  box = document.createElement('div');
  box.className = 'box';
  video = document.createElement('video');
  video.muted = !opts.audible;
  video.preload = 'auto';
  box.append(video);
  document.body.append(box);
  const data = loaded(video);
  video.src = opts.audible ? audibleUrl : plainUrl;
  await data;
  const target = createMedia(video, { frameRate: 25, frames: 50 });
  media = target;
  const el = video;
  const player = createPlayer();
  player.play(mediaTime(target));
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  for (let i = 0; i < 300 && el.paused; i++) await frame();
  const playing = !el.paused;
  await frame();
  await frame();
  player.reset();
  const verdict = capture();
  // Acted on in the reset's turn: a microtask after the reset.
  await Promise.resolve();
  const pausedInTask = el.paused;
  await new Promise((r) => setTimeout(r, 0));
  const pausedNextTask = el.paused;
  const failure = (await verdict)?.message;
  const currentTime = el.currentTime;
  await new Promise((r) => setTimeout(r, 500));
  const result = {
    playing,
    pausedInTask,
    pausedNextTask,
    failure,
    currentTime,
    pausedAfter: el.paused,
    currentTimeAfter: el.currentTime,
  };
  player.dispose();
  return result;
}

/** Page work: `ms` of busy work in every animation frame, from now on. */
function busy(ms: number): void {
  const step = () => {
    const end = performance.now() + ms;
    while (performance.now() < end);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const lab = {
  loopPlay,
  clipPlay,
  resetPlay,
  remakeWhileSeeking,
  kinds: () => Object.keys(KINDS),
  load,
  attach,
  show,
  showWith,
  showSame,
  changeSource,
  loadAndDraw,
  read,
  busy,
  frames: (n: number) =>
    new Promise<void>((resolve) => {
      const step = (k: number) =>
        k === 0 ? resolve() : requestAnimationFrame(() => step(k - 1));
      step(n);
    }),
  play: async (ms: number) => {
    await video!.play();
    await new Promise((r) => setTimeout(r, ms));
    video!.pause();
  },
  /** Seeks the element directly, as code other than the target might. */
  rawSeek: (f: number) =>
    new Promise<void>((resolve) => {
      video!.addEventListener('seeked', () => resolve(), { once: true });
      video!.currentTime = (f + 0.5) / 25;
    }),
  state: () => ({
    currentTime: video!.currentTime,
    paused: video!.paused,
    failure: media?.failure?.message,
  }),
};

(window as unknown as { lab: typeof lab; ready: boolean }).lab = lab;
(window as unknown as { ready: boolean }).ready = true;
