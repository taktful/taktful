import { defineGraphic, gdd } from '@taktful/schema';
import { fromTo, to } from '@taktful/tempo';
import { createWgslShader, type Shader } from '@taktful/tempo/shader';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  GPUValidationError,
  taggedCanvas,
} from '../../tempo/test/support/fake-gpu.ts';
import {
  flush,
  gpuTexture,
  setUp,
  tearDown,
  type Env,
  type GpuTexture,
} from '../../tempo/test/support/wgsl-harness.ts';
import type { GraphicController } from '@taktful/core';
import { createTempoGraphic } from '../src/tempo.ts';

// §6.21, taktful's seek check with a WGSL shader on the fake WebGPU
// (§7, The seek check): a GPU error the fake's scope gives after a seek's
// draw fails the seek though the write threw nothing, for a shader a
// program binds and for a static one, and at setActionsSchedule()'s
// redraw; a seek whose final draw failed late fails although onError drew
// good values before the wait ended; a loss learned of during the wait
// fails the seek; a timer that writes the stage during the wait is
// reported by the next seek's check, and a graphic.planned() read during
// it is outside the seek.

const descriptor = defineGraphic({
  id: 'wgsl-test',
  name: 'WGSL test',
  schema: gdd.object({ glow: gdd.number({ default: 0.5 }) }),
  supportsNonRealTime: true,
});

const code = (r: unknown) =>
  (r as { statusCode?: number } | undefined)?.statusCode;

const graphics: GraphicController<typeof descriptor, unknown>[] = [];
let env: Env;
let errors: unknown[];
beforeEach(() => {
  errors = [];
  env = setUp({ timers: false });
  vi.spyOn(console, 'error').mockImplementation((e: unknown) => {
    errors.push(e);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  for (const g of graphics.splice(0)) await g.dispose().catch(() => {});
  document.body.replaceChildren();
  tearDown();
});

const schedule = (...actions: [number, string, object?][]) =>
  ({
    schedule: actions.map(([timestamp, type, params]) => ({
      timestamp,
      action: { type, params: params ?? {} },
    })),
  }) as never;

/**
 * A graphic whose stage holds a WGSL shader: the render sets its glow from
 * the data (a static shader), and with `loop` a time loop binds it on air.
 */
async function make(
  opts: {
    loop?: boolean;
    watch?: boolean;
    onError?: (shader: Shader<{ glow: number; time: number }, never>) => void;
    /** A texture `tex`, sampled by the fragment. */
    tex?: GpuTexture;
  } = {}
) {
  const host = document.createElement('div');
  document.body.append(host);
  let shader!: Shader<{ glow: number; time: number }, never>;
  let stage!: HTMLElement;
  const graphic = createTempoGraphic(host, descriptor, {
    url: 'https://renderer.example/wgsl-test.mjs',
    setup(g) {
      stage = g.stage;
      shader = createWgslShader({
        width: 16,
        height: 8,
        fragment:
          'struct Uniforms { glow: f32, time: f32 }\n@fragment fn f() -> @location(0) vec4f { return vec4f(u.glow + u.time * 0.0); }',
        uniforms: { glow: 0, time: 0 },
        ...(opts.tex && {
          textures: { tex: { texture: opts.tex, source: 'A' } },
        }),
        onError: () => opts.onError?.(shader),
      });
      g.stage.append(shader.canvas);
      return {
        async build() {
          await shader.load();
        },
        render(data: { glow: number }) {
          shader.set({ glow: data.glow });
        },
        take: () => fromTo(shader, { time: 0 }, { time: 1, duration: 200 }),
        whileOnAir: opts.loop
          ? () => to(shader, { time: 9, duration: 500, iterations: Infinity })
          : undefined,
        teardown: () => shader.dispose(),
      } as never;
    },
  });
  graphics.push(graphic as never);
  const p = graphic.load({
    renderType: 'non-realtime',
    renderCharacteristics: opts.watch ? { v_tempoCheckpoints: 'watch' } : {},
  } as never);
  await flush();
  await p;
  await graphic.setActionsSchedule(
    schedule(
      [0, 'playAction', { skipAnimation: true }],
      [400, 'updateAction', { data: { glow: 0.8 } }]
    )
  );
  return {
    graphic,
    get shader() {
      return shader;
    },
    get stage() {
      return stage;
    },
  };
}

/** A seek, settled through the microtasks of the fake's pops. */
async function seek(
  graphic: { goToTime(p: never): Promise<unknown> },
  t: number
) {
  errors.length = 0;
  const p = graphic.goToTime({ timestamp: t } as never);
  await flush();
  const r = (await p) as { statusCode: number; statusMessage?: string };
  const logged = errors.at(-1) as Error | undefined;
  return {
    status: r.statusCode,
    message: r.statusMessage,
    cause: logged?.cause,
  };
}

const fail = (message: string) => ({ kind: 'validation' as const, message });

describe('the seek check with a WGSL shader, on the fake WebGPU (§7)', () => {
  for (const loop of [true, false]) {
    test(`a GPU error the fake's scope gives after the draw of a seek fails the seek, with the failure as its cause, though the seek's write threw nothing (${loop ? 'a shader a program binds' : 'a static shader'})`, async () => {
      const m = await make({ loop });
      expect((await seek(m.graphic, 300)).status).toBe(200);
      env.fake.failing.set('writeBuffer', fail('late'));
      // Bound: the loop's write draws. Static: the update's render at 400
      // draws it, through set().
      const r = await seek(m.graphic, loop ? 350 : 500);
      expect(r.status).toBe(500);
      expect(r.message).toContain('shader: GPU validation error: late');
      expect(r.cause).toBe(m.shader.failure);
      env.fake.failing.delete('writeBuffer');
      // A static shader is drawn again by the next set(): the load's render,
      // in a build that starts over.
      expect((await seek(m.graphic, loop ? 360 : 0)).status).toBe(200);
      expect(m.shader.failure).toBeUndefined();
    });
  }

  test("the same at setActionsSchedule()'s redraw: the call rejects with the failure as cause, and the schedule before stays", async () => {
    const m = await make({ loop: true });
    expect((await seek(m.graphic, 300)).status).toBe(200);
    env.fake.failing.set('writeBuffer', fail('late'));
    const p = m.graphic.setActionsSchedule(schedule());
    await flush();
    const e = await p.then(
      () => null,
      (x: unknown) => x as Error
    );
    expect(e).toBeInstanceOf(Error);
    expect(e!.cause).toBe(m.shader.failure);
    env.fake.failing.delete('writeBuffer');
    expect((await seek(m.graphic, 300)).status).toBe(200);
    expect(m.graphic.onAir).toBe(true);
  });

  test('a seek whose final draw failed late fails, although onError drew good values before the wait ended', async () => {
    let redraws = 0;
    const m = await make({
      loop: true,
      onError: (shader) => {
        env.fake.failing.delete('writeBuffer');
        redraws++;
        shader.set({ glow: 0.3 });
      },
    });
    expect((await seek(m.graphic, 300)).status).toBe(200);
    env.fake.failing.set('writeBuffer', fail('late'));
    const r = await seek(m.graphic, 350);
    expect(redraws).toBe(1);
    expect(r.status).toBe(500);
    expect(r.message).toContain('shader: GPU validation error: late');
  });

  test('a loss learned of during the wait fails the seek', async () => {
    const m = await make({ loop: true });
    expect((await seek(m.graphic, 300)).status).toBe(200);
    env.fake.hold = (p) => p.label === 'draw';
    env.fake.holdDevice = true;
    errors.length = 0;
    const p = m.graphic.goToTime({ timestamp: 350 } as never);
    await flush();
    env.fake.device.lose();
    await flush();
    const r = (await p) as { statusCode: number; statusMessage?: string };
    expect(r.statusCode).toBe(500);
    expect(r.statusMessage).toContain('the WebGPU device is lost');
  });

  test("a timer that writes the stage during the wait is reported by the next seek's check, and a graphic.planned() read during it is outside the seek", async () => {
    const m = await make({ loop: true, watch: true });
    expect((await seek(m.graphic, 300)).status).toBe(200);
    env.fake.hold = (p) => p.label === 'draw';
    const p = m.graphic.goToTime({ timestamp: 350 } as never);
    await flush();
    // The seek has ended, and waits on the draw's verdict.
    const planned = (
      m.graphic as unknown as { planned(lengths: object): unknown }
    ).planned({});
    expect(planned).toBeDefined();
    m.stage.append(document.createElement('span'));
    env.fake.hold = () => false;
    env.fake.releaseAll();
    await flush();
    expect(code(await p)).toBe(200);
    const next = await seek(m.graphic, 360);
    expect(next.status).toBe(500);
    expect(next.message).toContain('changed between calls into the graphic');
  });

  test('a canvas without the key (GLSL) is checked synchronously, as before', async () => {
    // tempo-shader.test.ts covers GLSL canvases; here a WGSL canvas has the
    // key and a plain canvas beside it none.
    const m = await make({ loop: true });
    const plain = document.createElement('canvas');
    m.stage.append(plain);
    expect(Symbol.for('tempo.drawVerdict') in m.shader.canvas).toBe(true);
    expect(Symbol.for('tempo.drawVerdict') in plain).toBe(false);
    expect((await seek(m.graphic, 300)).status).toBe(200);
  });

  test('a canvas whose verdict method is under a counting getter: one read per capture, in the seek check (a stand-in canvas, no GPU)', async () => {
    const m = await make({ loop: true });
    const canvas = document.createElement('canvas');
    let lookups = 0;
    let calls = 0;
    const verdict = Promise.resolve(undefined);
    Object.defineProperty(canvas, Symbol.for('tempo.drawVerdict'), {
      get() {
        lookups++;
        return function (this: unknown) {
          calls++;
          return verdict;
        };
      },
    });
    m.stage.append(canvas);
    expect((await seek(m.graphic, 300)).status).toBe(200);
    expect(calls).toBeGreaterThan(1);
    expect(lookups).toBe(calls);
  });

  test('a verdict promise given an own then by a test is refused (frozen), and the seek check sees the failure', async () => {
    const m = await make({ loop: true });
    expect((await seek(m.graphic, 300)).status).toBe(200);
    env.fake.hold = (p) => p.label === 'draw';
    errors.length = 0;
    const p = m.graphic.goToTime({ timestamp: 350 } as never);
    await flush();
    const verdict = (
      m.shader.canvas as unknown as Record<symbol, () => Promise<unknown>>
    )[Symbol.for('tempo.drawVerdict')]!();
    const then = (resolve: (v: unknown) => void) => resolve(undefined);
    expect(() =>
      Object.defineProperty(verdict, 'then', { value: then })
    ).toThrow(TypeError);
    expect(() => {
      (verdict as unknown as { then: unknown }).then = then;
    }).toThrow(TypeError);
    env.fake.hold = () => false;
    for (const set of env.fake.pending('draw')) {
      set.resolve(new GPUValidationError('late'));
    }
    await flush();
    const r = (await p) as { statusCode: number; statusMessage?: string };
    expect(r.statusCode).toBe(500);
    expect(r.statusMessage).toContain('shader: GPU validation error: late');
  });

  test("a texture's refused canvas (webgl2) at a seek's draw, and an upload that fails late for two draws of the seek, each fail the seek with the failure", async () => {
    const tex = gpuTexture();
    const m = await make({ loop: true, tex });
    expect((await seek(m.graphic, 300)).status).toBe(200);
    // The refusal: the draw fails at once.
    tex.hook = (s) => (s === 'gl' ? taggedCanvas('gl', 'webgl2') : undefined);
    m.shader.set({ tex: 'gl' } as never);
    const refused = await seek(m.graphic, 320);
    expect(refused.status).toBe(500);
    expect(refused.message).toContain('whose context is not 2D');
    // The overlapping upload: the seek's draws reuse B's pending upload,
    // which fails.
    tex.hook = undefined;
    env.fake.hold = (pop) => pop.label === 'upload';
    m.shader.set({ tex: 'B' } as never);
    errors.length = 0;
    const p = m.graphic.goToTime({ timestamp: 340 } as never);
    await flush();
    env.fake.hold = () => false;
    for (const set of env.fake.pending('upload')) {
      set.resolve(new GPUValidationError('upload failed'));
    }
    await flush();
    const r = (await p) as { statusCode: number; statusMessage?: string };
    expect(r.statusCode).toBe(500);
    expect(r.statusMessage).toContain('GPU validation error: upload failed');
  });
});
