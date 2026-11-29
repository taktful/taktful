import { maxTimeout } from './steps.ts';

/**
 * One deadline for the loads of a graphic's `load()`: the fonts of `build()`
 * and the images of the `prepare()` that `load()` runs. It bounds their
 * total wait, where each load's own timeout would add up when they run one
 * after another. The controller makes one when `load()` starts and ends it
 * when `load()` resolves; hooks read it as `graphic.loadBudget`.
 */
export interface LoadBudget {
  /** The budget, in ms from when it was made. */
  readonly ms: number;
  /**
   * Ms left: 0 once spent, Infinity once ended (or for a budget of
   * Infinity). A load given the budget waits at most this long, or without
   * a limit when that is longer than a timer keeps (2^31 - 1 ms).
   */
  remaining(): number;
}

/** A LoadBudget and the means to end it, for whoever made it. */
export interface LoadBudgetControl extends LoadBudget {
  /**
   * The loads it bounds are over: loads given the budget from now on wait
   * their own timeouts. A second call does nothing.
   */
  end(): void;
}

/**
 * A budget of `ms` (default 2500) from now, for `loadFont()` and
 * `preloadImage()` outside a graphic. A graphic does not make its own: the
 * controller makes one for each `load()`, with the graphic's `loadBudgetMs`,
 * and ends it when `load()` resolves (`graphic.loadBudget`).
 *
 * A load given it waits until the budget is spent, or its own `timeoutMs` if
 * that is given and shorter; loads that finish in time count, those still
 * running when it is spent are given up with a warning. A budget longer than
 * a timer keeps (2^31 - 1 ms) sets no limit, as such a `timeoutMs` does.
 * After `end()`, loads wait their own timeouts again.
 *
 * @example
 * const budget = loadBudget(2500);
 * await loadFont({ ...font, budget });
 * const ready = await preloadImage(url, { budget });
 * budget.end();
 */
export function loadBudget(ms = 2500): LoadBudgetControl {
  const deadline = performance.now() + ms;
  let ended = false;
  return {
    ms,
    remaining: () =>
      ended ? Infinity : Math.max(0, deadline - performance.now()),
    end() {
      ended = true;
    },
  };
}

/**
 * `setTimeout(cb, ms)`, or no timer for a wait longer than a timer can keep
 * (24.8 days, or Infinity), which would fire at once.
 */
function timeAfter(
  ms: number,
  cb: () => void
): ReturnType<typeof setTimeout> | undefined {
  return ms > maxTimeout ? undefined : setTimeout(cb, ms);
}

/**
 * How long a load waits: its own timeout (`own`, else `fallback`), or what
 * is left of `budget` if that is open and sooner. `byBudget` says which.
 */
function allowance(
  own: number | undefined,
  fallback: number,
  budget: LoadBudget | undefined
): { ms: number; byBudget: boolean } {
  const left = budget?.remaining() ?? Infinity;
  if (left === Infinity) return { ms: own ?? fallback, byBudget: false };
  if (own !== undefined && own < left) return { ms: own, byBudget: false };
  return { ms: left, byBudget: true };
}

/** The warning for a load that `budget` gave up. */
const overBudget = (what: string, budget: LoadBudget) =>
  `${what} not loaded within the load budget of ${budget.ms} ms`;

/** What `loadWithin()` resolves to. */
export type LoadWithinResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      /**
       * `'timeout'`: its time, or the budget, ran out first; `'aborted'`:
       * `signal` aborted, before or during the wait; `'failed'`: the work
       * rejected, with `error`.
       */
      reason: 'timeout' | 'aborted' | 'failed';
      error?: unknown;
    };

/** One budgeted wait, as each loader runs it: see `loadWithin()`. */
interface Waited<T> {
  result: LoadWithinResult<T>;
  /** The wait it was given, and whether the budget set it. */
  wait: { ms: number; byBudget: boolean };
}

/**
 * The one wait behind `loadWithin()`, `preloadImage()`, `loadFont()` and
 * `loadMedia()`: `work`, given at most its allowance (own `timeoutMs`, else
 * `fallback`, or the rest of an open `budget` when sooner) and no longer
 * than `signal` allows. Never rejects; warns when the budget gives it up.
 * A rejection of `work` after the wait is over is handled.
 */
function waitFor<T>(
  work: Promise<T>,
  what: string,
  fallback: number,
  {
    timeoutMs,
    signal,
    budget,
  }: { timeoutMs?: number; signal?: AbortSignal; budget?: LoadBudget }
): Promise<Waited<T>> {
  const wait = allowance(timeoutMs, fallback, budget);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      // Its rejection handled, though no one waits for it.
      work.catch(() => {});
      return resolve({ result: { ok: false, reason: 'aborted' }, wait });
    }
    const timer = timeAfter(wait.ms, () => {
      if (wait.byBudget) console.warn(overBudget(what, budget!));
      settle({ ok: false, reason: 'timeout' });
    });
    const abort = () => settle({ ok: false, reason: 'aborted' });
    signal?.addEventListener('abort', abort, { once: true });
    work.then(
      (value) => settle({ ok: true, value }),
      (error: unknown) => settle({ ok: false, reason: 'failed', error })
    );
    let settled = false;
    function settle(result: LoadWithinResult<T>) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve({ result, wait });
    }
  });
}

/**
 * Wait for `work`, at most `timeoutMs` (default 3000) and no longer than
 * `signal` allows, as `preloadImage()` waits for an image: for anything
 * else a graphic loads in `build()` or `prepare()`, such as a fetch or a
 * decode of its own. Resolves to `{ ok: true, value }`, or to `{ ok: false,
 * reason }`; never rejects. A rejection of `work` after the wait is over is
 * handled.
 *
 * Given an open `budget` (`graphic.loadBudget`), it waits until the budget
 * is spent instead (or `timeoutMs`, if given and sooner), and warns
 * `${what} not loaded within the load budget of … ms` if the budget gives it
 * up. A `timeoutMs` longer than 2^31 - 1 (24.8 days), or Infinity, is no
 * time limit. The wait does not stop `work`: pass `signal` to it as well.
 *
 * @example
 * const result = await loadWithin(
 *   fetch(url, { signal }).then((response) => response.json()),
 *   { what: `Scores ${url}`, signal, budget: graphic.loadBudget }
 * );
 * return result.ok ? result.value : undefined;
 */
export async function loadWithin<T>(
  work: Promise<T>,
  {
    what,
    timeoutMs,
    signal,
    budget,
  }: {
    /** What is loading, for the warning. */
    what: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    budget?: LoadBudget;
  }
): Promise<LoadWithinResult<T>> {
  return (await waitFor(work, what, 3000, { timeoutMs, signal, budget }))
    .result;
}

/**
 * Load and decode one image, at most `timeoutMs` (default 3000) and no longer
 * than `signal` allows. Resolves to whether it is ready to show; never
 * rejects. Useful in `prepare()`, so a take never shows a half-loaded image.
 *
 * Given an open `budget`, it waits until the budget is spent instead (or
 * `timeoutMs`, if given and sooner), and warns if the budget gives it up.
 * A `timeoutMs` longer than 2^31 - 1 (24.8 days), or Infinity, is no time
 * limit.
 */
export async function preloadImage(
  url: string,
  {
    timeoutMs,
    signal,
    budget,
  }: { timeoutMs?: number; signal?: AbortSignal; budget?: LoadBudget } = {}
): Promise<boolean> {
  if (!url) return false;
  const image = new Image();
  image.src = url;
  const { result } = await waitFor(image.decode(), `Image ${url}`, 3000, {
    timeoutMs,
    signal,
    budget,
  });
  return result.ok;
}

// HTMLMediaElement's constants, as numbers: not every DOM puts them on the
// class.
const HAVE_CURRENT_DATA = 2;
const HAVE_ENOUGH_DATA = 4;
const NETWORK_EMPTY = 0;
const NETWORK_NO_SOURCE = 3;

/** The options of `loadMedia()`. */
export interface LoadMediaOptions {
  /**
   * How ready to wait for: `'frame'` (default), the current frame
   * (`HAVE_CURRENT_DATA`, `loadeddata`), enough to show it; `'through'`,
   * enough to play to the end without a stall, as the browser judges it
   * (`HAVE_ENOUGH_DATA`, `canplaythrough`).
   */
  ready?: 'frame' | 'through';
  /**
   * How long to wait, in ms. Default 3000, or the rest of `budget`. Longer
   * than 2^31 - 1 ms (24.8 days), or Infinity: no time limit.
   */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * A load budget, in a graphic `graphic.loadBudget`: while it is open,
   * wait until it is spent rather than 3000 ms (or `timeoutMs`, if given
   * and sooner).
   */
  budget?: LoadBudget;
}

/** A media element's source, for the warning. */
function sourceOf(media: HTMLMediaElement): string {
  if (media.currentSrc) return media.currentSrc;
  const src = media.getAttribute('src');
  if (src) return src;
  for (const child of media.children) {
    if (child.localName === 'source') return child.getAttribute('src') ?? '';
  }
  return '(no source)';
}

/** Whether `media` has something to load: a `src`, a stream, a `<source>`. */
function hasSource(media: HTMLMediaElement): boolean {
  return (
    media.hasAttribute('src') ||
    (media.srcObject ?? null) !== null ||
    [...media.children].some((child) => child.localName === 'source')
  );
}

/** Whether a `<source>` comes after `source` in its media element. */
function laterSource(source: Element): boolean {
  for (
    let next = source.nextElementSibling;
    next;
    next = next.nextElementSibling
  ) {
    if (next.localName === 'source') return true;
  }
  return false;
}

/**
 * Wait until the `<video>` or `<audio>` a graphic shows is ready to show,
 * at most `timeoutMs` (default 3000) and no longer than `signal` allows.
 * Resolves to whether it is ready; never rejects. Useful in `prepare()`, so
 * a take never shows an empty video.
 *
 * - **Ready:** at the current frame (`ready: 'frame'`, the default), or
 *   with enough to play through (`ready: 'through'`), for a clip that must
 *   play to its end without a stall. An element ready already is ready at
 *   once.
 * - **Not ready (false):** an `error` on the element or on its last
 *   `<source>` (a `<source>` that fails with another still to try is not a
 *   failure), an element that had failed before the call, the timeout, the
 *   budget, or `signal` aborting.
 * - **The element itself:** pass the element the graphic shows. Another
 *   element with the same source being ready does not make it ready.
 * - **What it writes:** nothing. It sets no attribute, never sets `muted`
 *   and never calls `play()`; it calls `load()` only on an element whose
 *   loading has not started (`networkState` `NETWORK_EMPTY`), since `load()`
 *   starts a running element over. An element with `preload="none"` does
 *   not load until it plays, so it is not ready in time.
 *
 * Given an open `budget`, it waits until the budget is spent instead (or
 * `timeoutMs`, if given and sooner), and warns if the budget gives it up.
 *
 * In non-real time, keep a video paused: see the docs' "Video" section.
 *
 * @example
 * prepare: async (data, signal) => {
 *   video.src = graphic.assetUrl(data.clip);
 *   return loadMedia(video, { signal, budget: graphic.loadBudget });
 * },
 */
export async function loadMedia(
  media: HTMLMediaElement,
  { ready = 'frame', timeoutMs, signal, budget }: LoadMediaOptions = {}
): Promise<boolean> {
  const level = ready === 'through' ? HAVE_ENOUGH_DATA : HAVE_CURRENT_DATA;
  // Every source tried and failed: NETWORK_NO_SOURCE on an element with
  // something to load. A `<source>`'s failure sets no error on the element,
  // and `currentSrc` may be empty (every type unsupported). Setting `src`
  // (or calling `load()`) gives the same state for a moment, until resource
  // selection goes on, so it counts as a failure only when it still holds
  // two tasks later. Chromium runs resource selection from a 0 ms timer; a
  // browser that ran it later than that would give a false failure here,
  // not a wait, since no other signal tells the two apart. An element with
  // nothing to load waits: a source may be given during the wait.
  const noSource = () =>
    media.networkState === NETWORK_NO_SOURCE && hasSource(media);
  if (signal?.aborted || media.error !== null) return false;
  if (media.readyState >= level) return true;
  const what = `${media.localName === 'audio' ? 'Audio' : 'Video'} ${sourceOf(media)}`;
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const work = new Promise<void>((y, n) => {
    resolve = y;
    reject = n;
  });
  // The events after which the element may have become ready: `loadeddata`
  // fires once per load, and a seek drops the ready state for a while.
  const readyEvents = ['loadeddata', 'canplay', 'canplaythrough', 'seeked'];
  const onReady = () => {
    if (media.readyState >= level) resolve();
  };
  // Capturing: a failing `<source>` fires `error` on itself, not on the
  // element, and the event does not bubble.
  const onError = (event: Event) => {
    const target = event.target as Element | null;
    if (target === media) reject(media.error);
    else if (
      target?.localName === 'source' &&
      target.parentNode === media &&
      !laterSource(target)
    ) {
      reject(new Error(`${what}: its last <source> failed`));
    }
  };
  for (const type of readyEvents) media.addEventListener(type, onReady);
  media.addEventListener('error', onError, true);
  let settle: ReturnType<typeof setTimeout> | undefined;
  try {
    if (media.networkState === NETWORK_EMPTY && hasSource(media)) media.load();
    // Again, with the listeners in place: nothing missed in between.
    if (media.error !== null) reject(media.error);
    else if (media.readyState >= level) resolve();
    else if (noSource()) {
      // Two tasks: a source given in the same task after this call (a new
      // `src`, `load()`, `srcObject`) re-posts Chromium's resource-selection
      // timer after our first check, so the second check sees its result.
      const check = (tasks: number) => {
        if (media.error !== null) reject(media.error);
        else if (noSource() && media.readyState < level) {
          if (tasks > 1) settle = setTimeout(() => check(tasks - 1), 0);
          else reject(new Error(`${what}: no source could be loaded`));
        }
      };
      settle = setTimeout(() => check(2), 0);
    }
    const { result } = await waitFor(work, what, 3000, {
      timeoutMs,
      signal,
      budget,
    });
    return result.ok;
  } finally {
    clearTimeout(settle);
    for (const type of readyEvents) media.removeEventListener(type, onReady);
    media.removeEventListener('error', onError, true);
  }
}

export interface FontSource {
  /**
   * Family name to use in CSS. `document.fonts` is shared by every graphic
   * on the page, so prefix it with something of your own.
   */
  family: string;
  /** URL of the font file, usually `new URL('./font.woff2', import.meta.url)`. */
  url: string | URL;
  descriptors?: FontFaceDescriptors;
  /**
   * How long to wait, in ms. A renderer waits for `load()`, and DevTool's
   * check gives it 3 s in all. Default 2000, or the rest of `budget`.
   * Longer than 2^31 - 1 ms (24.8 days), or Infinity: no time limit.
   */
  timeoutMs?: number;
  /**
   * A load budget, in a graphic `graphic.loadBudget`: while it is open,
   * wait until it is spent rather than 2000 ms (or `timeoutMs`, if given
   * and sooner).
   */
  budget?: LoadBudget;
}

/**
 * Faces registered by any copy of this module on the page, by family, URL
 * and descriptors. Renderers import a graphic's module again for every
 * instance (DevTool adds `?componentId=N`), so module state would not be
 * shared between them; the window is.
 */
const registry = (): Map<string, FontFace> => {
  const key = Symbol.for('taktful.fonts');
  const holder = globalThis as unknown as Record<symbol, Map<string, FontFace>>;
  return (holder[key] ??= new Map());
};

/**
 * Register a font on `document.fonts` and wait for it to load, at most
 * `timeoutMs` or until `budget` is spent. Fonts declared with `@font-face` inside a shadow root are
 * ignored by browsers, so a graphic registers its fonts on the document.
 *
 * Never rejects: a font that fails or is slow must not keep a graphic off
 * air, so the text falls back to the next family in the CSS until the font
 * arrives. Resolves to the face once it has loaded, or undefined. A face that
 * failed is dropped, so the next instance tries again.
 */
export async function loadFont({
  family,
  url,
  descriptors = {},
  timeoutMs,
  budget,
}: FontSource): Promise<FontFace | undefined> {
  const faces = registry();
  const key = JSON.stringify([family, String(url), descriptors]);
  let face = faces.get(key);
  if (face?.status === 'error') {
    document.fonts.delete(face);
    faces.delete(key);
    face = undefined;
  }
  if (!face) {
    face = new FontFace(family, `url("${String(url)}")`, descriptors);
    faces.set(key, face);
    document.fonts.add(face);
  }
  // Loaded already, by an earlier instance: no wait, even with a budget
  // that is spent.
  if (face.status === 'loaded') return face;
  const { result, wait } = await waitFor(face.load(), `Font ${family}`, 2000, {
    timeoutMs,
    budget,
  });
  if (result.ok) return face;
  if (result.reason === 'failed') {
    console.warn(
      `Font ${family} failed to load from ${String(url)}`,
      result.error
    );
  } else if (!wait.byBudget) {
    // The budget's warning is waitFor()'s.
    console.warn(`Font ${family} not loaded within ${wait.ms} ms`);
  }
  return undefined;
}
