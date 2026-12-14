import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import type { CDPSession, Page, TestInfo, TestType } from '@playwright/test';
import type { GraphicsManifest } from 'ograf';
import { GRAPHIC_LIST, type GraphicList } from './graphic-list.ts';
import { outputName } from './output-name.ts';
import { configuredRoot, ROOT_METADATA } from './playwright-config.ts';
import type { RenderType, Resolution, ShadowMode } from './renderer.ts';

export { chunkName } from './chunk-name.ts';
export {
  playwrightConfig,
  type TaktfulPlaywrightConfig,
  type PlaywrightConfigOptions,
} from './playwright-config.ts';

/**
 * Playwright helpers for built graphics, served by `vite preview` with the
 * taktful plugin. The page at `/` is a blank 1920x1080 renderer; graphics
 * are imported from the output folder with `?componentId=N`, as DevTool does,
 * and mounted by the same code as the harness (renderer.ts).
 *
 *   const g = await mount(page, 'lower-third', { data: { name: 'Sam' } });
 *   await g.play({ skipAnimation: true });
 *   expect(await g.text('.name')).toBe('Sam');
 */

export interface MountOptions {
  /**
   * The output folder of `vite build`, relative to the working directory.
   * Default `dist` in the `root` given to `playwrightConfig()`, or in the
   * working directory without one.
   */
  outDir?: string;
  data?: unknown;
  shadowMode?: ShadowMode;
  renderType?: RenderType;
  resolution?: Resolution;
  /** Mount next to the graphics already on the page instead of a new page. */
  append?: boolean;
  /**
   * With false, neither mounting nor any MountedGraphic call gives the
   * page a user gesture. Unless you append, mount opens a new document.
   * Clicks, page.evaluate() and Playwright screenshots activate it. Test
   * autoplay before those calls, or capture with g.screenshot(). Check
   * activation with g.host(() => navigator.userActivation.hasBeenActive).
   * Chromium only. Use JSON arguments and results. An omitted argument
   * stays undefined. NaN and infinities become null in arguments and
   * undefined when returned on their own, as does a returned -0.
   * Default true.
   */
  userGesture?: boolean;
  /**
   * `'manual'`: the graphic gets a clock the test moves with `advance()`
   * (renderer.ts manualClock(), as `renderCharacteristics.v_clock`), for
   * graphics that run on one, such as tempo's.
   */
  clock?: 'manual';
  /**
   * With `clock: 'manual'`: the clock's frame interval in ms. Default 20
   * (50 fps); `1000 / 60` for 60 fps. `advance(to)` paints frames only on
   * this grid, none at a `to` off it.
   */
  frameMs?: number;
  /**
   * Tempo graphics, test only: `checkpoints` as
   * `renderCharacteristics.v_tempoCheckpoints` (`'watch'` watches the
   * stage around every hook call; `'check'` also builds every export frame
   * from the load and checks the candidates), and `probe: true` for a
   * `v_tempoProbe` that keeps the candidate count and the drops, read with
   * `tempoProbe()`. See docs/pages/tempo-graphics.html, "Finding a break".
   *
   * A non-real-time mount watches the hooks by default, so a hook that
   * writes the stage fails its seek, naming the graphic and the hook (a
   * `prepare()` that writes it before its first `await` fails
   * `schedule()`). The test may write the stage between seeks (to mark
   * elements, or to set a value before a screenshot): that is not checked,
   * and neither is a write deferred by a hook or made by `prepare()` after
   * an `await`. `checkpoints: 'watch'` watches the stage between calls into
   * the graphic too, as `ografLiveEqualsExport()` does, so such a write
   * fails the next call into the graphic (a seek, `schedule()`, `planned()`),
   * and so does the test's own.
   * `stageWatch: false` turns the watch off, for a test that needs a
   * hook's write; it cannot go with `checkpoints`, which watches the stage.
   * A non-real-time mount checks kept loops either way (a seek where a
   * loop an update kept animates elements none of which is in the page
   * fails, docs/pages/tempo-graphics.html, "Finding a break").
   */
  tempo?: {
    checkpoints?: 'check' | 'watch';
    probe?: boolean;
    stageWatch?: boolean;
  };
  /**
   * The media guard, on by default in a non-real-time mount, whatever
   * drives the graphic: after each seek (`goToTime()`, also called on the
   * element in `page.evaluate()`), every `<video>` and `<audio>` in the
   * graphic, its shadow root and the shadow roots inside it must be paused.
   * A playing one fails the seek, which answers 500 with the element named,
   * as a stage-watch failure does. On a manual-clock mount (`clock:
   * 'manual'`) it is on too: a playing one after `advance()` makes it
   * throw. A playing video moves on its own clock, which no seek sets and
   * the stage watch cannot see (`play()`, `pause()` and `currentTime`
   * write no attribute), so the export would show another frame than live.
   * Drive media from the timeline with `createMedia()`, which seeks it to
   * each frame there (the docs' "Video" section). Holding it paused in
   * non-real time is not enough: a manual-clock mount given no
   * `renderType`, as the conformance tests' is, loads the graphic with
   * `'realtime'`, so a video it starts with `play()` in real time plays
   * there and fails the test. Not checked: closed shadow roots, and media
   * not in the page. There is no guard in production.
   *
   * `mediaGuard: false` turns it off, for a test that means a graphic to
   * play media in non-real time.
   */
  mediaGuard?: boolean;
}

/** What a tempo graphic handed its probe: see MountOptions' `tempo`. */
export interface TempoProbeRecord {
  /** Candidates after the load in the plan last made; undefined before one. */
  candidates?: number;
  /** Each drop: the time sought, the error's message, and whether the build from the load threw too. */
  drops: { at: number; error: string; loadThrew: boolean }[];
}

/** A graphic mounted in the page, and the OGraf calls to make on it. */
export interface MountedGraphic {
  readonly id: string;
  /**
   * The graphic's index in `window.__graphics`, the page's list of the
   * graphics mounted on it, for a test that makes many calls and reads in
   * one `page.evaluate(fn, arg)` rather than a round trip each:
   *
   *   await page.evaluate(
   *     async ({ index, times }) => {
   *       const graphic = window.__graphics[index];
   *       for (const timestamp of times) await graphic.goToTime({ timestamp });
   *     },
   *     { index: g.index, times }
   *   );
   */
  readonly index: number;
  /** What `load()` resolved to. */
  readonly loadResult: unknown;
  /** Calls to `customElements.define` while the module was imported. */
  readonly selfDefined: string[];
  /**
   * The actions, and every call below that gives what the graphic
   * answered (`goToTime()`, `call()`, `begin()` and `settled()`, `keys()`,
   * `timed()`, `together()`), give the answer in its JSON form, taken in
   * the page (answerForm(): `toJSON()` called, so a Date is its date
   * string; an Error, unless its `toJSON()` gives something else, as its
   * name and message).
   */
  play(params?: object): Promise<unknown>;
  stop(params?: object): Promise<unknown>;
  update(data: unknown, params?: object): Promise<unknown>;
  custom(id: string, payload?: unknown, params?: object): Promise<unknown>;
  schedule(entries: unknown[]): Promise<unknown>;
  /**
   * What the graphic's `goToTime()` answers, a failed seek included: a seek
   * the stage watch or the media guard fails answers other than 200, and
   * what the graphic shows after it can't be relied on (it may still show
   * the frame before, or a frame drawn before the check failed), so what
   * the test reads or screenshots next may not be the frame for that time.
   * A seek at or after a scheduled action the graphic refused answers that
   * refusal (a 4xx), with the frame drawn. Check the status:
   *
   *   expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
   *
   * A failed seek whose answer the test never reads (no property's value
   * looked at, by `expect()`, `JSON.stringify()`, `console.log()` or
   * otherwise) is printed as a warning when the page closes, which is as
   * the test ends for Playwright's `page`. Its truthiness and its keys
   * alone don't count as reading it; `toBe()` on the whole answer counts
   * only where the matcher reads its values (Playwright's does, Vitest's
   * doesn't). A seek made on the element inside `page.evaluate()` is not
   * watched.
   */
  goToTime(timestamp: number): Promise<unknown>;
  dispose(): Promise<unknown>;
  /** Any method by name. */
  call(method: string, params?: unknown): Promise<unknown>;
  /**
   * A call's result with the keys of the object as the page saw it:
   * Playwright drops keys whose value is undefined.
   */
  keys(
    method: string,
    params?: unknown
  ): Promise<{ result: unknown; keys: string[] }>;
  /**
   * A call's result, how long it took in ms, and the longest gap between
   * animation frames while it ran (a stall shows as a gap). Starts from a
   * fresh frame, so every frame callback (GSAP's tick) has run.
   */
  timed(
    method: string,
    params?: unknown
  ): Promise<{ ms: number; result: unknown; frameGap: number }>;
  /** Several calls without waiting between them; resolves with every result. */
  together(calls: [method: string, params?: unknown][]): Promise<unknown[]>;
  /**
   * What the graphic shows: every attribute (sorted by name), inline styles
   * (sorted, an empty `style` attribute as none, see frameOf()), the
   * computed values of what animations not running animate (Web Animations
   * write no attribute; pseudo-elements included), text and canvas pixels
   * of every element in its shadow root, and each `<video>` and `<audio>`'s
   * `currentTime` and `paused`, once a media target's verdicts have settled.
   * Screenshots are not exact enough to compare frames: Chromium rasters a
   * layer differently the first time it is composited. Two equal frames of
   * a media element on a manual clock say it was sought to the same time,
   * not that the same picture was painted; and they test neither follow
   * mode (a real clock) nor sound.
   */
  frame(): Promise<string>;
  /**
   * A PNG of the viewport at the page's scale. By default this calls
   * page.screenshot(). With userGesture: false it waits for fonts and
   * captures through DevTools without activating the page. The font
   * wait rejects after 30 seconds or the page's default timeout, whichever
   * comes first. A timeout of zero leaves the 30-second limit.
   * A gesture-free capture keeps its own copy of the emulated viewport.
   * It follows page.setViewportSize() on that page by wrapping the method
   * at the first capture, so call it on the page: a reference taken before
   * then isn't followed. Playwright's report then places that step in this
   * file. It does not track other changes to device metrics, such as
   * emulation in another DevTools session.
   * Await a screenshot or page.setViewportSize() before starting the other.
   * If they overlap, the screenshot can leave the page at the old size.
   */
  screenshot(): Promise<Buffer>;
  /**
   * Start a call without waiting for it, for a graphic on a manual clock,
   * whose animations end only as the clock moves; `settled()` gives what
   * each call started this way resolved to, in order.
   */
  begin(method: string, params?: unknown): Promise<void>;
  settled(): Promise<unknown[]>;
  /**
   * The calls started with `begin()` that have not resolved after `waitMs`
   * real ms (default 500), by their index in the order they were started.
   * On a manual clock a call still animating resolves only when the clock
   * moves, so `settled()` would wait for ever.
   */
  pending(waitMs?: number): Promise<number[]>;
  /**
   * Move a manual clock (`clock: 'manual'`) to `to` ms, and return the
   * frames painted on the way: each frame's time and what the graphic
   * showed (as `frame()` gives it), read as it was painted. Frames are
   * painted only on the clock's grid (`frameMs`): none at a `to` off it.
   *
   * `holdFrame: true` stops before the frame at `to`: the next `advance()`
   * paints it first, so a call started in between (`begin()`) is drawn in
   * it, as export draws an action at its time. `ografLiveEqualsExport()`
   * begins each action so.
   */
  advance(
    to: number,
    options?: { holdFrame?: boolean }
  ): Promise<[time: number, frame: string][]>;
  /**
   * Run `fn` in the page on the element matching `selector` in the shadow
   * root, and give what it returns (awaited when a promise). `fn` is sent
   * as its source text, so the variables it closes over do not reach it:
   * pass what it needs as `arg`, its second argument. `arg` and the result
   * use Playwright's `page.evaluate(fn, arg)` types by default. With
   * `userGesture: false` use JSON values. An omitted or undefined `arg`
   * still takes the callback's default. NaN and infinities arrive as
   * null in arguments and give undefined as the whole result.
   *
   *   const width = 200;
   *   await g.eval('.bar', (el, w) => el.offsetWidth === w, width);
   */
  eval<T>(selector: string, fn: (el: HTMLElement) => T): Promise<Awaited<T>>;
  eval<T, Arg>(
    selector: string,
    fn: (el: HTMLElement, arg: Arg) => T,
    arg: Arg
  ): Promise<Awaited<T>>;
  /**
   * Run `fn` in the page on the graphic's element itself, as `eval()` runs
   * it on an element in the shadow root: sent as source text, with `arg`
   * as its second argument. The same JSON limits as for `eval()` apply
   * with `userGesture: false`.
   */
  host<T>(fn: (el: HTMLElement) => T): Promise<Awaited<T>>;
  host<T, Arg>(
    fn: (el: HTMLElement, arg: Arg) => T,
    arg: Arg
  ): Promise<Awaited<T>>;
  opacity(selector: string): Promise<number>;
  text(selector: string): Promise<string | undefined>;
  /** What the graphic handed `v_tempoProbe`, when mounted with `tempo.probe`. */
  tempoProbe(): Promise<TempoProbeRecord | undefined>;
}

interface TestWindow {
  __tempoProbes?: Record<number, TempoProbeRecord>;
  __graphics?: Record<string, (params: unknown) => Promise<unknown>>[];
  __clocks?: Record<number, import('./renderer.ts').ManualClock>;
  __begun?: Record<number, Promise<unknown>[]>;
  /** A manual-clock mount's prepares running, from `v_prepareProbe`. */
  __prepares?: Record<number, Set<Promise<unknown>>>;
}

/**
 * What a graphic shows: see MountedGraphic.frame(). Runs in the page, as
 * its source (so it holds every helper it uses); exported for its tests.
 *
 * Tempo's read (§7, "Export"): a canvas whose `drawFailure` gives an error
 * throws first, before any pixels; then the keyed canvases' verdicts
 * (`drawVerdict`, §5.3.1) are taken, every canvas's pixels read and the
 * verdicts taken again, in one turn. A verdict that changed means a hook
 * drew during the read: it reads again, at most three times in all. With
 * no keyed canvas the frame comes back at once, as a string, and no
 * verdict is taken; otherwise a promise of it, which throws for the first
 * verdict, in the order of the canvases, that is a failure.
 *
 * A `<video>` or `<audio>` with a verdict (a media target's) is settled
 * first, as the seek check settles canvases: its verdicts are captured and
 * awaited, a failure throws, the elements are listed again and their
 * verdicts captured; a changed one is waited on again, at most three
 * times, then each one's `drawFailure` is read. Only then is the frame
 * read. Each media element's `currentTime` and `paused` are in the frame.
 */
export function frameOf(graphic: HTMLElement): string | Promise<string> {
  const root = graphic.shadowRoot;
  if (!root) return '';
  /**
   * What animations show that write no attribute (Web Animations), per
   * element and pseudo-element: the computed value of each property they
   * animate. Not running ones, which move with the clock (CSS animations,
   * a whileOnAir loop): a frame is what the time alone decides. Collected
   * for each read, so a read again after a hook drew describes that read.
   */
  const animationsOf = () => {
    const animated = new Map<Element, Map<string, Set<string>>>();
    for (const animation of root.getAnimations()) {
      const effect = animation.effect;
      if (
        animation.playState === 'running' ||
        !(effect instanceof KeyframeEffect) ||
        !effect.target
      ) {
        continue;
      }
      const pseudos = animated.get(effect.target) ?? new Map();
      animated.set(effect.target, pseudos);
      const names = pseudos.get(effect.pseudoElement ?? '') ?? new Set();
      pseudos.set(effect.pseudoElement ?? '', names);
      for (const keyframe of effect.getKeyframes()) {
        for (const name of Object.keys(keyframe)) {
          if (
            !['offset', 'computedOffset', 'easing', 'composite'].includes(name)
          ) {
            names.add(name);
          }
        }
      }
    }
    return animated;
  };
  const css = (name: string) =>
    name.startsWith('--')
      ? name
      : name === 'cssFloat'
        ? 'float'
        : name === 'cssOffset'
          ? 'offset'
          : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const shown = (
    animated: Map<Element, Map<string, Set<string>>>,
    el: Element
  ) =>
    [...(animated.get(el) ?? new Map<string, Set<string>>())]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pseudo, names]) => {
        const style = getComputedStyle(el, pseudo || null);
        return `${pseudo}{${[...names]
          .map(css)
          .sort()
          .map((name) => `${name}:${style.getPropertyValue(name)}`)
          .join(';')}}`;
      })
      .join('');
  /**
   * The inline declarations, sorted: their order follows the history of
   * writes (a declaration removed and written again goes last), which a
   * library that writes only what changed (tempo) does not repeat, and it
   * changes nothing on screen. Whether the attribute is there at all is
   * kept, except that an empty one (nothing but whitespace and semicolons,
   * such as the `""` an element keeps once its last inline property is
   * cleared) counts as none: a render that sets an inline property and
   * clears it leaves `style=""`, and export, which renders later data
   * first, can have that where live has no attribute (issue 1, item 54).
   * A stylesheet that selects `[style]` can tell them apart; a frame does
   * not.
   */
  const inline = (el: Element) => {
    const style = (el as Partial<ElementCSSInlineStyle>).style;
    const text = el.getAttribute('style');
    if (text === null || /^[\s;]*$/.test(text)) return '';
    if (!style) return text;
    return `{${[...style]
      .map(
        (name) =>
          `${name}: ${style.getPropertyValue(name)}${
            style.getPropertyPriority(name) ? ' !important' : ''
          }`
      )
      .sort()
      .join('; ')}}`;
  };
  /** Every attribute but `style`, sorted by name (an image's URL, `attr:`). */
  const attributes = (el: Element) =>
    [...el.attributes]
      .filter((a) => a.name !== 'style')
      .map((a) => `${a.name}=${JSON.stringify(a.value)}`)
      .sort()
      .join(' ');
  /** A failure's message, made so that reading it cannot throw (§7). */
  const safeMessage = (failure: unknown) => {
    try {
      return failure instanceof Error
        ? String(failure.message)
        : String(failure);
    } catch {
      return `a thrown ${typeof failure} whose message cannot be read`;
    }
  };
  const nameOf = (el?: Element) =>
    !el || el.localName === 'canvas' ? 'a canvas' : `a <${el.localName}>`;
  const failed = (failure: unknown, el?: Element) =>
    new Error(
      `frame(): ${nameOf(el)} does not show its current frame: ${safeMessage(failure)}`,
      { cause: failure }
    );
  const FAILURE = Symbol.for('tempo.drawFailure');
  const VERDICT = Symbol.for('tempo.drawVerdict');
  /**
   * The verdict of each keyed canvas among `canvases`, taken now. The
   * method is looked up once per canvas in each capture, and called on the
   * canvas: a hook may install a new one when it draws.
   */
  const verdicts = (canvases: Element[]) => {
    const taken = new Map<Element, unknown>();
    for (const canvas of canvases) {
      const method = (canvas as unknown as Record<symbol, unknown>)[VERDICT];
      if (typeof method === 'function') {
        taken.set(canvas, Reflect.apply(method, canvas, []));
      }
    }
    return taken;
  };
  const text = (animated: Map<Element, Map<string, Set<string>>>) => {
    return [...root.querySelectorAll('*')]
      .map((el) =>
        [
          attributes(el),
          inline(el),
          shown(animated, el),
          el instanceof HTMLCanvasElement
            ? el.toDataURL()
            : el.children.length
              ? ''
              : el.textContent,
          el.localName === 'video' || el.localName === 'audio'
            ? `currentTime=${(el as HTMLMediaElement).currentTime};paused=${(el as HTMLMediaElement).paused}`
            : '',
        ].join('|')
      )
      .join('\n');
  };
  const media = () => [...root.querySelectorAll('video, audio')];
  /** The verdicts taken now of the media elements that have one. */
  const mediaVerdicts = () => verdicts(media());
  const differs = (a: Map<Element, unknown>, b: Map<Element, unknown>) => {
    if (a.size !== b.size) return true;
    for (const [el, p] of b) if (a.get(el) !== p) return true;
    return false;
  };
  const keptDrawing = () =>
    new Error('frame(): a media element kept drawing while it was read');
  /**
   * The media verdicts awaited, a failure thrown, the elements listed again
   * and their verdicts taken; a changed one is waited on again. Gives the
   * verdicts it ended with. `waits` counts across the whole read.
   */
  const settleMedia = async (
    first: Map<Element, unknown>,
    waits: { n: number }
  ): Promise<Map<Element, unknown>> => {
    let keyed = first;
    for (;;) {
      if (++waits.n > 3) throw keptDrawing();
      const list = await Promise.all(keyed.values());
      const at = list.findIndex(Boolean);
      if (at >= 0) throw failed(list[at], [...keyed.keys()][at]);
      const next = mediaVerdicts();
      const changed = differs(keyed, next);
      keyed = next;
      if (!changed) return keyed;
    }
  };
  const keyedMedia = mediaVerdicts();
  if (keyedMedia.size > 0) {
    const waits = { n: 0 };
    return settleMedia(keyedMedia, waits).then((settled) =>
      readFrame(settled, waits)
    );
  }
  return readFrame(keyedMedia, { n: 0 });

  /**
   * The frame read, with the media checked again around it: a media
   * failure after the animations are collected throws, and a media verdict
   * other than the settled one (a draw during the read) is settled and the
   * frame read again.
   */
  function readFrame(
    settled: Map<Element, unknown>,
    waits: { n: number }
  ): string | Promise<string> {
    const mediaAgain = (): Promise<string> =>
      settleMedia(mediaVerdicts(), waits).then((next) =>
        readFrame(next, waits)
      );
    for (let read = 1; ; read++) {
      // The animations are collected first, as on main: reading an effect's
      // keyframes may record a failure a canvas's drawFailure then gives.
      const animated = animationsOf();
      for (const el of media()) {
        const failure = (el as unknown as Record<symbol, unknown>)[FAILURE];
        if (failure) throw failed(failure, el);
      }
      if (differs(settled, mediaVerdicts())) return mediaAgain();
      const canvases = [...root!.querySelectorAll('canvas')];
      // A canvas whose drawFailure gives an error is not a draw of its
      // current properties (§5.3.1, §7): never passed as a frame. Checked
      // before any pixels, so a failure beside a tainted canvas is thrown,
      // not the SecurityError.
      for (const el of canvases) {
        const failure = (el as unknown as Record<symbol, unknown>)[FAILURE];
        if (failure) throw failed(failure, el);
      }
      const before = verdicts(canvases);
      const frame = text(animated);
      // A media draw during the read: what was read may not be its frame.
      if (differs(settled, mediaVerdicts())) return mediaAgain();
      if (before.size === 0) return frame;
      // Taken again in the same turn: the verdicts belong to these pixels
      // unless a hook drew during the read.
      const after = verdicts(canvases);
      let same = after.size === before.size;
      for (const [canvas, p] of after)
        if (before.get(canvas) !== p) same = false;
      if (same) {
        return Promise.all(after.values()).then((list) => {
          const at = list.findIndex(Boolean);
          if (at >= 0) throw failed(list[at], [...after.keys()][at]);
          return frame;
        });
      }
      if (read === 3) {
        throw new Error('frame(): a canvas kept drawing while it was read');
      }
    }
  }
}

/**
 * The `<video>` and `<audio>` elements that are playing in a graphic: in
 * its element, its shadow root and the shadow roots inside them, open ones
 * only. Each is named by its tag, id, classes and source, and where it is.
 * Runs in the page, as its source, for the media guard (MountOptions'
 * `mediaGuard`); exported for its tests.
 */
export function playingMediaOf(graphic: Element): string[] {
  const playing: string[] = [];
  const name = (el: Element) => {
    const media = el as HTMLMediaElement;
    const id = el.id ? `#${el.id}` : '';
    const classes = [...el.classList].map((c) => `.${c}`).join('');
    const src =
      media.currentSrc ||
      el.getAttribute('src') ||
      el.querySelector('source')?.getAttribute('src') ||
      '';
    return `<${el.localName}${id}${classes}>${src ? ` (${src.split('/').pop()})` : ''}`;
  };
  const visit = (root: Element | ShadowRoot, where: string) => {
    for (const el of root.querySelectorAll('*')) {
      if (
        (el.localName === 'video' || el.localName === 'audio') &&
        !(el as HTMLMediaElement).paused
      ) {
        playing.push(`${name(el)}${where}`);
      }
      if (el.shadowRoot) {
        // Innermost host first, out to the graphic.
        visit(el.shadowRoot, ` in the shadow root of ${name(el)}${where}`);
      }
    }
  };
  visit(graphic, '');
  if (graphic.shadowRoot) visit(graphic.shadowRoot, '');
  return playing;
}

/**
 * Why the media guard fails a seek to `timestamp`, or with `advance` a
 * manual clock's advance() to it: see `mediaGuard`.
 */
export function mediaGuardMessage(
  id: string,
  timestamp: unknown,
  playing: string[],
  advance = false
): string {
  const one = playing.length === 1;
  return (
    `taktful/testing: "${id}": ${playing.join(', ')} ${one ? 'is' : 'are'} playing after ${advance ? 'advance() to' : 'the seek to'} ${String(timestamp)} ms. ` +
    (advance
      ? 'A manual clock is not real time: it draws the frame its time gives, and playing media moves on a clock of its own, which the manual clock does not move, so a frame would not be what the time gives. '
      : 'A seek in non-real time draws the frame its time gives, and playing media moves on a clock of its own, which no seek sets and the stage watch cannot see, so the export would show another frame than live. ') +
    'Drive the media from the timeline with createMedia(), which seeks it to each frame where the clock is not real time (the docs, "Video"). ' +
    (advance
      ? "Holding it paused in non-real time is not enough: a manual-clock mount given no renderType, as the conformance tests' is, loads the graphic with renderType 'realtime', so a video it starts with play() in real time plays there. "
      : '') +
    'Or mount with mediaGuard: false in a test that means it.'
  );
}

const manifests = new Map<string, GraphicsManifest>();

/**
 * The output folder the helpers read when given none: `dist` in the Vite
 * root `playwrightConfig({ root })` gave, wherever the tests run from, or
 * `dist` in the working directory when no root was given (or calls gave
 * different ones).
 */
function defaultOutDir(): string {
  return resolve(configuredRoot() ?? '', 'dist');
}

/**
 * The manifest of a built graphic, from `outDir`, relative to the working
 * directory. Default `dist` in the `root` given to `playwrightConfig()`, or
 * in the working directory without one.
 */
export function readManifest(
  id: string,
  outDir = defaultOutDir()
): GraphicsManifest {
  const file = resolve(outDir, `${outputName(id)}.ograf.json`);
  let manifest = manifests.get(file);
  if (!manifest) {
    manifest = JSON.parse(readFileSync(file, 'utf8')) as GraphicsManifest;
    manifests.set(file, manifest);
  }
  return manifest;
}

/**
 * The warning for a seek of `id` to `timestamp` that answered `result`,
 * other than 200, and that the test never read (MountedGraphic's
 * `goToTime()`). Exported for its tests.
 */
export function unreadSeekMessage(
  id: string,
  timestamp: number,
  result: unknown
): string {
  return (
    `taktful/testing: "${id}": goToTime(${timestamp}) answered ${JSON.stringify(result)}, and the test never read the answer. ` +
    "A seek answers other than 200 when it failed, and then what the graphic shows can't be relied on (it may still show the frame before the seek), or, with the frame drawn, when the time is at or after a scheduled action the graphic refused; either way what the test read or screenshotted after it may not be what it expected. " +
    'Check what goToTime() answers: expect(await g.goToTime(t)).toMatchObject({ statusCode: 200 }).'
  );
}

/** Per page, the failed seeks the page warns of when it closes, unread. */
const failedSeeks = new WeakMap<Page, { read: boolean; message: string }[]>();

/**
 * A seek's answer as the test gets it: the answer itself, or for a failed
 * seek (a plain object whose `statusCode` is not 200) a plain object with
 * the same properties, each a getter that marks it read; the page warns of
 * each one unread when it closes. It clones, spreads, compares and turns
 * into JSON as the answer does, and `console.log()` shows it as the answer
 * (which counts as reading it). Awaiting it looks for a `then` it doesn't
 * have, which is not counted, and neither is a look at its keys alone, its
 * truthiness or its identity (a `toBe` that doesn't read the values).
 */
function watchedSeek(
  page: Page,
  id: string,
  timestamp: number,
  result: unknown
): unknown {
  if (
    result === null ||
    typeof result !== 'object' ||
    Object.getPrototypeOf(result) !== Object.prototype ||
    (result as { statusCode?: unknown }).statusCode === 200
  ) {
    return result;
  }
  const seek = {
    read: false,
    message: unreadSeekMessage(id, timestamp, result),
  };
  let list = failedSeeks.get(page);
  if (!list) {
    const seeks: (typeof seek)[] = [];
    list = seeks;
    failedSeeks.set(page, seeks);
    page.once('close', () => {
      for (const s of seeks) if (!s.read) console.warn(s.message);
    });
  }
  list.push(seek);
  const answer: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    Object.defineProperty(answer, key, {
      enumerable: true,
      configurable: true,
      get() {
        seek.read = true;
        return value;
      },
      // A write by the test reads it too, and leaves a plain property.
      set(written: unknown) {
        seek.read = true;
        Object.defineProperty(answer, key, {
          value: written,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
    });
  }
  // Not enumerable, so no copy, clone or comparison sees it.
  Object.defineProperty(answer, Symbol.for('nodejs.util.inspect.custom'), {
    value: () => {
      seek.read = true;
      return { ...answer };
    },
  });
  return answer;
}

/**
 * The tempo options mount() hands the page: `hooksOnly` when it set
 * `'watch'` itself (`v_tempoStageWatch: 'hooks'`, the hooks watched and
 * not the stage between calls); `keptLoops` in non-real time without
 * `checkpoints` (`v_tempoKeptLoops: 'check'`, the kept-loop check alone).
 */
type TempoHanded = Omit<NonNullable<MountOptions['tempo']>, 'stageWatch'> & {
  hooksOnly?: true;
  keptLoops?: true;
};

type Evaluate = <A, R>(fn: (arg: A) => R | Promise<R>, arg: A) => Promise<R>;

// Playwright gives even a read a user gesture. Use one DevTools session
// per page for the mount and all its calls. It closes with the page.
const sessions = new WeakMap<Page, Promise<CDPSession>>();

function sessionFor(page: Page): Promise<CDPSession> {
  let session = sessions.get(page);
  if (!session) {
    session = page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  return session;
}

function withoutGesture(
  cdp: CDPSession,
  options?: { timeout: number; signal: AbortSignal }
): Evaluate {
  return async (fn, arg) => {
    // Parse the argument as JSON, so even "__proto__" is an ordinary key.
    const json = JSON.stringify(JSON.stringify(arg));
    const { result, exceptionDetails } = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(${fn})(JSON.parse(${json}))`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: false,
      },
      options
    );
    if (exceptionDetails) {
      const { exception, text } = exceptionDetails;
      throw new Error(
        exception?.description ?? String(exception?.value ?? text)
      );
    }
    return result.value;
  };
}

async function waitForFonts(page: Page, cdp: CDPSession): Promise<void> {
  // Playwright's screenshot preparation activates the page. Wait for fonts
  // over DevTools instead. A CDP command has no page timeout, so also wait
  // for the page to close (which observes that timeout). Cancel the other
  // wait whichever finishes first.
  const controller = new AbortController();
  const { signal } = controller;
  try {
    const evaluate = withoutGesture(cdp, { timeout: 30_000, signal });
    await Promise.race([
      evaluate(async () => {
        await document.fonts.ready;
      }, null),
      page.waitForEvent('close', { signal }).then(() => {
        throw new Error('screenshot: the page closed while waiting for fonts');
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(
        "screenshot: timed out before the page's fonts had loaded",
        { cause: error }
      );
    }
    throw error;
  } finally {
    controller.abort();
  }
}

async function viewportScreenshot(
  page: Page,
  cdp: CDPSession
): Promise<Buffer> {
  await waitForFonts(page, cdp);

  const viewport = page.viewportSize();
  if (viewport) await mirrorViewport(page, cdp, viewport);
  // With a native window there are no device metrics to emulate. A clip
  // would clear the page's pinch zoom when Chromium restores the window.
  const { data } = await cdp.send('Page.captureScreenshot', {
    clip: viewport ? await viewportClip(cdp, viewport) : undefined,
  });
  return Buffer.from(data, 'base64');
}

const watchingViewport = new WeakSet<CDPSession>();

async function mirrorViewport(
  page: Page,
  cdp: CDPSession,
  viewport: { width: number; height: number }
) {
  // Chromium restores the capturing session's device metrics after a
  // clipped screenshot. This session starts without Playwright's overrides,
  // so give it the same viewport, screen and device scale before capturing.
  const evaluate = withoutGesture(cdp);
  const metrics = await evaluate(
    () => ({
      mobile: 'orientation' in window,
      deviceScaleFactor: devicePixelRatio,
      screenWidth: screen.width,
      screenHeight: screen.height,
      screenOrientation: {
        angle: screen.orientation.angle,
        type: screen.orientation.type.replace(/-./, (s) =>
          s[1]!.toUpperCase()
        ) as `${'portrait' | 'landscape'}${'Primary' | 'Secondary'}`,
      },
    }),
    null
  );
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    ...viewport,
    ...metrics,
  });

  // Chromium replays each session's override on a new renderer. Clearing
  // ours would also turn off Playwright's emulation on the current page.
  // Update our copy before setViewportSize() returns, even when only
  // the screen changes. A new document can read it on its first line.
  if (watchingViewport.has(cdp)) return;
  watchingViewport.add(cdp);
  const { mobile, deviceScaleFactor } = metrics;
  const setViewportSize = page.setViewportSize;
  page.setViewportSize = async function (this: Page, size) {
    const { width, height } = size;
    const result = await setViewportSize.call(this, size);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      mobile,
      deviceScaleFactor,
      screenWidth: width,
      screenHeight: height,
      screenOrientation: {
        angle: mobile && width > height ? 90 : 0,
        type:
          mobile && width <= height ? 'portraitPrimary' : 'landscapePrimary',
      },
    });
    return result;
  };
}

async function viewportClip(
  cdp: CDPSession,
  viewport: { width: number; height: number }
) {
  // As in Playwright, clip to whole pixels in the visual viewport and
  // scale back up by the pinch zoom. Chromium applies the device scale.
  const { width, height } = viewport;
  const { visualViewport: view } = await cdp.send('Page.getLayoutMetrics');
  return {
    x: view.pageX,
    y: view.pageY,
    width: Math.floor(width / view.scale + 1e-3),
    height: Math.floor(height / view.scale + 1e-3),
    scale: view.scale,
  };
}

/** Load a built graphic into the renderer page and return a handle to it. */
export async function mount(
  page: Page,
  id: string,
  {
    outDir,
    append = false,
    userGesture = true,
    mediaGuard,
    ...options
  }: MountOptions = {}
): Promise<MountedGraphic> {
  if (options.frameMs !== undefined) {
    if (options.clock !== 'manual') {
      throw new Error(`mount: frameMs is for clock: 'manual'`);
    }
    if (!(options.frameMs > 0 && Number.isFinite(options.frameMs))) {
      throw new Error(
        `mount: frameMs ${options.frameMs} is not a positive number of ms`
      );
    }
  }
  const { stageWatch, ...given } = options.tempo ?? {};
  if (stageWatch === false && given.checkpoints) {
    throw new Error(
      `mount: tempo.checkpoints '${given.checkpoints}' watches the stage, so it cannot go with stageWatch: false`
    );
  }
  // The hooks watched in non-real time unless the test turns it off; the
  // stage between calls only when the test asks for 'watch' itself, as the
  // test may write it between seeks.
  const watched: TempoHanded =
    options.renderType === 'non-realtime' &&
    stageWatch !== false &&
    !given.checkpoints
      ? { ...given, checkpoints: 'watch', hooksOnly: true }
      : given;
  // Kept loops are checked in non-real time whatever the stage watch is:
  // the test mode checks them, and without it (stageWatch: false) the
  // check is asked for alone.
  const tempo: TempoHanded =
    options.renderType === 'non-realtime' && !watched.checkpoints
      ? { ...watched, keptLoops: true }
      : watched;
  // The media guard: in non-real time, unless the test turns it off.
  const guard =
    options.renderType === 'non-realtime' && mediaGuard !== false
      ? {
          id,
          playing: playingMediaOf.toString(),
          message: mediaGuardMessage.toString(),
        }
      : undefined;
  // On a manual clock: checked after each advance().
  const advanceGuard =
    options.clock === 'manual' && mediaGuard !== false
      ? {
          id,
          playing: playingMediaOf.toString(),
          message: mediaGuardMessage.toString(),
        }
      : null;
  const { main } = readManifest(id, outDir);
  if (!append) await page.goto('/');
  const cdp = userGesture ? undefined : await sessionFor(page);
  const evaluate: Evaluate = cdp
    ? withoutGesture(cdp)
    : page.evaluate.bind(page);
  const { index, loadResult, selfDefined } = await evaluate(
    async ({ main, clock: clockMode, frameMs, tempo, guard, ...rest }) => {
      // Not import(): emitting the published package, tsc wraps an import()
      // of a computed specifier in a helper of this module's, which the
      // page, where this function runs, does not have.
      const load = new Function('url', 'return import(url)') as (
        url: string
      ) => Promise<unknown>;
      const rendererUrl = '/__taktful/renderer.mjs';
      const { mountGraphic, manualClock } = (await load(
        rendererUrl
      )) as typeof import('./renderer.ts');
      const clock = clockMode === 'manual' ? manualClock(frameMs) : undefined;
      // A graphic must leave defining its element to the renderer.
      const selfDefined: string[] = [];
      const define = customElements.define.bind(customElements);
      customElements.define = (name, ...args) => {
        selfDefined.push(name);
        define(name, ...args);
      };
      const componentId = Math.random().toString(36).slice(2);
      const module = (await load(`/${main}?componentId=${componentId}`)) as {
        default: CustomElementConstructor;
      };
      customElements.define = define;
      // Kept in the page: an Error does not survive page.evaluate(), so a
      // drop keeps its message.
      const record = { drops: [] } as TempoProbeRecord;
      const characteristics: Record<string, unknown> = {};
      if (tempo?.checkpoints) {
        characteristics.v_tempoCheckpoints = tempo.checkpoints;
      }
      if (tempo?.hooksOnly) characteristics.v_tempoStageWatch = 'hooks';
      if (tempo?.keptLoops) characteristics.v_tempoKeptLoops = 'check';
      if (tempo?.probe) {
        characteristics.v_tempoProbe = (made: {
          candidates?: number;
          dropped?: { at: number; error: unknown; loadThrew: boolean };
        }) => {
          if (made.candidates !== undefined)
            record.candidates = made.candidates;
          if (made.dropped) {
            const { at, error, loadThrew } = made.dropped;
            record.drops.push({
              at,
              error: error instanceof Error ? error.message : String(error),
              loadThrew,
            });
          }
        };
      }
      // On a manual clock, each wait for a prepare the graphic starts (core's
      // `v_prepareProbe`, test only), kept while it runs, so
      // ografLiveEqualsExport() moves the clock on once they are over. Every
      // manual-clock mount sets it, so live's renderCharacteristics carries
      // this key and export's doesn't: a graphic that reads them sees it
      // live only.
      const prepares = new Set<Promise<unknown>>();
      if (clock) {
        characteristics.v_prepareProbe = (waiting: Promise<unknown>) => {
          prepares.add(waiting);
          const done = () => void prepares.delete(waiting);
          waiting.then(done, done);
        };
      }
      const mounted = await mountGraphic(module.default, {
        container: document.getElementById('renderer')!,
        ...rest,
        clock,
        characteristics,
      });
      if (guard) {
        // Each seek, however the test calls it, then the guard's check: a
        // playing medium fails it as the stage watch's failure does, with
        // 500 and the reason (MountOptions' mediaGuard).
        const playingMediaOf = new Function(`return (${guard.playing})`)() as (
          graphic: Element
        ) => string[];
        const message = new Function(`return (${guard.message})`)() as (
          id: string,
          timestamp: unknown,
          playing: string[]
        ) => string;
        const element = mounted.element as unknown as HTMLElement & {
          goToTime(params: { timestamp?: unknown }): Promise<unknown>;
        };
        const seek = element.goToTime;
        Object.defineProperty(element, 'goToTime', {
          configurable: true,
          writable: true,
          value: async function (
            this: typeof element,
            params: { timestamp?: unknown }
          ) {
            const result = (await seek.call(this, params)) as
              { statusCode?: number; statusMessage?: string } | undefined;
            const playing = playingMediaOf(this);
            if (playing.length === 0) return result;
            const why = message(guard.id, params?.timestamp, playing);
            return result?.statusCode === 200 || !result
              ? { ...result, statusCode: 500, statusMessage: why }
              : {
                  ...result,
                  statusMessage: result.statusMessage
                    ? `${result.statusMessage}; ${why}`
                    : why,
                };
          },
        });
      }
      const win = window as TestWindow;
      win.__graphics ??= [];
      win.__graphics.push(mounted.element as never);
      if (tempo?.probe) {
        win.__tempoProbes ??= {};
        win.__tempoProbes[win.__graphics.length - 1] = record;
      }
      if (clock) {
        win.__clocks ??= {};
        win.__clocks[win.__graphics.length - 1] = clock;
        win.__prepares ??= {};
        win.__prepares[win.__graphics.length - 1] = prepares;
      }
      return {
        index: win.__graphics.length - 1,
        loadResult: mounted.loadResult,
        selfDefined,
      };
    },
    { main, ...options, tempo, guard }
  );

  /** answerForm()'s source, for the page: each answer taken there. */
  const formBody = answerForm.toString();
  const call = (method: string, params: unknown = {}) =>
    evaluate(
      ([i, m, p, body]) => {
        const graphic = (window as TestWindow).__graphics![i]!;
        const form = new Function('a', `return (${body})(a)`) as (
          a: unknown
        ) => unknown;
        return Promise.resolve(graphic[m]!.call(graphic, p)).then(form);
      },
      [index, method, params, formBody] as const
    );

  const evalIn = <T, Arg>(
    selector: string,
    fn: (el: HTMLElement, arg: Arg) => T,
    arg?: Arg
  ) =>
    evaluate(
      ({ index: i, selector: sel, body, arg: a }) => {
        const graphic = (window as TestWindow).__graphics![
          i
        ] as unknown as HTMLElement;
        const el = graphic.shadowRoot?.querySelector<HTMLElement>(sel);
        if (!el) throw new Error(`No ${sel} in the graphic`);
        return new Function('el', 'arg', `return (${body})(el, arg)`)(
          el,
          a
        ) as T;
      },
      { index, selector, body: fn.toString(), arg }
    ) as Promise<Awaited<T>>;

  return {
    id,
    index,
    loadResult,
    selfDefined,
    screenshot: () => (cdp ? viewportScreenshot(page, cdp) : page.screenshot()),
    play: (params = {}) => call('playAction', params),
    stop: (params = {}) => call('stopAction', params),
    update: (data, params = {}) => call('updateAction', { ...params, data }),
    custom: (actionId, payload = null, params = {}) =>
      call('customAction', { ...params, id: actionId, payload }),
    schedule: (entries) => call('setActionsSchedule', { schedule: entries }),
    goToTime: async (timestamp) =>
      watchedSeek(page, id, timestamp, await call('goToTime', { timestamp })),
    dispose: () => call('dispose', {}),
    call,
    keys: (method, params = {}) =>
      evaluate(
        async ([i, m, p, body]) => {
          const graphic = (window as TestWindow).__graphics![i]!;
          const form = new Function('a', `return (${body})(a)`) as (
            a: unknown
          ) => unknown;
          const result = await graphic[m]!.call(graphic, p);
          const keys =
            result && typeof result === 'object' ? Object.keys(result) : [];
          return { result: form(result), keys };
        },
        [index, method, params, formBody] as const
      ),
    timed: (method, params = {}) =>
      evaluate(
        async ([i, m, p, body]) => {
          const graphic = (window as TestWindow).__graphics![i]!;
          const form = new Function('a', `return (${body})(a)`) as (
            a: unknown
          ) => unknown;
          // From a fresh frame, the second: the first after a mount is often
          // slow. Then its callbacks, GSAP's tick among them, have run.
          await new Promise((resolve) => requestAnimationFrame(resolve));
          await new Promise((resolve) =>
            requestAnimationFrame(() => setTimeout(resolve, 0))
          );
          // The longest gap between frames, read with performance.now() in
          // each callback (a frame's own timestamp hides a stall).
          let last = performance.now();
          let frameGap = 0;
          let watching = true;
          const watch = () => {
            const now = performance.now();
            frameGap = Math.max(frameGap, now - last);
            last = now;
            if (watching) requestAnimationFrame(watch);
          };
          requestAnimationFrame(watch);
          const start = performance.now();
          const result = await graphic[m]!.call(graphic, p);
          const ms = performance.now() - start;
          watching = false;
          frameGap = Math.max(frameGap, performance.now() - last);
          return { ms, result: form(result), frameGap };
        },
        [index, method, params, formBody] as const
      ),
    together: (calls) =>
      evaluate(
        ([i, list, body]) => {
          const graphic = (window as TestWindow).__graphics![i]!;
          const form = new Function('a', `return (${body})(a)`) as (
            a: unknown
          ) => unknown;
          return Promise.all(
            list.map(([m, p]) =>
              Promise.resolve(graphic[m]!.call(graphic, p ?? {})).then(form)
            )
          );
        },
        [index, calls, formBody] as const
      ),
    frame: () =>
      evaluate(
        ([i, body]) => {
          const graphic = (window as TestWindow).__graphics![i];
          return new Function('g', `return (${body})(g)`)(graphic) as
            string | Promise<string>;
        },
        [index, frameOf.toString()] as const
      ),
    begin: (method, params = {}) =>
      evaluate(
        ([i, m, p, body]) => {
          const win = window as TestWindow;
          const graphic = win.__graphics![i]!;
          const form = new Function('a', `return (${body})(a)`) as (
            a: unknown
          ) => unknown;
          win.__begun ??= {};
          (win.__begun[i] ??= []).push(
            Promise.resolve(graphic[m]!.call(graphic, p)).then(form)
          );
        },
        [index, method, params, formBody] as const
      ),
    pending: (waitMs = 500) =>
      evaluate(
        ([i, ms]) => {
          const begun = (window as TestWindow).__begun?.[i] ?? [];
          const late = Symbol('late');
          const timer = new Promise<symbol>((resolve) =>
            setTimeout(() => resolve(late), ms)
          );
          return Promise.all(
            begun.map((call, n) =>
              Promise.race([call.then(noop, noop), timer]).then((r) =>
                r === late ? n : -1
              )
            )
          ).then((list) => list.filter((n) => n >= 0));
          function noop() {
            return undefined;
          }
        },
        [index, waitMs] as const
      ),
    settled: () =>
      evaluate(
        (i) => Promise.all((window as TestWindow).__begun?.[i] ?? []),
        index
      ),
    advance: (to, { holdFrame = false } = {}) =>
      evaluate(
        async ([i, t, body, hold, guard]) => {
          const win = window as TestWindow;
          const clock = win.__clocks?.[i];
          if (!clock) throw new Error('Mounted without clock: manual');
          const graphic = win.__graphics![i];
          const frameOf = new Function('g', `return (${body})(g)`);
          const frames: [number, string][] = [];
          await clock.advance(
            t,
            (time) => {
              // Read as it is painted; a keyed canvas's verdicts are awaited
              // after the frame's afterFrame callbacks (renderer.ts).
              const read = frameOf(graphic) as string | Promise<string>;
              if (typeof read === 'string') {
                frames.push([time, read]);
                return;
              }
              const entry: [number, string] = [time, ''];
              frames.push(entry);
              return read.then((frame) => {
                entry[1] = frame;
              });
            },
            { holdFrame: hold }
          );
          if (guard) {
            // The media guard on a manual clock (MountOptions' mediaGuard).
            const playing = (
              new Function(`return (${guard.playing})`)() as (
                g: Element
              ) => string[]
            )(graphic as unknown as Element);
            if (playing.length > 0) {
              throw new Error(
                (
                  new Function(`return (${guard.message})`)() as (
                    id: string,
                    t: unknown,
                    p: string[],
                    a: boolean
                  ) => string
                )(guard.id, t, playing, true)
              );
            }
          }
          return frames;
        },
        [index, to, frameOf.toString(), holdFrame, advanceGuard] as const
      ),
    eval: evalIn,
    host: <T, Arg>(fn: (el: HTMLElement, arg: Arg) => T, arg?: Arg) =>
      evaluate(
        ({ index: i, body, arg: a }) => {
          const graphic = (window as TestWindow).__graphics![i];
          return new Function('el', 'arg', `return (${body})(el, arg)`)(
            graphic,
            a
          );
        },
        { index, body: fn.toString(), arg }
      ) as Promise<Awaited<T>>,
    opacity: (selector) =>
      evalIn(selector, (el) => Number(getComputedStyle(el).opacity)),
    text: (selector) => evalIn(selector, (el) => el.textContent?.trim()),
    tempoProbe: () =>
      evaluate((i) => (window as TestWindow).__tempoProbes?.[i], index),
  };
}

/**
 * Load a built graphic and dispose of it before `load()` has resolved, as
 * DevTool does when a graphic is reloaded quickly.
 */
export async function disposeDuringLoad(
  page: Page,
  id: string,
  outDir = defaultOutDir(),
  /**
   * Hold back fonts and images this many ms, so load() is still waiting for
   * them in build() or prepare() when dispose() is called.
   */
  assetDelay = 0
): Promise<{
  loadResult: unknown;
  disposeResult: unknown;
  playResult: unknown;
  stageChildren: number;
}> {
  const { main } = readManifest(id, outDir);
  if (assetDelay > 0) {
    await page.route(
      /\.(woff2?|ttf|otf|svg|png|webp|jpe?g|gif)(\?|$)/,
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, assetDelay));
        await route.continue();
      }
    );
  }
  await page.goto('/');
  return page.evaluate(
    async ({ main, assetDelay }) => {
      // As in mount(): not import().
      const load = new Function('url', 'return import(url)') as (
        url: string
      ) => Promise<unknown>;
      const componentId = Math.random().toString(36).slice(2);
      const module = (await load(`/${main}?componentId=${componentId}`)) as {
        default: CustomElementConstructor;
      };
      const tag = `graphic-component-${componentId}`;
      customElements.define(tag, class extends module.default {});
      const element = document.createElement(tag) as HTMLElement &
        Record<string, (p: unknown) => Promise<unknown>>;
      document.getElementById('renderer')!.append(element);
      const loading = element.load!({
        renderType: 'realtime',
        renderCharacteristics: { resolution: { width: 1920, height: 1080 } },
      });
      const disposeResult = await element.dispose!({});
      const loadResult = await loading;
      const playResult = await element.playAction!({});
      // Whatever was still on its way has arrived by now.
      await new Promise((resolve) => setTimeout(resolve, assetDelay));
      // This library's stage; -1 for a graphic without one.
      const stageChildren =
        element.shadowRoot?.querySelector('.ograf-stage')?.children.length ??
        -1;
      return { loadResult, disposeResult, playResult, stageChildren };
    },
    { main, assetDelay }
  );
}

export interface ThumbnailOptions {
  /**
   * The output folder of `vite build`. Default `dist`. In
   * `ografThumbnail()`, relative to the Vite root, as `file` is; in
   * `renderThumbnail()`, to the working directory, with `mount()`'s
   * default.
   */
  outDir?: string;
  /** Data for `load()`. Defaults to the schema defaults. */
  data?: unknown;
  /**
   * The file to write, which the build lists in the manifest. Default
   * `thumbnail.png` in the graphic's folder, as the build in `outDir`
   * lists it in `taktful-graphics.json`: every graphic built, however the
   * plugin found it (its `graphics` option included). An id the list does
   * not have fails the test. A build from before the list leaves the
   * search the plugin makes by default: every folder under `src/` with a
   * `manifest.ts`, at any depth (`src/news/score/`), its manifest imported,
   * and `src/<id>/thumbnail.png` when no graphic there has the id.
   * Relative to the Vite root, as the default is: the `root` given to
   * `playwrightConfig()`, relative to the config file, or the config file's
   * folder; the working directory for a config not made with it.
   */
  file?: string;
  /** Width in pixels. The height keeps the renderer's aspect. Default 480. */
  width?: number;
  /** A CSS colour under the graphic. Default none: transparent. */
  background?: string;
  /**
   * `'non-realtime'` mounts the graphic for export, for one whose frame
   * moves with the time (a clock), so `-u` renders the same image each
   * time; as `mount()` mounts it, with its hooks watched. Default
   * `'realtime'`.
   */
  renderType?: RenderType;
  /**
   * Bring the graphic to the frame to show. Default: play without
   * animation; in non-real time, a play without animation scheduled at 0
   * and drawn at 0. A graphic that takes itself out, or shows its best
   * side at a later step or time, needs its own.
   */
  show?: (graphic: MountedGraphic, page: Page) => Promise<unknown>;
}

/** Throws unless an OGraf call answered 200. */
function answered(id: string, what: string, result: unknown): void {
  if ((result as { statusCode?: number } | undefined)?.statusCode !== 200) {
    throw new Error(
      `renderThumbnail: "${id}": ${what} answered ${JSON.stringify(result)}`
    );
  }
}

/** The default `show` of a thumbnail in real time: a play that answers 200. */
async function playNow(graphic: MountedGraphic): Promise<void> {
  answered(graphic.id, 'play()', await graphic.play({ skipAnimation: true }));
}

/**
 * The default `show` of a thumbnail in non-real time: a goToTime(0) that
 * answers 200, as `exportFrameAt()` checks it.
 */
async function showAtZero(graphic: MountedGraphic): Promise<void> {
  await graphic.schedule([
    {
      timestamp: 0,
      action: { type: 'playAction', params: { skipAnimation: true } },
    },
  ]);
  answered(graphic.id, 'goToTime(0)', await graphic.goToTime(0));
}

interface ThumbnailWindow {
  /** The verdicts the check after `show` ended with, per graphic. */
  __thumbnailVerdicts?: WeakMap<HTMLElement, Map<Element, unknown>>;
}

/**
 * The thumbnail's check after `show`: every canvas of the graphic as the seek
 * check does it. A canvas without `drawVerdict` has its `drawFailure` read
 * once, and a failure throws; a keyed canvas has its verdict taken. Then, with
 * a keyed canvas (and, once a wait has started, also when the last keyed canvas
 * has left), the verdicts are awaited and a failure throws; the canvases are
 * listed again and the keyed ones' verdicts taken, and a change (a draw, a
 * disposal, a canvas new or gone) is waited on again; with none, every getter
 * is read once and the verdicts taken once more. At most three waits. The
 * verdicts it ends with stay in the page for `recheckCanvases()`. Runs in the
 * page, as its source; exported for its tests.
 */
export async function checkCanvases(
  graphic: HTMLElement,
  id: string
): Promise<void> {
  const FAILURE = Symbol.for('tempo.drawFailure');
  const VERDICT = Symbol.for('tempo.drawVerdict');
  const safeMessage = (failure: unknown) => {
    try {
      return failure instanceof Error
        ? String(failure.message)
        : String(failure);
    } catch {
      return `a thrown ${typeof failure} whose message cannot be read`;
    }
  };
  const failed = (failure: unknown, el?: Element) =>
    new Error(
      `renderThumbnail: ${!el || el.localName === 'canvas' ? 'a canvas' : `a <${el.localName}>`} of "${id}" does not show its current frame: ${safeMessage(failure)}`,
      { cause: failure }
    );
  // Canvases and media elements: a media target's verdicts are on its element.
  const list = () => [
    ...(graphic.shadowRoot?.querySelectorAll('canvas, video, audio') ?? []),
  ];
  const failureOf = (canvas: Element) =>
    (canvas as unknown as Record<symbol, unknown>)[FAILURE];
  const verdictOf = (canvas: Element) => {
    const method = (canvas as unknown as Record<symbol, unknown>)[VERDICT];
    return typeof method === 'function'
      ? { p: Reflect.apply(method, canvas, []) as unknown }
      : undefined;
  };
  const capture = (canvases: Element[]) => {
    const taken = new Map<Element, unknown>();
    for (const canvas of canvases) {
      const v = verdictOf(canvas);
      if (v) taken.set(canvas, v.p);
    }
    return taken;
  };
  const differs = (a: Map<Element, unknown>, b: Map<Element, unknown>) => {
    if (a.size !== b.size) return true;
    for (const [canvas, p] of b) if (a.get(canvas) !== p) return true;
    return false;
  };
  let keyed = new Map<Element, unknown>();
  for (const canvas of list()) {
    const v = verdictOf(canvas);
    if (v) keyed.set(canvas, v.p);
    else {
      const failure = failureOf(canvas);
      if (failure) throw failed(failure, canvas);
    }
  }
  // With no keyed canvas the check ends here. Once it has waited, it goes
  // on to the final sweep, also when the last keyed canvas has left since.
  if (keyed.size > 0) {
    for (let wait = 1; ; wait++) {
      const settled = await Promise.all(keyed.values());
      const at = settled.findIndex(Boolean);
      if (at >= 0) throw failed(settled[at], [...keyed.keys()][at]);
      const now = list();
      const next = capture(now);
      let changed = differs(keyed, next);
      keyed = next;
      if (!changed) {
        for (const canvas of now) {
          const f = failureOf(canvas);
          if (f) throw failed(f, canvas);
        }
        const after = capture(list());
        changed = differs(keyed, after);
        keyed = after;
        if (!changed) break;
      }
      if (wait === 3) {
        throw new Error(
          `renderThumbnail: a canvas of "${id}" kept drawing during the check`
        );
      }
    }
  }
  const win = window as ThumbnailWindow;
  (win.__thumbnailVerdicts ??= new WeakMap()).set(graphic, keyed);
}

/**
 * The thumbnail's check after the screenshot: the verdict of each canvas
 * `checkCanvases()` ended with a promise for, in the stage or not, and of each
 * keyed canvas in the stage now; one other than the one the check ended with
 * means the canvas drew (or arrived) since, perhaps inside the screenshot, and
 * is awaited, once, and a failure throws. Then the `drawFailure` of each of
 * those canvases and of every canvas in the stage is read. Runs in the page, as
 * its source; exported for its tests.
 */
export async function recheckCanvases(
  graphic: HTMLElement,
  id: string
): Promise<void> {
  const FAILURE = Symbol.for('tempo.drawFailure');
  const VERDICT = Symbol.for('tempo.drawVerdict');
  const safeMessage = (failure: unknown) => {
    try {
      return failure instanceof Error
        ? String(failure.message)
        : String(failure);
    } catch {
      return `a thrown ${typeof failure} whose message cannot be read`;
    }
  };
  const failed = (failure: unknown, el?: Element) =>
    new Error(
      `renderThumbnail: ${!el || el.localName === 'canvas' ? 'a canvas' : `a <${el.localName}>`} of "${id}" does not show its captured frame: ${safeMessage(failure)}`,
      { cause: failure }
    );
  // Canvases and media elements: a media target's verdicts are on its element.
  const list = () => [
    ...(graphic.shadowRoot?.querySelectorAll('canvas, video, audio') ?? []),
  ];
  const ended =
    (window as ThumbnailWindow).__thumbnailVerdicts?.get(graphic) ??
    new Map<Element, unknown>();
  const union = new Set<Element>();
  const changed: unknown[] = [];
  const changedOf: Element[] = [];
  for (const canvas of new Set([...ended.keys(), ...list()])) {
    const method = (canvas as unknown as Record<symbol, unknown>)[VERDICT];
    if (typeof method !== 'function') continue;
    union.add(canvas);
    const p: unknown = Reflect.apply(method, canvas, []);
    if (!ended.has(canvas) || ended.get(canvas) !== p) {
      changed.push(p);
      changedOf.push(canvas);
    }
  }
  const settled = await Promise.all(changed);
  const at = settled.findIndex(Boolean);
  if (at >= 0) throw failed(settled[at], changedOf[at]);
  for (const canvas of new Set([...union, ...list()])) {
    const f = (canvas as unknown as Record<symbol, unknown>)[FAILURE];
    if (f) throw failed(f, canvas);
  }
}

/** Runs a page function of this module on the graphic's element. */
function onGraphic(
  graphic: MountedGraphic,
  fn: (el: HTMLElement, id: string) => Promise<void>
): Promise<void> {
  // The page awaits the promise the function returns.
  return graphic.host(
    new Function(
      'el',
      `return (${fn.toString()})(el, ${JSON.stringify(graphic.id)})`
    ) as (el: HTMLElement) => void
  );
}

/**
 * A built graphic as a PNG: mounted in the renderer page, brought to its
 * frame by `show`, captured and scaled down to `width`. The mount's
 * `load()` and the default `show`'s call must answer 200; after every
 * `show`, default or given, every canvas is checked before the screenshot
 * (`checkCanvases()`), and again across it (`recheckCanvases()`), so a
 * shader whose draw failed, at once or later, fails the thumbnail.
 */
export async function renderThumbnail(
  page: Page,
  id: string,
  {
    outDir,
    data,
    width = 480,
    background,
    renderType = 'realtime',
    show = renderType === 'non-realtime' ? showAtZero : playNow,
  }: Omit<ThumbnailOptions, 'file'> = {}
): Promise<Buffer> {
  const graphic = await mount(page, id, { outDir, data, renderType });
  answered(id, 'load()', graphic.loadResult);
  await show(graphic, page);
  await onGraphic(graphic, checkCanvases);
  const shot = await page
    .locator('#renderer')
    .screenshot({ omitBackground: true, animations: 'disabled' });
  await onGraphic(graphic, recheckCanvases);
  const png = await page.evaluate(
    async ({ shot, width, background }) => {
      const blob = await (await fetch(`data:image/png;base64,${shot}`)).blob();
      const full = await createImageBitmap(blob);
      const height = Math.round((width * full.height) / full.width);
      const scaled = await createImageBitmap(blob, {
        resizeWidth: width,
        resizeHeight: height,
        resizeQuality: 'high',
      });
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      if (background) {
        context.fillStyle = background;
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(scaled, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    { shot: shot.toString('base64'), width, background }
  );
  return Buffer.from(png, 'base64');
}

type Test = TestType<any, any>;

/**
 * The Vite project the tests run against: the `root` that
 * `playwrightConfig()` was given (in `metadata.taktfulRoot`), relative to
 * the config file, or the config file's folder; the working directory for a
 * config not made with it.
 */
function viteRootOf(testInfo: TestInfo): string {
  const given = (testInfo.project.metadata?.[ROOT_METADATA] ??
    testInfo.config.metadata?.[ROOT_METADATA]) as unknown;
  if (typeof given !== 'string') return process.cwd();
  const { configFile } = testInfo.config;
  return resolve(configFile ? dirname(configFile) : process.cwd(), given);
}

/**
 * The folder of the graphic `id`, relative to the Vite root, for
 * `ografThumbnail()`'s default file, from the list the build in `outDir`
 * wrote (GRAPHIC_LIST), which has every graphic built, however the plugin
 * found it. Throws for an id not in it: the build has no such graphic.
 * Undefined for a build without the list (made before it was written),
 * which leaves the search the plugin makes by default, graphicDirOf().
 */
function listedFolder(id: string, outDir: string): string | undefined {
  const file = resolve(outDir, GRAPHIC_LIST);
  if (!existsSync(file)) return undefined;
  const { graphics } = JSON.parse(readFileSync(file, 'utf8')) as GraphicList;
  const entry = graphics.find((g) => g.id === id);
  if (!entry) {
    throw new Error(
      `ografThumbnail: the build has no graphic "${id}": ${relative(process.cwd(), file)}, its list of graphics, has ${graphics.map((g) => `"${g.id}"`).join(', ') || 'none'}`
    );
  }
  return entry.folder;
}

/**
 * A Playwright test that renders a built graphic's thumbnail into its
 * source directory, where the next build picks it up. Like a snapshot, the
 * file is written when it is missing, and rewritten when it differs only
 * with `--update-snapshots`, so a normal run leaves a committed file alone.
 *
 *   ografThumbnail(test, 'lower-third', { data: { name: 'Sam Carter' } });
 */
export function ografThumbnail(
  test: Test,
  id: string,
  { file: given, ...options }: ThumbnailOptions = {}
): void {
  test(`thumbnail: ${id}`, async ({ page }, testInfo) => {
    // The file and the build both in the Vite root.
    const root = viteRootOf(testInfo);
    const outDir = resolve(root, options.outDir ?? 'dist');
    let path: string;
    const listed = given === undefined ? listedFolder(id, outDir) : undefined;
    if (listed !== undefined) {
      path = resolve(root, listed, 'thumbnail.png');
    } else if (given === undefined) {
      try {
        // Not imported at the top: the search loads Vite.
        const { graphicDirOf } = await import('./graphics.ts');
        path = resolve(root, await graphicDirOf(id, root), 'thumbnail.png');
      } catch (error) {
        throw new Error(
          `ografThumbnail: ${(error as Error).message}; pass the file of "${id}"`
        );
      }
    } else {
      path = resolve(root, given);
    }
    const file = relative(process.cwd(), path);
    if (!existsSync(dirname(path))) {
      throw new Error(
        `ografThumbnail: no directory for ${file}; pass the file of "${id}"`
      );
    }
    const png = await renderThumbnail(page, id, { ...options, outDir });
    const old = existsSync(path) ? readFileSync(path) : undefined;
    const update = testInfo.config.updateSnapshots;
    const write =
      !old || ((update === 'all' || update === 'changed') && !old.equals(png));
    if (write) {
      writeFileSync(path, png);
      testInfo.annotations.push({
        type: 'thumbnail',
        description: `wrote ${file}; build again to list it in the manifest`,
      });
    }
  });
}

/** An action played live at a time on a manual clock, and scheduled there. */
export type TimedAction = [
  timestamp: number,
  type: 'playAction' | 'stopAction' | 'updateAction' | 'customAction',
  params?: object,
];

export interface LiveEqualsExportOptions {
  /** Added to the test's title, for more than one test of a graphic. */
  title?: string;
  /** The actions, by time in ms; the clock starts at 0, at the load. */
  actions: TimedAction[];
  /**
   * Frames are recorded up to here, in ms. Every action must have ended by
   * then: the clock stops here, and the test fails at once, naming each
   * action still running.
   */
  until: number;
  /**
   * The output folder of `vite build`, relative to the working directory.
   * Default: `mount()`'s.
   */
  outDir?: string;
  data?: unknown;
  /**
   * Real ms to wait after each action, with the clock standing still, once
   * the prepares it started are over, before time moves on. The prepares
   * themselves (an image, a font) are waited for whatever they take, up to
   * `prepareWait`, as non-real time has them done before it draws.
   * Default 100.
   */
  settle?: number;
  /**
   * Real ms to wait for the prepares an action started, with the clock
   * standing still. One still running then fails the test, naming the
   * action. Default 30 000.
   */
  prepareWait?: number;
  /**
   * The status each action must answer live, in order. Default 200 for
   * each; give a refusal's status to compare a refused action live with
   * export.
   */
  statuses?: number[];
  /**
   * How many recorded times are each drawn as the first seek of a graphic
   * mounted for it alone, spread over the recording, the first frame after
   * each action included. Default 24.
   */
  firstSeeks?: number;
  /**
   * Tempo graphics: also draw every recorded time, shuffled, on a graphic
   * that builds every frame from the load and checks each export
   * checkpoint it passes (`v_tempoCheckpoints: 'check'`), so each frame is
   * compared with live and with a build from the load. Default false.
   */
  fromLoad?: boolean;
  /**
   * Tempo graphics: fail unless the schedule's plan has at least this many
   * export checkpoints after the load, so the test reaches the start-overs
   * it means to compare. Default 0.
   */
  minCandidates?: number;
  /**
   * The test's timeout in ms. It draws every recorded time three ways and
   * mounts a graphic per first seek, so it takes well past Playwright's
   * default 30 s on a loaded machine. Default 120 000.
   */
  timeout?: number;
}

/**
 * Whether the prepares running on mount `index` (a manual-clock mount) are
 * over within `waitMs` real ms: first a task, so an action just begun has
 * started its prepares, then each set running, and a task after each, for
 * what follows a prepare, which can start another.
 */
async function preparesOver(
  page: Page,
  index: number,
  waitMs: number
): Promise<boolean> {
  return page.evaluate(
    async ([i, ms]) => {
      const prepares = (window as TestWindow).__prepares?.[i];
      const task = () => new Promise((resolve) => setTimeout(resolve, 0));
      const deadline = performance.now() + ms;
      await task();
      while (prepares && prepares.size > 0) {
        const left = deadline - performance.now();
        if (left <= 0) return false;
        await Promise.race([
          Promise.allSettled([...prepares]),
          new Promise((resolve) => setTimeout(resolve, left)),
        ]);
        await task();
      }
      return true;
    },
    [index, waitMs] as const
  );
}

/**
 * Why `ografLiveEqualsExport` fails when an action's prepare is still
 * running after `waitMs`, with the clock standing still.
 */
function prepareWaitMessage(
  id: string,
  at: number,
  type: string,
  waitMs: number
): string {
  return `ografLiveEqualsExport: "${id}": a prepare() started by the ${type} at ${at} ms was still running after ${waitMs} ms, with the clock standing still. Live, the action would start later than export draws it.`;
}

/**
 * Why `ografLiveEqualsExport` fails when actions are still running live at
 * `until`: the manual clock stops there, so they would never answer and the
 * test would wait for its timeout.
 */
export function unsettledMessage(
  id: string,
  until: number,
  running: TimedAction[]
): string {
  const list = running.map(([at, type]) => `${type} at ${at} ms`).join(', ');
  const one = running.length === 1;
  return `ografLiveEqualsExport: "${id}": ${list} ${one ? 'was' : 'were'} still running live at until (${until} ms), where the clock stops, so ${one ? 'it' : 'they'} would never answer. Set until past ${one ? 'its' : 'their'} end.`;
}

/**
 * Why a drop fails `ografLiveEqualsExport`, with what to do about it.
 */
export function dropMessage(
  id: string,
  drop: TempoProbeRecord['drops'][number]
): string {
  return [
    `"${id}": export dropped its checkpoints at ${drop.at} ms: ${drop.error}`,
    'Something threw, or a segment the plan placed was refused, after export started over from a checkpoint. ' +
      'The graphic breaks the render contract or what taktful asks besides it ' +
      '(see https://taktful.github.io/taktful/#/tempo-graphics/contract), and export now builds it from the load, at the cost it had before checkpoints. ' +
      'Fix the graphic.',
    drop.loadThrew
      ? 'The build from the load threw as well, so `checkpoints: false` would not help.'
      : "Set `checkpoints: false` in what setup() returns only if the graphic keeps the first part of the contract and taktful's rules, " +
        'and breaks only the second part (state a render does not rebuild from its data): the flag relaxes nothing else.',
  ].join('\n');
}

/**
 * What fails a seek of `ografLiveEqualsExport()` to `time` that answered
 * `result`, with the probe's `record` after it: a drop at `time` first,
 * with `dropMessage()`, also when the seek answered 200, so an author whose
 * frame from the load differs from live as well sees the drop, not a frame
 * diff. Then a status other than 200.
 */
function seekFailure(
  id: string,
  time: number,
  what: string,
  result: unknown,
  record: TempoProbeRecord | undefined,
  refusal?: LiveRefusal
): Error | undefined {
  // Read first: a failed answer counts as read once its status is looked
  // at, so the page doesn't also warn of it unread when a drop is reported.
  const status = (result as { statusCode?: number } | undefined)?.statusCode;
  const drop = record?.drops.find((d) => d.at === time);
  if (drop) return new Error(dropMessage(id, drop));
  // 200 at or after live's refusal covers the time between the call and
  // the action's start (an update refused once its first half has played);
  // the refused-seek tests pin the answer itself.
  if (status !== 200 && !isRefusal(result, time, refusal)) {
    return new Error(`${what}: goToTime answered ${JSON.stringify(result)}`);
  }
  return undefined;
}

/**
 * The first action live refused (a status other than 200 and 500), when
 * it was called, and what it answered: a seek at or after that time may
 * answer the same, with the frame drawn (issue 1, item 82).
 */
export interface LiveRefusal {
  at: number;
  statusCode: number;
  statusMessage: string | undefined;
  result?: unknown;
}

/**
 * An answer as these helpers keep and compare it: its JSON form,
 * `JSON.parse(JSON.stringify(answer))`, except that an Error in it is
 * `{ name, message }` (`JSON.stringify()` writes one as `{}`). A value's
 * `toJSON()` is called first, as `JSON.stringify()` calls it, so a Date is
 * its date string and an Error with a `toJSON()` of its own is what that
 * gives. Taken in the page as each answer is got, live's and
 * export's alike, before it is compared or sent anywhere: Playwright
 * carries a value across without its class (so without `toJSON()`), and
 * an Error with an own `name`, so a form taken after that would differ.
 * A cyclic answer has no JSON form and throws, as `JSON.stringify()`
 * does. Self-contained, so the page can run its source. Exported for its
 * tests.
 */
export const answerForm = (answer: unknown): unknown => {
  // JSON.stringify()'s own traversal (toJSON() called once, boxed values
  // unboxed, a cycle thrown), with an Error, which it writes as {}, as its
  // name and message. The replacer sees a value after its toJSON().
  const json = JSON.stringify(answer, (_key, value: unknown) =>
    value instanceof Error ||
    Object.prototype.toString.call(value) === '[object Error]'
      ? {
          name: String((value as Error).name),
          message: String((value as Error).message),
        }
      : value
  );
  return json === undefined ? undefined : JSON.parse(json);
};

/**
 * An answer's status, message and result as one string, to compare an
 * answer whole: their JSON form, as `JSON.stringify()` writes it (a value
 * with `toJSON()`, a Date, as what that gives), with the keys of every
 * object in any order and arrays in order. For an answer in its
 * answerForm(), which both sides of a comparison are. Self-contained, so
 * the page can run its source. Exported for its tests.
 */
export const answerKey = (answer: unknown): string => {
  const { statusCode, statusMessage, result } = (answer ?? {}) as {
    statusCode?: unknown;
    statusMessage?: unknown;
    result?: unknown;
  };
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [
                key,
                sorted((value as Record<string, unknown>)[key]),
              ])
          )
        : value;
  // The JSON form first, then its keys sorted.
  const json = JSON.stringify({ statusCode, statusMessage, result });
  return JSON.stringify(sorted(JSON.parse(json)));
};

/**
 * The first action of `actions` whose live result is a refusal. Exported
 * for `ografConformance()`.
 */
export function liveRefusal(
  actions: readonly (readonly [number, ...unknown[]])[],
  results: readonly unknown[]
): LiveRefusal | undefined {
  for (const [i, result] of results.entries()) {
    const answer = (answerForm(result) ?? {}) as {
      statusCode?: number;
      statusMessage?: string;
      result?: unknown;
    };
    const { statusCode, statusMessage } = answer;
    if (statusCode === undefined || statusCode === 200 || statusCode === 500) {
      continue;
    }
    const at = actions[i]?.[0];
    if (at === undefined) return undefined;
    return { at, statusCode, statusMessage, result: answer.result };
  }
  return undefined;
}

/**
 * `result` is `refusal`'s answer, whole (status, message and result), at
 * or after its time. Exported for `ografConformance()`.
 */
export function isRefusal(
  result: unknown,
  time: number,
  refusal: LiveRefusal | undefined
): boolean {
  return (
    refusal !== undefined &&
    time >= refusal.at &&
    answerKey(answerForm(result)) === answerKey(answerForm(refusal))
  );
}

/**
 * One seek of `ografLiveEqualsExport()` on a graphic mounted for export,
 * failed as `seekFailure()` says. Gives the frame and the candidate count
 * the probe has.
 */
export async function exportFrameAt(
  nrt: Pick<MountedGraphic, 'id' | 'goToTime' | 'frame' | 'tempoProbe'>,
  time: number,
  what: string,
  refusal?: LiveRefusal
): Promise<{ frame: string; candidates?: number }> {
  // The handle's answer is in its answerForm() already; taken again for a
  // value made here (its tests).
  const result = answerForm(await nrt.goToTime(time));
  const record = await nrt.tempoProbe();
  const failure = seekFailure(nrt.id, time, what, result, record, refusal);
  if (failure) throw failure;
  return { frame: await nrt.frame(), candidates: record?.candidates };
}

/**
 * The problems `setActionsSchedule()` resolved with (`scheduled`, its
 * `v_problems`) that live didn't give, for `ografLiveEqualsExport()`
 * (issue 1, item 56). Each line reads `At <ms> ms: <problem>`, and is
 * matched against the actions live made at that time:
 *
 * - a line ending `; left out` or `; left out unless merged with a later
 *   update` (an action export left out) needs live to have refused that
 *   action (a status other than 200) with the problem as its message;
 * - any other line is given when live answered an action at that time
 *   with a `statusMessage` that has the problem as one of its
 *   `; `-separated parts (a field `updateAction()` kept, which it answers
 *   200 with), or when live did not take an update at that time: export
 *   reports a problem with the update's data (a kept field) as the
 *   schedule is set, whether or not a hook refuses the update later,
 *   and a refusal's message carries only the refusal.
 *
 * Exported for its tests.
 */
export function problemsLiveDidNotGive(
  scheduled: unknown,
  actions: readonly (readonly [number, ...unknown[]])[],
  results: readonly unknown[]
): string[] {
  if (scheduled === undefined) return [];
  const lines = (scheduled as { v_problems?: unknown } | null)?.v_problems;
  if (!Array.isArray(lines)) return [JSON.stringify(scheduled)];
  const left = /; left out(?: unless merged with a later update)?$/;
  return lines.filter((line: unknown) => {
    const match =
      typeof line === 'string' ? /^At (\S+) ms: ([\s\S]*)$/.exec(line) : null;
    if (!match) return true;
    const at = Number(match[1]);
    const problem = match[2]!;
    const leftOut = left.test(problem);
    const refusal = problem.replace(left, '');
    return !actions.some(([time, type], i) => {
      if (time !== at) return false;
      const { statusCode, statusMessage } = (results[i] ?? {}) as {
        statusCode?: unknown;
        statusMessage?: unknown;
      };
      const refused = statusCode !== 200;
      if (leftOut) return refused && statusMessage === refusal;
      if (
        typeof statusMessage === 'string' &&
        `; ${statusMessage}; `.includes(`; ${problem}; `)
      ) {
        return true;
      }
      // The report doesn't say which action at its time a line is for, so
      // with two updates at one time, one refused and one taken, a kept
      // field of the taken one passes too.
      return refused && type === 'updateAction';
    });
  });
}

/** How many seeks `ografLiveEqualsExport()` hands the page at once. */
const SEEKS_PER_CALL = 100;

/**
 * Live equals export: the graphic played live through `actions` on a
 * manual clock (`clock: 'manual'`), every frame recorded as it was painted;
 * then mounted again for non-real time with the same actions as its
 * schedule, and every recorded time drawn with `goToTime()` forward,
 * backward and shuffled, each order on a graphic mounted for it; and a
 * spread of times each drawn as the first seek of a graphic mounted for it
 * alone, so a frame cannot depend on the seeks before it. Each frame must
 * be the live one, as `frame()` gives it (an empty `style` attribute
 * counts as none, see frameOf()), and each action must answer as
 * `statuses` says. `setActionsSchedule()` may report a problem only where
 * live answered the action with it (a field kept, an action refused), or a
 * kept field on an update live refused, though live answers only the
 * refusal (problemsLiveDidNotGive()). A seek answers 200, or, at or after
 * the first action live refused, that refusal, compared whole: status,
 * message and result, the result's keys in any order (answerKey()), as
 * export answers a seek past a refused action; its frame is compared all
 * the same. For graphics whose animations run on a clock the renderer
 * gives (tempo's): the times compared are the times live frames were
 * painted, on a clock the test moves, so they are exact.
 *
 * A tempo graphic is exported with the stage watch on
 * (`v_tempoCheckpoints: 'watch'`), so a hook that writes the stage fails
 * with the hook named, and with a probe: the test is annotated with the
 * number of candidates (export checkpoints) after the load in the
 * schedule's plan, and fails on any drop. Only frames drawn after a
 * start-over from a candidate can show a graphic that breaks the second
 * part of the render contract, so a schedule that reaches none (no stop
 * and new data before the next play, no retake with new data) cannot find
 * one. See docs/pages/tempo-graphics.html, "Finding a break".
 *
 * Every exported graphic has the media guard of a non-real-time mount
 * (MountOptions' `mediaGuard`): a `<video>` or `<audio>` playing after a
 * seek fails it.
 */
export function ografLiveEqualsExport(
  test: TestType<any, any>,
  expect: import('@playwright/test').Expect,
  id: string,
  {
    title,
    actions,
    until,
    outDir,
    data,
    settle = 100,
    prepareWait = 30_000,
    statuses = actions.map(() => 200),
    firstSeeks = 24,
    timeout = 120_000,
    fromLoad = false,
    minCandidates = 0,
  }: LiveEqualsExportOptions
): void {
  test(`${id}: frames played live equal the frames drawn in non-real time${title ? ` (${title})` : ''}`, async ({
    page,
  }: {
    page: Page;
  }) => {
    test.setTimeout(timeout);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const live = await mount(page, id, { outDir, data, clock: 'manual' });
    const frames: [number, string][] = [];
    for (const [at, type, params = {}] of actions) {
      // The frame at the action's time, when it is on the grid, drawn after
      // the action begins, as export's goToTime() applies it.
      frames.push(...(await live.advance(at, { holdFrame: true })));
      await live.begin(type, params);
      // The prepares the action started, whatever they take: a picture
      // that loads late live would put the action later than export
      // does, which waits for it (issue 1, item 230).
      if (!(await preparesOver(page, live.index, prepareWait))) {
        throw new Error(prepareWaitMessage(id, at, type, prepareWait));
      }
      await page.waitForTimeout(settle);
    }
    frames.push(...(await live.advance(until)));
    const running = await live.pending();
    if (running.length > 0)
      throw new Error(
        unsettledMessage(
          id,
          until,
          running.map((n) => actions[n]!)
        )
      );
    const results = await live.settled();
    expect(
      results.map(
        (result) => (result as { statusCode?: number } | undefined)?.statusCode
      ),
      JSON.stringify(results)
    ).toEqual(statuses);
    // Something moved: frames that never change would compare nothing.
    expect(new Set(frames.map(([, frame]) => frame)).size).toBeGreaterThan(10);
    // A seek at or after the first action live refused may answer that
    // refusal, with the frame drawn (issue 1, item 82).
    const refusal = liveRefusal(actions, results);

    const schedule = actions.map(([timestamp, type, params = {}]) => ({
      timestamp,
      action: { type, params },
    }));
    let candidates: number | undefined;
    /** Fails the test on any drop the graphic's probe has. */
    const noDrop = async (nrt: MountedGraphic) => {
      const record = await nrt.tempoProbe();
      if (record?.candidates !== undefined) candidates = record.candidates;
      const drop = record?.drops[0];
      if (drop) throw new Error(dropMessage(id, drop));
    };
    /** A graphic mounted for non-real time with the schedule. */
    const exported = async (
      append: boolean,
      checkpoints: 'watch' | 'check' = 'watch'
    ) => {
      const nrt = await mount(page, id, {
        outDir,
        data,
        renderType: 'non-realtime',
        append,
        tempo: { checkpoints, probe: true },
      });
      const scheduled = await nrt.schedule(schedule);
      // A problem with the schedule live answered too (a field it kept, an
      // action it refused) is taken; any other fails (issue 1, item 56).
      expect(
        problemsLiveDidNotGive(scheduled, actions, results),
        `problems setActionsSchedule() reported that live did not give: ${JSON.stringify(scheduled)}`
      ).toEqual([]);
      return nrt;
    };
    const draw = async (nrt: MountedGraphic, time: number, what: string) => {
      const drawn = await exportFrameAt(nrt, time, what, refusal);
      if (drawn.candidates !== undefined) candidates = drawn.candidates;
      return drawn.frame;
    };
    /**
     * Each of `list`'s times drawn on `nrt` and compared with its live
     * frame, as `draw()` does, but in the page, `SEEKS_PER_CALL` at a time:
     * a frame costs no call from the test (it took three: the seek, the
     * probe, the read), which was most of the time of a test with many
     * frames. The page's own tasks run before each seek, as they ran
     * between the test's calls, through a MessageChannel: setTimeout(0) is
     * clamped to 4 ms. That yield runs the tasks waiting, but promises no
     * animation frame or render step, which the gap between calls often
     * gave; and the frame is read as soon as its seek resolves, with no
     * gap, as `advance()` reads the live frames. The page stops at the
     * first seek that fails, drops, or draws another frame than live, and
     * that seek fails here as `draw()`'s would, with expect's diff for a
     * frame.
     */
    const drawAll = async (
      nrt: MountedGraphic,
      list: [number, string][],
      what: (time: number) => string
    ) => {
      for (let from = 0; from < list.length; from += SEEKS_PER_CALL) {
        const part = list.slice(from, from + SEEKS_PER_CALL);
        const got = await page.evaluate(
          async ([i, entries, body, refused, keyBody, formBody]) => {
            const win = window as TestWindow;
            const graphic = win.__graphics![i]!;
            const frameOf = new Function('g', `return (${body})(g)`) as (
              g: unknown
            ) => string | Promise<string>;
            const keyOf = new Function('a', `return (${keyBody})(a)`) as (
              a: unknown
            ) => string;
            const form = new Function('a', `return (${formBody})(a)`) as (
              a: unknown
            ) => unknown;
            const channel = new MessageChannel();
            const settle = () =>
              new Promise<void>((resolve) => {
                channel.port1.onmessage = () => resolve();
                channel.port2.postMessage(0);
              });
            try {
              for (let n = 0; n < entries.length; n++) {
                const [time, live] = entries[n]!;
                await settle();
                // In its answerForm() as soon as it is got, as live's
                // refusal was in the page it came from.
                const result = form(
                  await graphic.goToTime!.call(graphic, { timestamp: time })
                ) as
                  { statusCode?: number; statusMessage?: string } | undefined;
                const record = win.__tempoProbes?.[i];
                // Past the first action live refused: that refusal, whole,
                // too. 200 there covers the time between the call and the
                // action's start (an update refused once its first half has
                // played); the refused-seek tests pin the answer itself.
                const answered =
                  result?.statusCode === 200 ||
                  (refused !== null &&
                    time >= refused.at &&
                    keyOf(result) === keyOf(form(refused)));
                if (!answered || record?.drops.some((d) => d.at === time)) {
                  return { stop: n, result, record };
                }
                const frame = await frameOf(graphic);
                if (frame !== live) return { stop: n, result, record, frame };
              }
              return { record: win.__tempoProbes?.[i] };
            } finally {
              channel.port1.close();
            }
          },
          [
            nrt.index,
            part,
            frameOf.toString(),
            refusal ?? null,
            answerKey.toString(),
            answerForm.toString(),
          ] as const
        );
        if (got.record?.candidates !== undefined) {
          candidates = got.record.candidates;
        }
        if (got.stop === undefined) continue;
        const [time, live] = part[got.stop]!;
        const failure = seekFailure(
          id,
          time,
          what(time),
          got.result,
          got.record,
          refusal
        );
        if (failure) throw failure;
        expect(got.frame, what(time)).toBe(live);
        // The page stopped on a frame that compares equal here: never pass
        // over the seeks it left.
        throw new Error(`${what(time)}: the page stopped on this frame`);
      }
    };
    const orders: [string, [number, string][]][] = [
      ['forward', frames],
      ['backward', [...frames].reverse()],
      [
        'shuffled',
        frames
          .map((f, i) => [f, (i * 7919) % 97] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([f]) => f),
      ],
    ];
    for (const [order, list] of orders) {
      const nrt = await exported(false);
      await drawAll(nrt, list, (time) => `${order}, at ${time} ms`);
      await noDrop(nrt);
    }
    if (fromLoad) {
      const nrt = await exported(false, 'check');
      await drawAll(
        nrt,
        orders[2]![1],
        (time) => `from the load, at ${time} ms`
      );
      await noDrop(nrt);
    }
    expect(
      candidates ?? 0,
      "export checkpoints after the load in the schedule's plan"
    ).toBeGreaterThanOrEqual(minCandidates);
    if (candidates !== undefined) {
      test.info().annotations.push({
        type: 'checkpoints',
        description:
          candidates > 0
            ? `${candidates} candidate${candidates === 1 ? '' : 's'} after the load in the schedule's plan`
            : "no candidate after the load in the schedule's plan: every frame was built from the load, so the comparison cannot find a violation of the render contract's second part",
      });
    }
    // A first seek: evenly spread, and the first frame drawn with each
    // action (at its time, when that is on the grid).
    const picked = new Set<number>();
    for (let k = 0; k < firstSeeks; k++) {
      picked.add(Math.floor(((k + 0.5) * frames.length) / firstSeeks));
    }
    for (const [at] of actions) {
      const i = frames.findIndex(([time]) => time >= at);
      if (i >= 0) picked.add(i);
    }
    await page.goto('/');
    for (const i of [...picked].sort((a, b) => a - b)) {
      const [time, frame] = frames[i]!;
      const nrt = await exported(true);
      const what = `the first seek, to ${time} ms`;
      expect(await draw(nrt, time, what), what).toBe(frame);
      await noDrop(nrt);
      await nrt.dispose();
      await nrt.host((el) => el.remove());
    }
    expect(errors).toEqual([]);
  });
}
