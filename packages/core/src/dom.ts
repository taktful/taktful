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
 * Only signals given to prepare() have an entry. Look it up after decode:
 * the action may have ended while the image loaded.
 */
export const preloadedImages = new WeakMap<AbortSignal, HTMLImageElement[]>();

/**
 * Load and decode a copy of the image. Resolves to whether the copy
 * decoded within `timeoutMs` (default 3000) and before `signal` aborted.
 * Never rejects.
 *
 * Pass the signal from `prepare()` so taktful keeps the decoded copy until
 * the action ends, or as long as a schedule keeps the result. Set `src` in
 * `render()`. The browser can reuse the copy for the same URL and request,
 * but Chrome 115 fetches again with `no-store` or the cache disabled (as
 * by Playwright routing). Meanwhile an existing `<img>` shows its previous
 * picture and a new one shows nothing.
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
  if (result.ok && signal) preloadedImages.get(signal)?.push(image);
  return result.ok;
}

/**
 * Whether `img` has a source: its own `src` or `srcset`, or a `<source>`
 * with a `srcset` in its `<picture>`.
 */
function imageHasSource(img: HTMLImageElement): boolean {
  if (img.getAttribute('src') || img.getAttribute('srcset')) return true;
  const picture = img.parentElement;
  return (
    picture?.localName === 'picture' &&
    [...picture.children].some(
      (child) => child.localName === 'source' && child.getAttribute('srcset')
    )
  );
}

/**
 * The source an image shows, or will: `currentSrc` once it has one, else
 * its `src`, its `srcset`, or its `<picture>`'s `srcset`s.
 */
function imageSourceOf(img: HTMLImageElement): string {
  if (img.currentSrc) return img.currentSrc;
  if (img.src) return img.src;
  if (img.srcset) return img.srcset;
  return [...(img.parentElement?.children ?? [])]
    .filter((child) => child.localName === 'source')
    .map((child) => child.getAttribute('srcset') ?? '')
    .join(', ');
}

/**
 * Whether a `loading="lazy"` image is drawn on screen, where the browser
 * loads it: rendered (not under `display: none`), its box in the viewport.
 * Off screen, the browser doesn't load it, and the frame doesn't show it.
 * An ancestor that clips it away isn't looked at: one hidden so may hold a
 * seek until the wait gives up on it.
 */
function onScreen(img: HTMLImageElement): boolean {
  if (img.getClientRects().length === 0) return false;
  const box = img.getBoundingClientRect();
  const view = img.ownerDocument.defaultView;
  return (
    box.right >= 0 &&
    box.bottom >= 0 &&
    box.left <= (view?.innerWidth ?? Infinity) &&
    box.top <= (view?.innerHeight ?? Infinity)
  );
}

/**
 * A copy of `img`, out of the page, that loads what it does: its
 * attributes (`src`, `srcset`, `sizes`, `crossorigin`, `loading`), in a
 * copy of its `<picture>` when it has one, so the browser picks the same
 * candidate. A copy of a `loading="lazy"` image doesn't load, out of the
 * page. Event handler attributes (`onload`, `onerror`, any `on…`) are left
 * out of the copy and its `<picture>`, so a handler the page wrote runs
 * only for the element in the page. A customized built-in (`<img is="…">`)
 * is copied as itself, so its constructor runs for the copy too.
 */
export function detachedCopy(img: HTMLImageElement): HTMLImageElement {
  const picture = img.parentElement;
  if (picture?.localName !== 'picture') {
    return withoutHandlers(img.cloneNode(false) as HTMLImageElement);
  }
  const index = [...picture.children].indexOf(img);
  const copy = withoutHandlers(picture.cloneNode(true) as Element);
  for (const child of copy.querySelectorAll('*')) withoutHandlers(child);
  return copy.children[index] as HTMLImageElement;
}

/** `el` without its event handler attributes (`on…`). */
function withoutHandlers<E extends Element>(el: E): E {
  for (const name of el.getAttributeNames()) {
    if (name.startsWith('on')) el.removeAttribute(name);
  }
  return el;
}

/**
 * The `<img>` elements in `root` and in the open shadow roots inside it to
 * wait for: with a source (`imageHasSource()`), not `complete` with a natural
 * size, not of a source in `skip`, not settled already for the source they
 * have now (`settled`), and, with `loading="lazy"`, on screen. `scopes`
 * gets `root` and each open shadow root found.
 */
function imagesToWaitFor(
  root: Element,
  skip: ReadonlySet<string>,
  settled: WeakMap<HTMLImageElement, string>,
  scopes: (Element | ShadowRoot)[] = []
): HTMLImageElement[] {
  const found: HTMLImageElement[] = [];
  const visit = (scope: Element | ShadowRoot) => {
    scopes.push(scope);
    for (const el of scope.querySelectorAll('*')) {
      if (el.localName === 'img') {
        const img = el as HTMLImageElement;
        if (
          imageHasSource(img) &&
          !(img.complete && img.naturalWidth > 0) &&
          !skip.has(imageSourceOf(img)) &&
          settled.get(img) !== imageSourceOf(img) &&
          (img.loading !== 'lazy' || onScreen(img))
        ) {
          found.push(img);
        }
      }
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(root);
  return found;
}

/** An image a wait gave up on: its source, and the element. */
export interface ImageGivenUp {
  source: string;
  image: HTMLImageElement;
}

/** The options of `imagesDecoded()`. */
export interface ImagesDecodedOptions {
  /** The longest wait, in ms. Default 3000. */
  timeoutMs?: number;
  /** Sources not to wait for: those an earlier wait gave up on. */
  skip?: ReadonlySet<string>;
  /** Ends the wait at once, resolving to `[]`. */
  signal?: AbortSignal;
}

/**
 * Wait until every image in `root` to wait for (`imagesToWaitFor()`) has
 * decoded or failed, at most `timeoutMs`. It follows the stage while it
 * waits: an image removed is no longer waited for, one added or given
 * another source is. A `decode()` that rejects counts as a failure only
 * for the source it was called for, and only once the image is `complete`
 * (broken): one that rejects before the image has loaded (Chrome 115, for
 * a lazy image not yet started) is called again after `load` or `error`.
 * `undefined` at once, with nothing to wait for, or with `signal` aborted.
 * Resolves to the images still not settled when the time ran out, with
 * their sources, or `[]`; never rejects.
 */
export function imagesDecoded(
  root: Element,
  { timeoutMs = 3000, skip = new Set(), signal }: ImagesDecodedOptions = {}
): Promise<ImageGivenUp[]> | undefined {
  /** Per image, the source whose decode has settled (resolved or failed). */
  const settled = new WeakMap<HTMLImageElement, string>();
  if (signal?.aborted) return undefined;
  if (imagesToWaitFor(root, skip, settled).length === 0) return undefined;
  return new Promise((resolve) => {
    /** Per image, the source a decode was started for. */
    const started = new WeakMap<HTMLImageElement, string>();
    /** The `load`/`error` listeners of images decoded again after them. */
    const retries = new Map<HTMLImageElement, () => void>();
    let done = false;
    const finish = (left: ImageGivenUp[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      observer.disconnect();
      signal?.removeEventListener('abort', abort);
      for (const [img, again] of retries) {
        img.removeEventListener('load', again);
        img.removeEventListener('error', again);
      }
      retries.clear();
      resolve(left);
    };
    const abort = () => finish([]);
    const check = () => {
      if (done) return;
      const scopes: (Element | ShadowRoot)[] = [];
      const waiting = imagesToWaitFor(root, skip, settled, scopes);
      if (waiting.length === 0) return finish([]);
      for (const scope of scopes) {
        observer.observe(scope, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['src', 'srcset', 'sizes', 'media', 'loading'],
        });
      }
      for (const img of waiting) {
        const source = imageSourceOf(img);
        if (started.get(img) === source) continue;
        started.set(img, source);
        const settle = () => {
          if (done) return;
          if (imageSourceOf(img) !== source) {
            // Rejected for a new source: that one is still to come.
          } else if (img.complete) {
            settled.set(img, source);
          } else {
            // Rejected before it loaded (Chrome 115, a lazy image not yet
            // started): decoded again once it has loaded or failed.
            if (retries.has(img)) return;
            const again = () => {
              img.removeEventListener('load', again);
              img.removeEventListener('error', again);
              retries.delete(img);
              started.delete(img);
              check();
            };
            retries.set(img, again);
            img.addEventListener('load', again);
            img.addEventListener('error', again);
            return;
          }
          check();
        };
        img.decode().then(settle, settle);
      }
    };
    const observer = new MutationObserver(check);
    const timer = timeAfter(timeoutMs, () =>
      finish(
        imagesToWaitFor(root, skip, settled).map((image) => ({
          source: imageSourceOf(image),
          image,
        }))
      )
    );
    signal?.addEventListener('abort', abort, { once: true });
    check();
  });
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
 *   budget, or `signal` aborting. Then make no `createMedia()` target on the
 *   element, and stop its load: a target waits for data before every seek
 *   (the docs' "Video" section).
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
 * An export plays no video. In non-real time, make no video and show an image
 * instead; one held paused shows whatever frame it has, which depends on its
 * load (the docs' "Video in an export" section).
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
