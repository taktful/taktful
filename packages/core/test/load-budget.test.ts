import { defineGraphic, gdd, type GraphicDescriptor } from '@taktful/schema';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
} from 'vitest';
import type { ControllerOptions, Graphic } from '../src/controller.ts';
import { ografElement, type GraphicOptions } from '../src/create.ts';
import {
  loadBudget,
  loadFont,
  loadWithin,
  preloadImage,
  type LoadBudget,
  type LoadBudgetControl,
} from '../src/dom.ts';
import type { OgrafGraphic } from '../src/element.ts';

// Happy DOM has neither FontFace nor document.fonts, and its images never
// decode. Each file's URL says how it loads: `stall` never, `fail` rejects,
// `ms-N` after N ms, `now` resolved already.
function after(url: string): Promise<void> {
  const name = url.split('/').pop()!;
  if (name.startsWith('stall')) return new Promise(() => {});
  if (name.startsWith('fail')) return Promise.reject(new Error('404'));
  if (name.startsWith('now')) return Promise.resolve();
  const ms = Number(/^ms-(\d+)/.exec(name)![1]);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FakeFontFace {
  status: FontFaceLoadStatus = 'unloaded';
  #loading: Promise<this> | undefined;
  readonly #source: string;
  constructor(_family: string, source: string) {
    this.#source = source;
  }
  load(): Promise<this> {
    this.status = 'loading';
    this.#loading ??= after(/url\("(.*)"\)/.exec(this.#source)![1]!).then(
      () => {
        this.status = 'loaded';
        return this;
      },
      (error: unknown) => {
        this.status = 'error';
        throw error;
      }
    );
    return this.#loading;
  }
}

let warn: { mock: { calls: unknown[][] }; mockRestore(): void };
const warnings = () => warn.mock.calls.map((args) => String(args[0]));
const { decode } = HTMLImageElement.prototype;
// Each test its own families: the registry of faces is page-wide.
let n = 0;
const family = (name: string) => `budget-test ${name} ${++n}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('FontFace', FakeFontFace);
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { add() {}, delete() {} },
  });
  HTMLImageElement.prototype.decode = function () {
    return after(this.src);
  };
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as { fonts?: unknown }).fonts;
  HTMLImageElement.prototype.decode = decode;
  warn.mockRestore();
});

/** Resolves with `work`'s result and the ms it took on the fake clock. */
async function timed<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  let done = false;
  let value!: T;
  void work.then((v) => {
    value = v;
    done = true;
  });
  // Timer by timer, each followed by the promise chains it settles, so the
  // clock stops where the work settled.
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  await settle();
  while (!done) {
    if (vi.getTimerCount() === 0) throw new Error('waits on no timer');
    await vi.advanceTimersToNextTimerAsync();
    await settle();
  }
  return { value, ms: performance.now() - start };
}

describe('loadBudget', () => {
  test('one budget bounds a build and a prepare, run one after another', async () => {
    const budget = loadBudget(1500);
    const sans = family('sans');
    // As load() runs them: the font in build(), then the images in prepare().
    const { value, ms } = await timed(
      (async () => {
        const font = await loadFont({
          family: sans,
          url: 'https://x/ms-300.woff2',
          budget,
        });
        const images = await Promise.all([
          preloadImage('https://x/ms-400.png', { budget }),
          preloadImage('https://x/stall-logo.png', { budget }),
        ]);
        return { font, images };
      })()
    );
    // Without the budget: 300 ms, then 3000 for the stalled logo.
    expect(ms).toBe(1500);
    // The font and the first image finished in time, and count.
    expect(value.font?.status).toBe('loaded');
    expect(value.images).toEqual([true, false]);
    expect(warnings()).toEqual([
      'Image https://x/stall-logo.png not loaded within the load budget of 1500 ms',
    ]);
  });

  test('a stalled font spends the budget; what is ready by then still counts', async () => {
    const budget = loadBudget(1000);
    const serif = family('serif');
    const { value, ms } = await timed(
      (async () => {
        const fonts = await Promise.all([
          loadFont({ family: serif, url: 'https://x/stall.woff2', budget }),
          loadFont({
            family: family('mono'),
            url: 'https://x/ms-600.woff2',
            budget,
          }),
        ]);
        const images = await Promise.all([
          preloadImage('https://x/now-flag.png', { budget }),
          preloadImage('https://x/stall-flag.png', { budget }),
          preloadImage('https://x/ms-50.png', { budget }),
        ]);
        return { fonts, images };
      })()
    );
    // Not the font's own 2000 ms, nor 3000 more for the images.
    expect(ms).toBe(1000);
    expect(value.fonts[0]).toBeUndefined();
    expect(value.fonts[1]?.status).toBe('loaded');
    // Spent: an image decoded already counts, the others are given up.
    expect(value.images).toEqual([true, false, false]);
    expect(warnings()).toEqual([
      `Font ${serif} not loaded within the load budget of 1000 ms`,
      'Image https://x/stall-flag.png not loaded within the load budget of 1000 ms',
      'Image https://x/ms-50.png not loaded within the load budget of 1000 ms',
    ]);
  });

  test('a shorter timeoutMs of its own wins, with the warning of its own', async () => {
    const budget = loadBudget(2500);
    const sans = family('sans');
    const { value, ms } = await timed(
      loadFont({
        family: sans,
        url: 'https://x/stall.woff2',
        timeoutMs: 500,
        budget,
      })
    );
    expect(ms).toBe(500);
    expect(value).toBeUndefined();
    expect(warnings()).toEqual([`Font ${sans} not loaded within 500 ms`]);
    // The rest of the budget is still there for the next load.
    expect(budget.remaining()).toBe(2000);
  });

  test('a longer timeoutMs is cut short by the budget', async () => {
    const budget = loadBudget(800);
    const { value, ms } = await timed(
      preloadImage('https://x/stall.png', { timeoutMs: 5000, budget })
    );
    expect(ms).toBe(800);
    expect(value).toBe(false);
  });

  test('once ended, loads wait their own timeouts again', async () => {
    const budget = loadBudget(500);
    await timed(preloadImage('https://x/stall-a.png', { budget }));
    expect(budget.remaining()).toBe(0);
    // load() is over: render() ended it. An update's prepare() comes later.
    budget.end();
    budget.end();
    expect(budget.remaining()).toBe(Infinity);
    const image = await timed(
      preloadImage('https://x/stall-b.png', { budget })
    );
    expect(image).toEqual({ value: false, ms: 3000 });
    const sans = family('sans');
    const font = await timed(
      loadFont({ family: sans, url: 'https://x/stall.woff2', budget })
    );
    expect(font).toEqual({ value: undefined, ms: 2000 });
    expect(warnings().slice(1)).toEqual([
      `Font ${sans} not loaded within 2000 ms`,
    ]);
  });

  test('a font loaded by an earlier instance is ready with the budget spent', async () => {
    const sans = family('sans');
    const source = { family: sans, url: 'https://x/ms-100.woff2' };
    const first = await timed(loadFont(source));
    expect(first.value?.status).toBe('loaded');
    const budget = loadBudget(0);
    const second = await timed(loadFont({ ...source, budget }));
    expect(second.value).toBe(first.value);
    expect(warnings()).toEqual([]);
  });

  test('a load that fails is not a budget warning', async () => {
    const budget = loadBudget(1000);
    const sans = family('sans');
    const { value, ms } = await timed(
      Promise.all([
        loadFont({ family: sans, url: 'https://x/fail.woff2', budget }),
        preloadImage('https://x/fail.png', { budget }),
      ])
    );
    expect(value).toEqual([undefined, false]);
    expect(ms).toBe(0);
    expect(warnings()).toEqual([
      `Font ${sans} failed to load from https://x/fail.woff2`,
    ]);
  });

  test('the default budget is 2500 ms', async () => {
    const budget = loadBudget();
    expect(budget.ms).toBe(2500);
    const { ms } = await timed(preloadImage('https://x/stall.png', { budget }));
    expect(ms).toBe(2500);
  });
});

describe('the loaders without a budget', () => {
  test('a font waits 2000 ms, an image 3000, as before', async () => {
    const sans = family('sans');
    const font = await timed(
      loadFont({ family: sans, url: 'https://x/stall.woff2' })
    );
    expect(font).toEqual({ value: undefined, ms: 2000 });
    const image = await timed(preloadImage('https://x/stall.png'));
    expect(image).toEqual({ value: false, ms: 3000 });
    // An image that times out on its own timeout is not warned about.
    expect(warnings()).toEqual([`Font ${sans} not loaded within 2000 ms`]);
  });

  test('a wait longer than a timer keeps means no time limit, and the load does not give up at once (issue 1, item 30)', async () => {
    // setTimeout fires a delay over 2^31 - 1 ms at once.
    for (const timeoutMs of [2 ** 31, Infinity]) {
      const font = await timed(
        loadFont({
          family: family('sans'),
          url: 'https://x/ms-5000.woff2',
          timeoutMs,
        })
      );
      expect(font.value?.status).toBe('loaded');
      expect(font.ms).toBe(5000);
      const image = await timed(
        preloadImage('https://x/ms-5000.png', { timeoutMs })
      );
      expect(image).toEqual({ value: true, ms: 5000 });
    }
    const budget = loadBudget(30 * 86_400_000);
    const image = await timed(
      preloadImage('https://x/ms-5000.png', { budget })
    );
    expect(image).toEqual({ value: true, ms: 5000 });
    expect(warnings()).toEqual([]);
  });
});

describe('loadWithin', () => {
  test('the value of work done in time', async () => {
    const { value, ms } = await timed(
      loadWithin(
        after('https://x/ms-200').then(() => 7),
        { what: 'Seven' }
      )
    );
    expect(value).toEqual({ ok: true, value: 7 });
    expect(ms).toBe(200);
    expect(warnings()).toEqual([]);
  });

  test('3000 ms by default, or timeoutMs, then a timeout without a warning', async () => {
    expect(
      await timed(loadWithin(after('https://x/stall'), { what: 'Data' }))
    ).toEqual({ value: { ok: false, reason: 'timeout' }, ms: 3000 });
    expect(
      await timed(
        loadWithin(after('https://x/stall'), { what: 'Data', timeoutMs: 400 })
      )
    ).toEqual({ value: { ok: false, reason: 'timeout' }, ms: 400 });
    expect(warnings()).toEqual([]);
  });

  test('work that rejects fails at once, with its error, never rejecting', async () => {
    const error = new Error('404');
    const { value, ms } = await timed(
      loadWithin(Promise.reject(error), { what: 'Data' })
    );
    expect(value).toEqual({ ok: false, reason: 'failed', error });
    expect(ms).toBe(0);
    // A rejection with undefined is a failure too, not a success.
    const odd = await timed(
      loadWithin(Promise.reject(undefined), { what: 'Data' })
    );
    expect(odd.value).toEqual({
      ok: false,
      reason: 'failed',
      error: undefined,
    });
    expect(warnings()).toEqual([]);
  });

  test('the budget gives it up with the warning, and a shorter timeoutMs wins', async () => {
    const budget = loadBudget(1200);
    const { value, ms } = await timed(
      Promise.all([
        loadWithin(after('https://x/stall'), { what: 'Scores', budget }),
        loadWithin(after('https://x/ms-500'), { what: 'Names', budget }),
        loadWithin(after('https://x/stall'), {
          what: 'Flags',
          timeoutMs: 300,
          budget,
        }),
      ])
    );
    expect(ms).toBe(1200);
    expect(value).toEqual([
      { ok: false, reason: 'timeout' },
      { ok: true, value: undefined },
      { ok: false, reason: 'timeout' },
    ]);
    expect(warnings()).toEqual([
      'Scores not loaded within the load budget of 1200 ms',
    ]);
  });

  test('an abort before or during the wait, and a later rejection is handled', async () => {
    const controller = new AbortController();
    controller.abort();
    let rejectLate!: (error: Error) => void;
    const late = new Promise<void>((_, reject) => (rejectLate = reject));
    expect(
      await timed(loadWithin(late, { what: 'Data', signal: controller.signal }))
    ).toEqual({ value: { ok: false, reason: 'aborted' }, ms: 0 });
    rejectLate(new Error('late'));

    const during = new AbortController();
    setTimeout(() => during.abort(), 250);
    const { value, ms } = await timed(
      loadWithin(after('https://x/stall'), {
        what: 'Data',
        signal: during.signal,
      })
    );
    expect(value).toEqual({ ok: false, reason: 'aborted' });
    expect(ms).toBe(250);
    // The wait's own timer is gone: nothing is left to fire.
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a timeoutMs past 2^31 - 1, or Infinity, is no time limit', async () => {
    for (const timeoutMs of [2 ** 31, Infinity]) {
      expect(
        await timed(
          loadWithin(after('https://x/ms-5000'), { what: 'Data', timeoutMs })
        )
      ).toEqual({ value: { ok: true, value: undefined }, ms: 5000 });
    }
  });
});

describe("the controller's load budget", () => {
  const schema = gdd.object({
    logo: gdd.singleLine({ default: 'https://x/stall-logo.png' }),
  });
  const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
  let tags = 0;

  /**
   * A graphic that loads a font in build() and the logo of its data in
   * prepare(), both with `graphic.loadBudget`, as the examples do. `hooks`
   * add to or replace them.
   */
  function budgeted(
    font: string,
    options: Partial<GraphicOptions<GraphicDescriptor, boolean>> = {},
    hooks: { build?: () => void | Promise<void> } = {}
  ) {
    const descriptor = defineGraphic({ id: 'budget', name: 'Budget', schema });
    let seen: Graphic<typeof descriptor> | undefined;
    const prepared: boolean[] = [];
    const tag = `budget-graphic-${++tags}`;
    customElements.define(
      tag,
      class extends (ografElement(descriptor, {
        url: 'https://x/b.mjs',
        ...options,
        setup: (graphic) => {
          seen = graphic;
          return {
            async build() {
              await loadFont({
                family: family('controller'),
                url: font,
                budget: graphic.loadBudget,
              });
              await hooks.build?.();
            },
            prepare: (data, signal) =>
              preloadImage(data.logo, { signal, budget: graphic.loadBudget }),
            render: (_data, ready) => void prepared.push(Boolean(ready)),
          };
        },
      }) as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as OgrafGraphic<
      typeof descriptor
    >;
    document.body.append(element);
    return { element, prepared, graphic: () => seen! };
  }

  afterEach(() => document.body.replaceChildren());

  test('bounds build() and the prepare() of load(), and ends when load() resolves', async () => {
    const { element, prepared, graphic } = budgeted('https://x/stall.woff2');
    const loaded = await timed(element.load(load));
    // Not 2000 ms for the font and 3000 more for the logo.
    expect(loaded).toEqual({ value: { statusCode: 200 }, ms: 2500 });
    expect(prepared).toEqual([false]);
    expect(graphic().loadBudget.ms).toBe(2500);
    // Ended, though the graphic did nothing to end it.
    expect(graphic().loadBudget.remaining()).toBe(Infinity);
    expect(warnings().filter((w) => w.includes('2500 ms'))).toHaveLength(2);
  });

  test('a prepare() after load() waits its own timeouts', async () => {
    const { element, prepared } = budgeted('https://x/now.woff2');
    expect((await timed(element.load(load))).ms).toBe(2500);
    // An update's prepare(), off air: the logo's own 3000 ms.
    const updated = await timed(
      element.updateAction({
        data: { logo: 'https://x/stall-update.png' },
        skipAnimation: true,
      })
    );
    expect(updated).toEqual({ value: { statusCode: 200 }, ms: 3000 });
    expect(prepared).toEqual([false, false]);
    // One that decodes in time shows.
    const ready = await timed(
      element.updateAction({
        data: { logo: 'https://x/ms-2800.png' },
        skipAnimation: true,
      })
    );
    expect(ready.ms).toBe(2800);
    expect(prepared).toEqual([false, false, true]);
  });

  test('a load() that fails ends it', async () => {
    const { element, graphic } = budgeted(
      'https://x/ms-100.woff2',
      {},
      {
        build() {
          throw new Error('No data');
        },
      }
    );
    const loaded = await timed(element.load(load));
    expect(loaded).toEqual({
      value: { statusCode: 500, statusMessage: 'No data' },
      ms: 100,
    });
    expect(graphic().loadBudget.remaining()).toBe(Infinity);
  });

  test('a dispose() during load() ends it when load() resolves', async () => {
    let started!: () => void;
    const building = new Promise<void>((resolve) => (started = resolve));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const { element, graphic } = budgeted(
      'https://x/now.woff2',
      {},
      {
        build: () => {
          started();
          return gate;
        },
      }
    );
    const loaded = element.load(load);
    await building;
    const disposed = element.dispose({});
    // load() has not resolved: build() is still running.
    expect(graphic().loadBudget.remaining()).toBe(2500);
    open();
    expect(await loaded).toMatchObject({ statusCode: 409 });
    expect(graphic().loadBudget.remaining()).toBe(Infinity);
    await disposed;
  });

  test('counts from the start of load(), anew for a load() refused before setup()', async () => {
    const { element, graphic } = budgeted('https://x/stall.woff2');
    expect(
      await element.load({ ...load, renderType: 'non-realtime' })
    ).toMatchObject({ statusCode: 400 });
    vi.advanceTimersByTime(10_000);
    const loaded = await timed(element.load(load));
    expect(loaded).toEqual({ value: { statusCode: 200 }, ms: 2500 });
    expect(graphic().loadBudget.remaining()).toBe(Infinity);
  });

  test('loadBudgetMs sets its length; Infinity leaves each load its own timeout', async () => {
    const short = budgeted('https://x/stall.woff2', { loadBudgetMs: 1000 });
    expect((await timed(short.element.load(load))).ms).toBe(1000);
    expect(short.graphic().loadBudget.ms).toBe(1000);
    const none = budgeted('https://x/stall.woff2', { loadBudgetMs: Infinity });
    expect((await timed(none.element.load(load))).ms).toBe(5000);
    expect(warnings().slice(-1)).toEqual([
      expect.stringMatching(/^Font .* not loaded within 2000 ms$/),
    ]);
  });

  test('a loadBudgetMs that is not a number of 0 or more fails load()', async () => {
    for (const ms of [-1, Number.NaN]) {
      const { element } = budgeted('https://x/now.woff2', {
        loadBudgetMs: ms,
      });
      expect(await element.load(load)).toEqual({
        statusCode: 500,
        statusMessage: `"budget": loadBudgetMs must be a number of 0 or more, not ${ms}`,
      });
    }
    const zero = budgeted('https://x/stall.woff2', { loadBudgetMs: 0 });
    expect((await timed(zero.element.load(load))).ms).toBe(0);
  });

  test('typed: hooks read it, only the controller ends it', () => {
    expectTypeOf<
      Graphic<GraphicDescriptor>['loadBudget']
    >().toEqualTypeOf<LoadBudget>();
    expectTypeOf<LoadBudget>().not.toHaveProperty('end');
    expectTypeOf<LoadBudgetControl>().toHaveProperty('end');
    expectTypeOf(loadBudget()).toEqualTypeOf<LoadBudgetControl>();
    expectTypeOf<
      ControllerOptions<GraphicDescriptor, unknown>['loadBudgetMs']
    >().toEqualTypeOf<number | undefined>();
    // The loaders take either.
    expectTypeOf<LoadBudget>().toMatchTypeOf<
      NonNullable<Parameters<typeof preloadImage>[1]>['budget']
    >();
    const descriptor = defineGraphic({ id: 'typed', name: 'Typed', schema });
    ografElement(descriptor, {
      url: 'https://x/t.mjs',
      loadBudgetMs: 1500,
      setup: (graphic) => ({
        render() {
          // @ts-expect-error: load() ends it, not a hook
          graphic.loadBudget.end();
        },
      }),
    });
    ografElement(descriptor, {
      url: 'https://x/t.mjs',
      // @ts-expect-error: a number of ms
      loadBudgetMs: '1500',
      setup: () => ({}),
    });
    expect(true).toBe(true);
  });
});
