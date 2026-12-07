import { defineGraphic, gdd } from '@taktful/schema';
import { fromTo, set, to, TempoError, type Clock } from '@taktful/tempo';
import { createGlslShader, type Shader } from '@taktful/tempo/shader';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  countingTexture,
  fakeCanvas,
  fakePixels,
  type FakeCanvas,
} from '../../tempo/test/support/fake-gl.ts';
import type { GraphicController } from '@taktful/core';
import { createTempoGraphic } from '../src/tempo.ts';

// §6.21, taktful with a shader graphic (§7): a render's bind error is a
// refusal, a draw error is not; the seek check fails a non-real-time seek
// when a canvas in the stage has an outstanding failure, at
// setActionsSchedule()'s redraw too; a render without its prepare, guarded,
// and a hook that animates only uniforms; the stop behind a superseded
// update, pinned as a known difference. The GLSL shader runs on a fake
// WebGL2 context (happy-dom has none); the news example runs it in Chromium.

const descriptor = defineGraphic({
  id: 'shader-test',
  name: 'Shader test',
  schema: gdd.object({
    text: gdd.singleLine({ default: 'A' }),
    image: gdd.singleLine({ default: '' }),
  }),
  supportsNonRealTime: true,
});
type Data = { text: string; image: string };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const code = (r: unknown) =>
  (r as { statusCode?: number } | undefined)?.statusCode;

const graphics: GraphicController<typeof descriptor, unknown>[] = [];
let errors: unknown[];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((e: unknown) => {
    errors.push(e);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  for (const g of graphics.splice(0)) await g.dispose().catch(() => {});
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

/** A clock the test moves, as in tempo.test.ts. */
function manualClock() {
  let now = 0;
  const frames = new Set<(t: number) => void>();
  let timers: { at: number; cb: () => void }[] = [];
  let afterFrame: (() => void)[] = [];
  const clock: Clock = {
    now: () => now,
    frame(cb) {
      frames.add(cb);
      return () => frames.delete(cb);
    },
    timeout(at, cb) {
      const timer = { at, cb };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    afterFrame(cb) {
      afterFrame.push(cb);
    },
  };
  return {
    clock,
    async advance(to: number) {
      await flush();
      for (;;) {
        const frame = Math.floor(now / 20) * 20 + 20;
        const timer = Math.min(...timers.map((t) => t.at));
        const next = Math.min(frame, Math.max(timer, now));
        if (next > to) break;
        now = next;
        const due = timers.filter((t) => t.at <= now);
        timers = timers.filter((t) => t.at > now);
        for (const t of due) {
          t.cb();
          await flush();
        }
        if (now === frame) {
          for (const cb of [...frames]) cb(now);
          const ends = afterFrame;
          afterFrame = [];
          for (const cb of ends) cb();
        }
        await flush();
      }
      now = to;
      await flush();
    },
  };
}

/**
 * An image texture's stand-in: a source is loaded once load() resolved for
 * it, as imageTexture's rule says (§5.11).
 */
function imageLike() {
  const loaded = new Set<string>();
  return {
    loaded,
    async load(source: string) {
      await Promise.resolve();
      loaded.add(source);
    },
    check(source: string) {
      if (source !== '' && !loaded.has(source)) {
        throw new Error(`${source} is not loaded`);
      }
    },
    rasterize(source: string) {
      this.check(source);
      return fakePixels(source);
    },
  };
}

interface Options {
  /** The render sets '' for the image when its prepare did not run. */
  guard?: boolean;
  /** The image's prepare waits for this before loading. */
  holdImage?: (source: string) => Promise<void> | undefined;
  /** updateIn sets the image source (against §7's duty) instead of a uniform. */
  hookSetsImage?: boolean;
  /** A time loop binds the shader while on air. */
  loop?: boolean;
  /** The text texture's sources that wait for a load(). */
  waitingText?: string[];
  /** A logo no render sets, whose source waits for a load() at creation. */
  logoWaiting?: boolean;
  /** Await load() in build. Default true. */
  awaitLoad?: boolean;
}

/**
 * A lower third drawn by a shader: a text from the data set by the render,
 * an image the data names, loaded by prepare, and a glow uniform the take
 * and the in-place update animate.
 */
function make(options: Options = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  let fake!: FakeCanvas;
  let shader!: Shader<{ glow: number }, 'texName' | 'texImage' | 'texLogo'>;
  const names = countingTexture({ waiting: options.waitingText ?? [] });
  const logos = countingTexture({ waiting: ['logo'] });
  const images = imageLike();
  const renders: { text: string; image: string; prepared: unknown }[] = [];
  const graphic = createTempoGraphic(host, descriptor, {
    url: 'https://renderer.example/shader-test.mjs',
    setup(g) {
      fake = fakeCanvas();
      shader = createGlslShader({
        canvas: fake.canvas,
        width: 16,
        height: 8,
        fragment: `uniform float glow; uniform sampler2D texName; uniform sampler2D texImage; uniform sampler2D texLogo;
          void main() { fragColor = (texture(texName, uv) + texture(texImage, uv) + texture(texLogo, uv)) * glow; }`,
        uniforms: { glow: 0 },
        textures: {
          texName: { texture: names, source: '' },
          texImage: { texture: images, source: '' },
          texLogo: {
            texture: logos,
            source: options.logoWaiting ? 'logo' : '',
          },
        },
        onError: () => {},
      });
      g.stage.append(shader.canvas);
      return {
        async build() {
          if (options.awaitLoad !== false) await shader.load();
        },
        async prepare(data: Data) {
          if (data.image) {
            await options.holdImage?.(data.image);
            await shader.load({ texImage: data.image });
          }
          return true;
        },
        render(data: Data, prepared: true | undefined) {
          const image =
            options.guard && prepared === undefined ? '' : data.image;
          renders.push({ text: data.text, image, prepared });
          shader.set({ texName: data.text, texImage: image });
        },
        take: () => fromTo(shader, { glow: 0 }, { glow: 1, duration: 200 }),
        takeout: () => to(shader, { glow: 0, duration: 1000, ease: 'linear' }),
        update: (_prev: Data, next: Data) => ({
          out: () => to(shader, { glow: 0.5, duration: 100 }),
          in: () =>
            options.hookSetsImage
              ? set(shader, { texImage: next.image })
              : to(shader, { glow: 1, duration: 100 }),
        }),
        whileOnAir: options.loop
          ? () => to(shader, { glow: 0.9, duration: 500, iterations: Infinity })
          : undefined,
        teardown: () => shader.dispose(),
      } as never;
    },
  });
  graphics.push(graphic as never);
  return {
    graphic,
    get shader() {
      return shader;
    },
    get fake() {
      return fake;
    },
    names,
    images,
    logos,
    renders,
  };
}

const realtime = (clock?: Clock) =>
  ({
    renderType: 'realtime',
    renderCharacteristics: clock ? { v_clock: clock } : {},
  }) as never;
const nonRealTime = {
  renderType: 'non-realtime',
  renderCharacteristics: {},
} as never;

const schedule = (...actions: [number, string, object?][]) =>
  ({
    schedule: actions.map(([timestamp, type, params]) => ({
      timestamp,
      action: { type, params: params ?? {} },
    })),
  }) as never;

describe("a render's bind error is a refusal, a draw error is not (§7)", () => {
  test('a render whose set() refuses a value is a refusal live and in export', async () => {
    const live = make({ waitingText: ['Later'] });
    await live.graphic.load(realtime());
    // 'Later' is never loaded.
    const r = await live.graphic.updateAction({
      data: { text: 'Later', image: '' },
    });
    expect(code(r)).toBe(400);
    expect(live.graphic.data.text).not.toBe('Later');

    const nrt = make({ waitingText: ['Later'] });
    await nrt.graphic.load(nonRealTime);
    await nrt.graphic.setActionsSchedule(
      schedule(
        [0, 'playAction', { skipAnimation: true }],
        [100, 'updateAction', { data: { text: 'Later', image: '' } }]
      )
    );
    // Drawn without it, and answered 400, as live (issue 1, item 82).
    expect(code(await nrt.graphic.goToTime({ timestamp: 500 }))).toBe(400);
    expect(nrt.shader.texName).not.toBe('Later');
  });

  test('a render whose set() draw fails is not a refusal: the graphic stays on air and the shader carries the failure', async () => {
    const live = make();
    await live.graphic.load(realtime());
    await live.graphic.playAction({ skipAnimation: true });
    // Every upload fails: the update's in hook draws it again, and fails.
    live.fake.gl.failUploads = live.fake.gl.OUT_OF_MEMORY;
    const r = await live.graphic.updateAction({
      data: { text: 'B', image: '' },
    });
    expect(code(r)).toBe(200);
    expect(live.graphic.onAir).toBe(true);
    expect(live.graphic.data.text).toBe('B');
    expect(live.shader.failure?.code).toBe('draw');
    expect(live.shader.failure?.message).toContain('OUT_OF_MEMORY');
  });
});

describe('the seek check, with no frame() call (§7)', () => {
  const seekFailure = async (
    m: ReturnType<typeof make>,
    t: number
  ): Promise<{ status?: number; message?: string; cause?: unknown }> => {
    errors.length = 0;
    const r = (await m.graphic.goToTime({ timestamp: t })) as {
      statusCode: number;
      statusMessage?: string;
    };
    const logged = errors.at(-1) as Error | undefined;
    return {
      status: r.statusCode,
      message: r.statusMessage,
      cause: logged?.cause,
    };
  };

  for (const loop of [true, false]) {
    test(`a context lost before a seek answers 500 with the failure's message, and the error logged has shader.failure as cause; at the time last sought too; restored, the next seek answers 200 and builds again (${loop ? 'bound by a loop' : 'no program binds it'})`, async () => {
      const m = make({ loop });
      await m.graphic.load(nonRealTime);
      await m.graphic.setActionsSchedule(
        schedule([0, 'playAction', { skipAnimation: true }])
      );
      expect(code(await m.graphic.goToTime({ timestamp: 300 }))).toBe(200);
      const before = JSON.stringify(m.fake.gl.current);
      m.fake.lose();
      for (const t of [300, 400]) {
        const r = await seekFailure(m, t);
        expect(r.status, `at ${t}`).toBe(500);
        expect(r.message).toContain(m.shader.failure!.message);
        expect(r.cause).toBe(m.shader.failure);
      }
      m.fake.restore();
      expect(code(await m.graphic.goToTime({ timestamp: 300 }))).toBe(200);
      expect(JSON.stringify(m.fake.gl.current)).toBe(before);
    });
  }

  test('a static shader whose set() draw failed fails the seek; off air too; after the failure ends, the seek answers 200', async () => {
    const m = make();
    await m.graphic.load(nonRealTime);
    await m.graphic.setActionsSchedule(schedule());
    expect(code(await m.graphic.goToTime({ timestamp: 100 }))).toBe(200);
    expect(m.graphic.onAir).toBe(false);
    m.fake.gl.failNextUpload = m.fake.gl.OUT_OF_MEMORY;
    m.shader.set({ texName: 'Z' });
    const r = await seekFailure(m, 100);
    expect(r.status).toBe(500);
    expect(r.cause).toBe(m.shader.failure);
    m.shader.set({ texName: 'Z' });
    expect(code(await m.graphic.goToTime({ timestamp: 100 }))).toBe(200);
  });

  test('a graphic that never awaited load() for a source waiting at creation has failure set and fails every seek; once the load() resolves, the next seek answers 200', async () => {
    const m = make({ logoWaiting: true, awaitLoad: false });
    await m.graphic.load(nonRealTime);
    expect(m.shader.failure?.message).toMatch(/logo is not loaded/);
    await m.graphic.setActionsSchedule(schedule()).catch(() => {});
    for (const t of [0, 100]) {
      const r = await seekFailure(m, t);
      expect(r.status).toBe(500);
      expect(r.cause).toBe(m.shader.failure);
    }
    const p = m.shader.load();
    m.logos.finish('logo');
    await p;
    expect(m.shader.failure).toBeUndefined();
    expect(code(await m.graphic.goToTime({ timestamp: 100 }))).toBe(200);
  });

  test("at setActionsSchedule()'s redraw: a context lost and then a new schedule set rejects with shader.failure as cause, the schedule before stays, and once restored a seek shows its frame", async () => {
    const m = make({ loop: true });
    await m.graphic.load(nonRealTime);
    await m.graphic.setActionsSchedule(
      schedule([0, 'playAction', { skipAnimation: true }])
    );
    expect(code(await m.graphic.goToTime({ timestamp: 300 }))).toBe(200);
    const before = JSON.stringify(m.fake.gl.current);
    m.fake.lose();
    const e = await m.graphic.setActionsSchedule(schedule()).then(
      () => null,
      (x: unknown) => x as Error
    );
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).cause).toBe(m.shader.failure);
    m.fake.restore();
    expect(code(await m.graphic.goToTime({ timestamp: 300 }))).toBe(200);
    expect(m.graphic.onAir).toBe(true);
    expect(JSON.stringify(m.fake.gl.current)).toBe(before);
  });

  test("the bound shader's own write throws first, a 'draw' error whose cause is shader.failure", async () => {
    const m = make({ loop: true });
    await m.graphic.load(nonRealTime);
    await m.graphic.setActionsSchedule(
      schedule([0, 'playAction', { skipAnimation: true }])
    );
    await m.graphic.goToTime({ timestamp: 300 });
    m.fake.lose();
    errors.length = 0;
    await m.graphic.goToTime({ timestamp: 350 });
    const logged = errors.at(-1) as TempoError;
    expect(logged).toBeInstanceOf(TempoError);
    expect(logged.code).toBe('draw');
    expect(logged.cause).toBe(m.shader.failure);
  });
});

/** An image prepare that waits for the test to release it. */
const held = () => {
  const waits = new Map<string, () => void>();
  return {
    hold: (source: string) =>
      new Promise<void>((resolve) => waits.set(source, resolve)),
    release(source: string) {
      waits.get(source)?.();
    },
  };
};

describe('a render without its prepare (§7)', () => {
  for (const guard of [true, false]) {
    test(`off air, update B with a play right behind: ${guard ? 'guarded, B on air live and in export' : 'unguarded, live answers 400 and puts A on air'}`, async () => {
      const h = held();
      const live = make({ guard, holdImage: h.hold });
      await live.graphic.load(realtime());
      const b = live.graphic.updateAction({
        data: { text: 'B', image: 'b.png' },
      });
      const play = live.graphic.playAction({ skipAnimation: true });
      await flush();
      h.release('b.png');
      const results = await Promise.all([b, play]);
      await flush();

      const nrt = make({ guard });
      await nrt.graphic.load(nonRealTime);
      await nrt.graphic.setActionsSchedule(
        schedule(
          [0, 'updateAction', { data: { text: 'B', image: 'b.png' } }],
          [10, 'playAction', { skipAnimation: true }]
        )
      );
      expect(code(await nrt.graphic.goToTime({ timestamp: 500 }))).toBe(200);
      expect([nrt.graphic.onAir, nrt.shader.texName]).toEqual([true, 'B']);
      if (guard) {
        expect(results.map(code)).toEqual([200, 200]);
        expect([live.graphic.onAir, live.shader.texName]).toEqual([true, 'B']);
        expect(live.shader.texImage).toBe('b.png');
      } else {
        expect(code(results[0])).toBe(400);
        expect([live.graphic.onAir, live.shader.texName]).toEqual([true, 'A']);
      }
    });

    test(`on air, update B with update C right behind: ${guard ? 'guarded, C on air live and in export' : 'unguarded, live answers 400 and goes off air'}`, async () => {
      const h = held();
      const live = make({ guard, holdImage: h.hold });
      await live.graphic.load(realtime());
      await live.graphic.playAction({ skipAnimation: true });
      const b = live.graphic.updateAction({
        data: { text: 'B', image: 'b.png' },
      });
      const c = live.graphic.updateAction({
        data: { text: 'C', image: 'c.png' },
      });
      await flush();
      h.release('b.png');
      h.release('c.png');
      const results = await Promise.all([b, c]);
      await new Promise((r) => setTimeout(r, 400));

      const nrt = make({ guard });
      await nrt.graphic.load(nonRealTime);
      await nrt.graphic.setActionsSchedule(
        schedule(
          [0, 'playAction', { skipAnimation: true }],
          [1000, 'updateAction', { data: { text: 'B', image: 'b.png' } }],
          [1010, 'updateAction', { data: { text: 'C', image: 'c.png' } }]
        )
      );
      expect(code(await nrt.graphic.goToTime({ timestamp: 2000 }))).toBe(200);
      expect([nrt.graphic.onAir, nrt.shader.texName]).toEqual([true, 'C']);
      if (guard) {
        expect([live.graphic.onAir, live.shader.texName]).toEqual([true, 'C']);
        expect(live.shader.texImage).toBe('c.png');
      } else {
        expect(results.map(code)).toContain(400);
        expect(live.graphic.onAir).toBe(false);
      }
    });
  }

  for (const hookSetsImage of [false, true]) {
    test(`a hook and a source only prepare loads (Sol's case): on air, update B with update C right behind, guarded, ${hookSetsImage ? 'with updateIn setting the image: live answers B 400, C 200, and ends off air' : 'updateIn animating a uniform: C on air live and in export'}`, async () => {
      const h = held();
      const live = make({ guard: true, holdImage: h.hold, hookSetsImage });
      await live.graphic.load(realtime());
      await live.graphic.playAction({ skipAnimation: true });
      const b = live.graphic.updateAction({
        data: { text: 'B', image: 'b.png' },
      });
      const c = live.graphic.updateAction({
        data: { text: 'C', image: 'c.png' },
      });
      await flush();
      h.release('b.png');
      h.release('c.png');
      const results = await Promise.all([b, c]);
      await new Promise((r) => setTimeout(r, 400));

      const nrt = make({ guard: true, hookSetsImage });
      await nrt.graphic.load(nonRealTime);
      await nrt.graphic.setActionsSchedule(
        schedule(
          [0, 'playAction', { skipAnimation: true }],
          [1000, 'updateAction', { data: { text: 'B', image: 'b.png' } }],
          [1010, 'updateAction', { data: { text: 'C', image: 'c.png' } }]
        )
      );
      expect(code(await nrt.graphic.goToTime({ timestamp: 2000 }))).toBe(200);
      expect([nrt.graphic.onAir, nrt.shader.texName]).toEqual([true, 'C']);
      if (!hookSetsImage) {
        expect(results.map(code)).toEqual([200, 200]);
        expect([live.graphic.onAir, live.shader.texName]).toEqual([true, 'C']);
      } else {
        expect(results.map(code)).toEqual([400, 200]);
        expect(live.graphic.onAir).toBe(false);
        expect(live.shader.texName).toBe('C');
      }
    });
  }

  test("a stop behind a superseded update, a known difference (Astra's case): at 1120 live shows '' and export shows B, both on air, and export's seek answers 200", async () => {
    const h = held();
    const clock = manualClock();
    const live = make({ guard: true, holdImage: h.hold });
    await live.graphic.load(realtime(clock.clock));
    await live.graphic.playAction({ skipAnimation: true });
    await clock.advance(1000);
    const b = live.graphic.updateAction({
      data: { text: 'B', image: 'b.png' },
    });
    await clock.advance(1010);
    const stop = live.graphic.stopAction();
    await clock.advance(1120);
    const liveFrame = {
      image: live.shader.texImage,
      onAir: live.graphic.onAir,
      data: live.graphic.data.image,
    };
    h.release('b.png');
    await clock.advance(2100);
    await Promise.all([b, stop]);

    const nrt = make({ guard: true });
    await nrt.graphic.load(nonRealTime);
    await nrt.graphic.setActionsSchedule(
      schedule(
        [0, 'playAction', { skipAnimation: true }],
        [1000, 'updateAction', { data: { text: 'B', image: 'b.png' } }],
        [1010, 'stopAction']
      )
    );
    const seek = await nrt.graphic.goToTime({ timestamp: 1120 });
    expect(code(seek)).toBe(200);
    const exportFrame = {
      image: nrt.shader.texImage,
      onAir: nrt.graphic.onAir,
      data: nrt.graphic.data.image,
    };
    // Pinned: a change to it is seen.
    expect(liveFrame).toEqual({ image: '', onAir: true, data: 'b.png' });
    expect(exportFrame).toEqual({ image: 'b.png', onAir: true, data: 'b.png' });
  });
});

/**
 * A keyed canvas's stand-in (§5.3.1, §7): a canvas with a `drawVerdict`
 * the test resolves and draws it makes, and a `drawFailure` getter. No GPU
 * and no backend: a draw is a new pending verdict, a disposal the one
 * disposed promise, as the WGSL backend gives them.
 */
function keyedCanvas() {
  const canvas = document.createElement('canvas');
  const disposed = Promise.resolve(undefined);
  let verdict: Promise<unknown> = Promise.resolve(undefined);
  const k = {
    canvas,
    /** What the getter gives. */
    failure: undefined as unknown,
    /** Calls of the method. */
    calls: 0,
    /** Runs inside each call, before it answers (a hook that draws). */
    onCall: undefined as (() => void) | undefined,
    /** A draw: a new verdict, pending until settled. */
    draw() {
      let settle!: (f: unknown) => void;
      verdict = new Promise((resolve) => (settle = resolve));
      return settle;
    },
    /** A draw already settled with `f`. */
    drawn(f: unknown = undefined) {
      verdict = Promise.resolve(f);
    },
    dispose() {
      verdict = disposed;
      k.failure = undefined;
    },
  };
  Object.defineProperty(canvas, Symbol.for('tempo.drawVerdict'), {
    value() {
      k.calls++;
      k.onCall?.();
      return verdict;
    },
  });
  Object.defineProperty(canvas, Symbol.for('tempo.drawFailure'), {
    get: () => k.failure,
  });
  return k;
}

/** A canvas without the key (GLSL-like), with a getter the test sets. */
function plainCanvas() {
  const canvas = document.createElement('canvas');
  const p = { canvas, failure: undefined as unknown, reads: 0 };
  Object.defineProperty(canvas, Symbol.for('tempo.drawFailure'), {
    get: () => {
      p.reads++;
      return typeof p.failure === 'function' ? p.failure() : p.failure;
    },
  });
  return p;
}

const failure = (message: string) => new TempoError('draw', message);

describe("the seek check's rule, with keyed canvases (§7)", () => {
  /**
   * A graphic for export whose stage holds the given canvases, and whose
   * render counts its calls; loaded and scheduled.
   */
  const staged = async (...canvases: { canvas: HTMLCanvasElement }[]) => {
    const host = document.createElement('div');
    document.body.append(host);
    let stage!: HTMLElement;
    const m = { renders: 0, stage: undefined as unknown as HTMLElement };
    const graphic = createTempoGraphic(host, descriptor, {
      url: 'https://renderer.example/keyed.mjs',
      setup(g) {
        stage = g.stage;
        for (const c of canvases) stage.append(c.canvas);
        return {
          render() {
            m.renders++;
          },
        } as never;
      },
    });
    graphics.push(graphic as never);
    await graphic.load(nonRealTime);
    await graphic.setActionsSchedule(
      schedule([0, 'playAction', { skipAnimation: true }])
    );
    m.stage = stage;
    return Object.assign(m, { graphic });
  };
  /** A seek, its answer, and the error logged with its cause. */
  const seek = async (
    graphic: { goToTime(p: never): Promise<unknown> },
    t: number
  ) => {
    errors.length = 0;
    const r = (await graphic.goToTime({ timestamp: t } as never)) as {
      statusCode: number;
      statusMessage?: string;
    };
    const logged = errors.at(-1) as Error | undefined;
    return {
      status: r.statusCode,
      message: r.statusMessage,
      cause: logged?.cause,
    };
  };
  /** Runs `act` once the canvas's method has been called `n` times. */
  const atCall = (
    k: ReturnType<typeof keyedCanvas>,
    n: number,
    act: () => void
  ) => {
    const prev = k.onCall;
    k.onCall = () => {
      prev?.();
      if (k.calls === n) queueMicrotask(act);
    };
  };

  test("Opus's case d: an earlier failure that still stands when the seek starts does not fail it when the seek's draw succeeds; the keyed getter is not read in the seek's turn", async () => {
    const a = keyedCanvas();
    const m = await staged(a);
    a.failure = failure('shader: an older draw failed');
    const settle = a.draw();
    atCall(a, 1, () => {
      a.failure = undefined;
      settle(undefined);
    });
    expect((await seek(m.graphic, 100)).status).toBe(200);
  });

  test("Astra's case a: a canvas that loses and restores during the wait, its restore draw failing late after the others settled, fails the seek", async () => {
    const a = keyedCanvas();
    const b = keyedCanvas();
    const m = await staged(a, b);
    const seekA = a.draw();
    const seekB = b.draw();
    const late = failure('shader: the restore draw failed');
    atCall(a, 1, () => {
      // The loss and the restore: a new draw on A, pending.
      const restoreA = a.draw();
      seekA(undefined);
      seekB(undefined);
      atCall(a, 2, () => restoreA(late));
    });
    const r = await seek(m.graphic, 100);
    expect(r.status).toBe(500);
    expect(r.message).toContain('shader: the restore draw failed');
    expect(r.cause).toBe(late);
  });

  for (const outcome of ['fails', 'succeeds'] as const) {
    test(`Sol's case b: a draw an onError makes during the wait, after the seek's own draw succeeded, ${outcome === 'fails' ? 'failing late fails the seek' : 'succeeding passes after a second wait'}`, async () => {
      const a = keyedCanvas();
      const m = await staged(a);
      const seekDraw = a.draw();
      const late = failure('shader: the redraw failed');
      atCall(a, 1, () => {
        const redraw = a.draw();
        seekDraw(undefined);
        atCall(a, 2, () => redraw(outcome === 'fails' ? late : undefined));
      });
      const r = await seek(m.graphic, 100);
      if (outcome === 'fails') {
        expect(r.status).toBe(500);
        expect(r.cause).toBe(late);
      } else {
        expect(r.status).toBe(200);
        // Step 1, then after each of two waits, then once after the sweep.
        expect(a.calls).toBe(4);
      }
    });
  }

  test("Sol's case c: a GLSL-like canvas that fails in the seek's turn fails it at once, with that read as cause, also when a keyed canvas waits and a callback then redraws the first well", async () => {
    const p = plainCanvas();
    const a = keyedCanvas();
    const m = await staged(a, p);
    const f = failure('shader: INVALID_OPERATION after the draw');
    p.failure = f;
    a.draw(); // pending for good
    setTimeout(() => (p.failure = undefined), 0);
    const r = await seek(m.graphic, 100);
    expect(r.status).toBe(500);
    expect(r.cause).toBe(f);
    expect(p.reads).toBe(1);
  });

  test('a seek with only canvases without the key reads each getter once, and a getter read once is the cause', async () => {
    const p = plainCanvas();
    const q = plainCanvas();
    const m = await staged(p, q);
    expect((await seek(m.graphic, 100)).status).toBe(200);
    expect([p.reads, q.reads]).toEqual([1, 1]);
    let made = 0;
    q.failure = () => failure(`shader: read ${++made}`);
    const r = await seek(m.graphic, 200);
    expect(r.status).toBe(500);
    expect(r.message).toContain('shader: read 1');
    expect((r.cause as Error).message).toBe('shader: read 1');
    expect(made).toBe(1);
  });

  test('the bound: a canvas that draws again at every wait fails the seek after the third, as kept drawing; three waits are enough for the rare chain', async () => {
    const a = keyedCanvas();
    const m = await staged(a);
    a.onCall = () => a.drawn(); // a new settled draw at every call
    a.calls = 0;
    const r = await seek(m.graphic, 100);
    expect(r.status).toBe(500);
    expect(r.message).toContain(
      `tempo: a canvas of "shader-test" kept drawing during the seek check`
    );
    // Step 1, then one capture after each of the three waits.
    expect(a.calls).toBe(4);

    // The seek's draw, a restore's during the first wait, an onError
    // redraw during the second: three waits, and a pass.
    const b = keyedCanvas();
    const n = await staged(b);
    const seekDraw = b.draw();
    b.calls = 0;
    atCall(b, 1, () => {
      const restore = b.draw();
      seekDraw(undefined);
      atCall(b, 2, () => {
        const redraw = b.draw();
        restore(undefined);
        atCall(b, 3, () => redraw(undefined));
      });
    });
    expect((await seek(n.graphic, 100)).status).toBe(200);
  });

  test('a failure in step 3 resets the cursor: the next seek builds again', async () => {
    const a = keyedCanvas();
    const m = await staged(a);
    expect((await seek(m.graphic, 100)).status).toBe(200);
    const renders = m.renders;
    a.drawn(failure('shader: late'));
    expect((await seek(m.graphic, 100)).status).toBe(500);
    a.drawn();
    expect((await seek(m.graphic, 100)).status).toBe(200);
    expect(m.renders).toBeGreaterThan(renders);
  });

  describe('membership and disposal', () => {
    test("a disposed shader's canvas left in the stage passes every seek", async () => {
      const a = keyedCanvas();
      const m = await staged(a);
      a.dispose();
      a.calls = 0;
      for (const t of [100, 200, 100]) {
        expect((await seek(m.graphic, t)).status).toBe(200);
      }
      // One call in the seek's turn, one after its wait, one after the sweep.
      expect(a.calls).toBe(9);
    });

    for (const outcome of ['fails', 'succeeds'] as const) {
      test(`a keyed canvas swapped into the stage during the wait (by an onError) whose pending verdict ${outcome} ${outcome === 'fails' ? 'fails the seek' : 'passes'}`, async () => {
        const a = keyedCanvas();
        const b = keyedCanvas();
        const m = await staged(a);
        const seekDraw = a.draw();
        const bDraw = b.draw();
        const late = failure("shader: B's draw failed");
        atCall(a, 1, () => {
          a.canvas.replaceWith(b.canvas);
          seekDraw(undefined);
          atCall(b, 1, () => bDraw(outcome === 'fails' ? late : undefined));
        });
        const r = await seek(m.graphic, 100);
        if (outcome === 'fails') {
          expect(r.status).toBe(500);
          expect(r.cause).toBe(late);
        } else {
          expect(r.status).toBe(200);
        }
      });
    }

    test('a canvas without the key swapped in with a failure during the wait fails the seek', async () => {
      const a = keyedCanvas();
      const p = plainCanvas();
      const f = failure('shader: the swapped canvas failed');
      p.failure = f;
      const m = await staged(a);
      const seekDraw = a.draw();
      atCall(a, 1, () => {
        a.canvas.after(p.canvas);
        seekDraw(undefined);
      });
      const r = await seek(m.graphic, 100);
      expect(r.status).toBe(500);
      expect(r.cause).toBe(f);
    });

    test('a canvas without the key swapped in for the last keyed canvas during the wait, with a failure, fails the seek', async () => {
      const a = keyedCanvas();
      const p = plainCanvas();
      const f = failure('shader: the swapped canvas failed');
      p.failure = f;
      const m = await staged(a);
      const seekDraw = a.draw();
      atCall(a, 1, () => {
        a.canvas.replaceWith(p.canvas);
        seekDraw(undefined);
      });
      const r = await seek(m.graphic, 100);
      expect(r.status).toBe(500);
      expect(r.cause).toBe(f);
    });

    test('a canvas removed during the wait whose captured verdict failed still fails the seek', async () => {
      const a = keyedCanvas();
      const b = keyedCanvas();
      const m = await staged(a, b);
      const seekA = a.draw();
      const late = failure('shader: A failed late');
      atCall(a, 1, () => {
        a.canvas.remove();
        seekA(late);
      });
      const r = await seek(m.graphic, 100);
      expect(r.status).toBe(500);
      expect(r.cause).toBe(late);
    });

    test("a keyed canvas disposed during the wait passes; one whose dispose() cut a captured draw short fails, with the verdict's failure", async () => {
      const a = keyedCanvas();
      const b = keyedCanvas();
      const m = await staged(a, b);
      // A shows a settled frame; the check waits on B; A is disposed.
      const seekB = b.draw();
      atCall(b, 1, () => {
        a.dispose();
        seekB(undefined);
      });
      expect((await seek(m.graphic, 100)).status).toBe(200);

      const c = keyedCanvas();
      const n = await staged(c);
      const seekC = c.draw();
      const cut = new TempoError(
        'state',
        'shader: disposed before the draw settled'
      );
      atCall(c, 1, () => {
        c.dispose();
        seekC(cut);
      });
      const r = await seek(n.graphic, 100);
      expect(r.status).toBe(500);
      expect(r.cause).toBe(cut);
    });

    test('a disposal first seen after the third wait fails the seek as kept drawing; the next seek passes', async () => {
      const a = keyedCanvas();
      const m = await staged(a);
      const seekDraw = a.draw();
      a.calls = 0;
      atCall(a, 1, () => {
        const restore = a.draw();
        seekDraw(undefined);
        atCall(a, 2, () => {
          const redraw = a.draw();
          restore(undefined);
          atCall(a, 3, () => {
            a.dispose();
            redraw(undefined);
          });
        });
      });
      const r = await seek(m.graphic, 100);
      expect(r.status).toBe(500);
      expect(r.message).toContain('kept drawing during the seek check');
      expect((await seek(m.graphic, 100)).status).toBe(200);
    });
  });

  test('the verdicts are taken again after the final sweep: a getter that starts a draw on a keyed canvas that passed is waited on, and its failing verdict fails the seek', async () => {
    const a = keyedCanvas();
    const p = plainCanvas();
    const m = await staged(a, p);
    const late = failure('shader: the getter started a draw');
    let started = false;
    // The sweep is the second read of the getter in this seek.
    const reads = p.reads;
    p.failure = () => {
      if (p.reads === reads + 2 && !started) {
        started = true;
        const settle = a.draw();
        setTimeout(() => settle(late), 0);
      }
      return undefined;
    };
    const r = await seek(m.graphic, 100);
    expect(started).toBe(true);
    expect(r.status).toBe(500);
    expect(r.cause).toBe(late);
  });

  test('a getter that draws on a keyed canvas at every read fails the seek as kept drawing', async () => {
    const a = keyedCanvas();
    const p = plainCanvas();
    const m = await staged(a, p);
    p.failure = () => {
      a.drawn();
      return undefined;
    };
    const r = await seek(m.graphic, 100);
    expect(r.status).toBe(500);
    expect(r.message).toContain(
      'tempo: a canvas of "shader-test" kept drawing during the seek check'
    );
  });

  describe('a failure whose message cannot be read still fails the seek, with the failure as cause', () => {
    const unreadable = (): [string, unknown][] => {
      const getter = new Error('x');
      Object.defineProperty(getter, 'message', {
        get() {
          throw new Error('no message');
        },
      });
      return [
        ['no string form', Object.create(null)],
        ['a message getter that throws', getter],
      ];
    };
    for (const keyed of [false, true]) {
      for (const [what, f] of unreadable()) {
        test(`${what}, ${keyed ? 'from a verdict' : 'from a getter in the seek’s turn'}`, async () => {
          const k = keyedCanvas();
          const p = plainCanvas();
          const m = await staged(keyed ? k : p);
          if (keyed) k.drawn(f);
          else p.failure = f;
          const r = await seek(m.graphic, 100);
          expect(r.status).toBe(500);
          expect(r.message).toContain(
            'a thrown object whose message cannot be read'
          );
          expect(r.cause).toBe(f);
        });
      }
    }
  });
});
