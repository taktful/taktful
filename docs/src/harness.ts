import {
  Animation,
  createProgram,
  duration,
  type Program,
} from '@taktful/tempo';
import { isGraphicModule, mountGraphicDemo } from './graphic-demo.ts';
import { highlight } from './highlight.ts';

/**
 * What a demo gets besides its stage: a log under the stage, for markers,
 * outcomes and values a demo wants to show.
 */
export interface DemoContext {
  log(text: string): void;
}

/**
 * A demo that runs its own player (or anything else) instead of handing the
 * harness an animation to scrub. Each control becomes a button.
 */
export interface Live {
  /** A control may return a promise; a rejection is logged as an error. */
  controls?: Record<string, () => unknown>;
  dispose?(): void;
}

export type DemoFn = (stage: HTMLElement, ctx: DemoContext) => Animation | Live;

export interface DemoModule {
  /** A demo function, or an OGraf element class (graphic-demo.ts). */
  default: DemoFn | CustomElementConstructor;
  /** The stage's markup, set before the demo runs. */
  html?: string;
  /** How much of an endless animation the scrubber shows, in ms. */
  span?: number;
}

const demos = import.meta.glob<DemoModule>('../demos/*.ts');
const sources = import.meta.glob<string>('../demos/*.ts', {
  query: '?raw',
  import: 'default',
});

export function demoNames(): string[] {
  return Object.keys(demos).map((k) => k.slice('../demos/'.length, -3));
}

const DEFAULT_SPAN = 4000;

/**
 * The site's fonts. A demo that measures its text (`lines()`, `split()`)
 * waits for them, or it would measure the fallback's. One that fails to load
 * leaves the fallback in place.
 */
const fonts = Promise.allSettled(
  ["16px 'Radio Canada'", "16px 'Red Hat Mono'"].map((f) =>
    document.fonts.load(f)
  )
);

/**
 * The width the demos are laid out for. Demos move things by fixed pixel
 * distances, so on a narrower column the stage keeps this width and is
 * zoomed down to fit, rather than clipping what moves.
 */
const STAGE_WIDTH = 760;

/** Fits the stage to its host as the host resizes; returns the cleanup. */
function fitStage(host: HTMLElement, stage: HTMLElement): () => void {
  const fit = () => {
    const room = host.clientWidth;
    if (room >= STAGE_WIDTH || room === 0) {
      stage.style.removeProperty('width');
      stage.style.removeProperty('zoom');
    } else {
      stage.style.width = `${STAGE_WIDTH}px`;
      stage.style.zoom = String(room / STAGE_WIDTH);
    }
  };
  const observer = new ResizeObserver(fit);
  observer.observe(host);
  fit();
  return () => observer.disconnect();
}

/**
 * Rows of a stage start their boxes after a label; labels of different
 * lengths would start them, and so end them, at different places. Each label
 * in a set of rows gets the widest one's width. Layout widths, so a zoomed
 * stage measures the same.
 */
function alignLabels(stage: HTMLElement) {
  for (const rows of stage.querySelectorAll('.rows')) {
    const labels = [
      ...rows.querySelectorAll<HTMLElement>(':scope > .row > .label'),
    ];
    const widest = Math.max(0, ...labels.map((l) => l.offsetWidth));
    for (const l of labels) l.style.minWidth = `${widest}px`;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function timecode(ms: number): string {
  if (!Number.isFinite(ms)) return '∞';
  const s = Math.floor(ms / 1000);
  const rest = Math.floor(ms % 1000);
  return `${String(s).padStart(2, '0')}.${String(rest).padStart(3, '0')}`;
}

/** Shows the demo's source; for a page that wants the code without a stage. */
export async function mountSource(host: HTMLElement, name: string) {
  const load = sources[`../demos/${name}.ts`];
  if (!load) throw new Error(`no demo named ${name}`);
  const pre = el('pre', 'code');
  const code = el('code');
  code.innerHTML = highlight(trimSource(await load()));
  pre.append(code);
  host.append(pre);
}

// Files a page shows whole with data-file or in part with data-region: the
// docs' snippets, and the example files the pages name, one by one, so the
// site takes no other example file. A page that names another adds it here;
// the page tests list the two against each other. Paths in pages are from
// the repository's root.
const files = {
  ...import.meta.glob<string>('../snippets/**/*', {
    query: '?raw',
    import: 'default',
  }),
  ...import.meta.glob<string>(
    [
      '../../examples/audience/src/poll-tag/graphic.ts',
      '../../examples/audience/src/shared/poll.ts',
      '../../examples/news/playwright.soak.config.ts',
      '../../examples/news/soak/lower-third.spec.ts',
      '../../examples/news/src/lower-third/graphic.ts',
      '../../examples/news/src/shared/font.ts',
      '../../examples/news/src/shared/text-swap.ts',
      '../../examples/news/src/ticker/graphic.ts',
      '../../examples/own-element/src/shared/text-box.ts',
      '../../examples/own-element/src/text-box-by-hand/graphic.ts',
      '../../examples/own-element/src/text-box-class/graphic.ts',
      '../../examples/own-element/src/text-box-class/setup.ts',
      '../../examples/own-element/src/text-box-lit/graphic.ts',
      '../../examples/own-element/src/text-box-lit/manifest.ts',
      '../../examples/sports/src/scoreboard/graphic.ts',
      '../../examples/sports/src/scoreboard/manifest.ts',
      '../../examples/starter/playwright.config.ts',
      '../../examples/starter/src/text-box/graphic.ts',
      '../../examples/starter/src/text-box/manifest.ts',
      '../../examples/starter/src/text-box/style.css',
      '../../examples/starter/tests/bundle.spec.ts',
      '../../examples/starter/tests/live-equals-export.spec.ts',
      '../../examples/starter/tests/text-box.spec.ts',
      '../../examples/starter/tests/thumbnails.spec.ts',
      '../../examples/starter/vite.config.ts',
    ],
    { query: '?raw', import: 'default' }
  ),
};
const images = import.meta.glob<string>(
  ['../../examples/starter/src/text-box/thumbnail.png'],
  { query: '?url', import: 'default' }
);

/** A path from the repository's root, as a key of the globs above. */
function globKey(path: string): string {
  return path.startsWith('docs/') ? `../${path.slice(5)}` : `../../${path}`;
}

/** Files longer than this are shown folded. */
const FOLD_LINES = 80;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Shows a file whole, under its path. In docs/snippets, the lines before a
 * `// ---` line are set-up the page doesn't show. TypeScript is
 * highlighted; CSS and the rest are shown as written.
 */
export async function mountFile(host: HTMLElement, path: string) {
  const load = files[globKey(path)];
  host.classList.add('file');
  try {
    if (!load) throw new Error(`no file ${path}`);
    let src = (await load()).replace(/\n+$/, '');
    if (path.startsWith('docs/snippets/') && src.includes('\n// ---\n'))
      src = src.slice(src.indexOf('\n// ---\n') + 8);
    const pre = el('pre', 'code');
    const code = el('code');
    code.innerHTML = path.endsWith('.ts') ? highlight(src) : escapeHtml(src);
    pre.append(code);
    const lines = src.split('\n').length;
    if (lines > FOLD_LINES) {
      const fold = el('details', 'fold');
      fold.append(el('summary', undefined, `${path} · ${lines} lines`), pre);
      host.append(fold);
    } else host.append(el('div', 'file-name', path), pre);
  } catch (e) {
    host.dataset.state = 'error';
    host.append(el('div', 'demo-error', String((e as Error)?.message ?? e)));
  }
}

/** Strips the indent every non-empty line shares. */
function dedent(src: string): string {
  const lines = src.split('\n');
  const indent = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length)
  );
  return lines.map((l) => l.slice(indent)).join('\n');
}

/**
 * Shows a named region of a file, `path#name`: the lines between
 * `// docs:start name` and `// docs:end name`, without the markers, under
 * the file's path. For a page that explains part of a long file.
 */
export async function mountRegion(host: HTMLElement, region: string) {
  const [path = '', name = ''] = region.split('#');
  const load = files[globKey(path)];
  host.classList.add('file');
  try {
    if (!load) throw new Error(`no file ${path}`);
    const lines = (await load()).split('\n');
    const at = (marker: string) =>
      lines.findIndex((l) => l.trim() === `// docs:${marker} ${name}`);
    const start = at('start');
    const end = at('end');
    if (start < 0 || end < start)
      throw new Error(`no region ${name} in ${path}`);
    const src = dedent(lines.slice(start + 1, end).join('\n'));
    const pre = el('pre', 'code');
    const code = el('code');
    code.innerHTML = highlight(src);
    pre.append(code);
    host.append(el('div', 'file-name', `${path}, ${name}`), pre);
  } catch (e) {
    host.dataset.state = 'error';
    host.append(el('div', 'demo-error', String((e as Error)?.message ?? e)));
  }
}

/** Points an `<img data-image>` at the file's URL. */
export async function mountImage(img: HTMLImageElement, path: string) {
  const load = images[globKey(path)];
  if (!load) {
    img.alt = `no image ${path}`;
    img.dataset.state = 'error';
    return;
  }
  img.src = await load();
}

/** Drops the demo's own scaffolding comments; everything else is shown. */
function trimSource(src: string): string {
  return src.replace(/\n+$/, '');
}

export interface Mounted {
  dispose(): void;
}

export async function mountDemo(
  host: HTMLElement,
  name: string
): Promise<Mounted> {
  const loadMod = demos[`../demos/${name}.ts`];
  const loadSrc = sources[`../demos/${name}.ts`];
  if (!loadMod || !loadSrc) throw new Error(`no demo named ${name}`);
  const [mod, src] = await Promise.all([loadMod(), loadSrc(), fonts]);
  // The page changed while the demo loaded: build nothing.
  if (!host.isConnected) return { dispose() {} };

  host.classList.add('demo');
  const stage = el('div', 'stage');
  const bar = el('div', 'bar');
  const logBox = el('ol', 'log');
  const pre = el('pre', 'code');
  const code = el('code');
  code.innerHTML = highlight(trimSource(src));
  pre.append(code);
  // data-code="collapsed" folds the code behind a toggle, for a demo whose
  // source is long next to what the page says about it. data-code="none"
  // shows none: the demo re-exports an example's graphic, and the page shows
  // the example's files.
  let source: HTMLElement | null = pre;
  if (host.dataset.code === 'collapsed') {
    const fold = el('details', 'fold');
    fold.append(el('summary', undefined, 'Show the code'), pre);
    source = fold;
  } else if (host.dataset.code === 'none') source = null;
  host.append(stage, bar, logBox, ...(source ? [source] : []));
  // A graphic sizes itself to its screen; it gets no zoom.
  if (isGraphicModule(mod))
    return mountGraphicDemo(mod, { host, stage, bar, logBox });
  const demo = mod.default as DemoFn;
  host.dataset.state = 'idle';
  const unfit = fitStage(host, stage);

  const log = (text: string) => {
    const li = el('li', undefined, text);
    logBox.append(li);
    logBox.classList.add('has');
    while (logBox.children.length > 30) logBox.firstElementChild?.remove();
    logBox.scrollTop = logBox.scrollHeight;
  };
  const fail = (e: unknown) => {
    host.dataset.state = 'error';
    const box = el('div', 'demo-error', String((e as Error)?.message ?? e));
    stage.replaceChildren(box);
    console.error(e);
  };

  // Each build logs only while it is the current one, so a promise of an
  // instance that Rebuild or Restart replaced cannot write into the next.
  let builds = 0;
  const build = (): Animation | Live | null => {
    stage.innerHTML = mod.html ?? '';
    const mine = ++builds;
    const scoped = (text: string) => {
      if (mine === builds) log(text);
    };
    try {
      const made = demo(stage, { log: scoped });
      alignLabels(stage);
      return made;
    } catch (e) {
      fail(e);
      return null;
    }
  };

  const first = build();
  const scrub = (anim: Animation) =>
    scrubbed(host, bar, anim, build, mod, log, fail);
  // A live demo whose Rebuild gives an animation (the WGSL demo, once a late
  // GPU answer has come) is scrubbed from then on.
  let inner: Mounted = !first
    ? { dispose() {} }
    : first instanceof Animation
      ? scrub(first)
      : live(host, bar, first, build, logBox, (anim) => {
          bar.replaceChildren();
          host.dataset.state = 'idle';
          inner = scrub(anim);
        });
  return {
    dispose() {
      unfit();
      inner.dispose();
    },
  };
}

function live(
  host: HTMLElement,
  bar: HTMLElement,
  first: Live,
  build: () => Animation | Live | null,
  logBox: HTMLElement,
  toScrubbed: (anim: Animation) => void
): Mounted {
  let current: Live = first;
  let round = 0;
  host.dataset.state = 'live';
  host.dataset.pending = '0';
  const pending = (d: number) =>
    (host.dataset.pending = String(Number(host.dataset.pending) + d));
  const failed = (e: unknown) => {
    const li = el('li', 'err', String((e as Error)?.message ?? e));
    logBox.append(li);
    logBox.classList.add('has');
  };
  const render = () => {
    bar.replaceChildren();
    for (const [label, fn] of Object.entries(current.controls ?? {})) {
      const b = el('button', 'btn', label);
      b.addEventListener('click', () => {
        try {
          const result = fn();
          if (result instanceof Promise) {
            // The page test waits for data-pending to be 0. A result that
            // settles after a rebuild belongs to the old instance.
            const mine = round;
            pending(1);
            result
              .catch((e) => mine === round && failed(e))
              .finally(() => mine === round && pending(-1));
          }
        } catch (e) {
          failed(e);
        }
      });
      bar.append(b);
    }
    const again = el('button', 'btn ghost', 'Rebuild');
    again.title = 'Run the demo again from scratch';
    again.addEventListener('click', () => {
      round++;
      host.dataset.pending = '0';
      current.dispose?.();
      logBox.replaceChildren();
      logBox.classList.remove('has');
      const next = build();
      if (next instanceof Animation) {
        delete host.dataset.pending;
        toScrubbed(next);
      } else if (next) {
        current = next;
        render();
      }
    });
    bar.append(again);
  };
  render();
  return { dispose: () => current.dispose?.() };
}

function scrubbed(
  host: HTMLElement,
  bar: HTMLElement,
  first: Animation,
  build: () => Animation | Live | null,
  mod: DemoModule,
  log: (text: string) => void,
  fail: (e: unknown) => void
): Mounted {
  let program: Program | null = null;
  let anim = first;
  let total = duration(anim);
  let span = Number.isFinite(total) ? total : (mod.span ?? DEFAULT_SPAN);
  let t = 0;
  let playing = false;
  let last = 0;
  let raf = 0;
  let visible = false;
  let played = false;

  const play = el('button', 'btn play', 'Play');
  const restart = el('button', 'btn ghost', 'Restart');
  const range = el('input', 'scrub');
  range.type = 'range';
  // Named for a screen reader by the section the demo is in.
  const section = host.closest('section')?.querySelector('h2')
    ?.firstChild?.textContent;
  range.setAttribute(
    'aria-label',
    section ? `Animation time: ${section}` : 'Animation time'
  );
  range.min = '0';
  range.step = 'any';
  const clock = el('span', 'timecode');
  bar.append(play, restart, range, clock);

  const place = () => {
    try {
      program = createProgram({ onWarning: (m) => log(`warning: ${m}`) });
      program.place(anim, { at: 0 });
    } catch (e) {
      program = null;
      fail(e);
    }
  };

  /** Writes a time; false if there is no program or the write threw. */
  const show = (next: number): boolean => {
    if (!program) return false;
    const prev = t;
    t = next;
    try {
      if (t > prev) {
        for (const m of program.markersBetween(prev, t)) {
          const data = m.data === undefined ? '' : ` ${JSON.stringify(m.data)}`;
          log(`marker ${m.name}${data} at ${Math.round(m.time)} ms`);
        }
      }
      program.write(t);
    } catch (e) {
      stop();
      fail(e);
      return false;
    }
    range.max = String(span);
    range.value = String(Math.min(t, span));
    range.style.setProperty('--at', String(Math.min(t / span, 1)));
    clock.textContent = `${timecode(t)} / ${timecode(total)}`;
    return true;
  };

  const frame = (now: number) => {
    if (!playing) return;
    const dt = now - last;
    last = now;
    let next = t + dt;
    if (Number.isFinite(total) && next >= total) {
      show(total);
      stop();
      return;
    }
    show(next);
    raf = requestAnimationFrame(frame);
  };

  const start = () => {
    if (!program) return;
    if (Number.isFinite(total) && t >= total) show(0);
    playing = true;
    played = true;
    host.dataset.state = 'playing';
    play.textContent = 'Pause';
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  function stop() {
    playing = false;
    cancelAnimationFrame(raf);
    if (host.dataset.state === 'playing') host.dataset.state = 'paused';
    play.textContent = 'Play';
  }

  play.addEventListener('click', () => (playing ? stop() : start()));
  restart.addEventListener('click', () => {
    stop();
    // A fresh build and bind, so captured starts are read again. A restore
    // can throw (a shader whose device is lost): the fresh build goes ahead,
    // and its first write shows the error if it is still there.
    try {
      program?.restore();
    } catch {
      // Shown by show(0) below, if it lasts.
    }
    const next = build();
    if (!(next instanceof Animation)) return;
    anim = next;
    total = duration(anim);
    span = Number.isFinite(total) ? total : (mod.span ?? DEFAULT_SPAN);
    t = 0;
    place();
    // A write that throws shows its error, and nothing plays.
    if (show(0)) start();
  });
  range.addEventListener('input', () => {
    stop();
    // Scrubbing backwards reports no markers; a seek is not playback.
    const next = Number(range.value);
    if (next < t) t = next;
    show(next);
  });

  place();
  show(0);

  const io = new IntersectionObserver((entries) => {
    visible = entries.some((e) => e.isIntersecting);
    if (visible && !played) start();
    else if (!visible && playing && !Number.isFinite(total)) stop();
  });
  io.observe(host);

  return {
    dispose() {
      stop();
      io.disconnect();
      try {
        program?.restore();
      } catch {
        // The page is going away anyway.
      }
    },
  };
}
