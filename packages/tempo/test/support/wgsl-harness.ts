import { vi } from 'vitest';
import type { TempoError } from '../../src/errors.ts';
import {
  createWgslShader,
  type Shader,
  type ShaderTexture,
} from '../../src/shader.ts';
import { WgslBackend } from '../../src/shader-wgsl.ts';
import {
  installFakeGpu,
  taggedCanvas,
  taggedImage,
  uninstallFakeGpu,
  type FakeGpu,
  type FakeTimers,
} from './fake-gpu.ts';

/**
 * The WGSL backend's test harness: the fake GPU installed before each
 * factory, a fragment with every taken type and a texture, and a texture
 * whose rasteriser returns a tagged 2D canvas (or an ImageData), counting
 * its calls.
 */

export const FRAGMENT = `struct Uniforms {
  glow: f32, // @control 0..1 =0.6 Glow
  time: f32,
  tint: vec4f,
  k: i32,
}

@fragment
fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return textureSampleLevel(tex, smp, uv, 0.0) * u.tint * u.glow;
}`;

/** The layout of FRAGMENT's struct: glow 0, time 4, tint 16, k 32; 48 bytes. */
export const OFFSETS = { glow: 0, time: 4, tint: 16, k: 32 } as const;

export interface Env {
  fake: FakeGpu;
  timers: FakeTimers;
  reported: unknown[];
}

/** Installs the fake GPU and the stubs a test needs; returns the records. */
export function setUp(
  opts: { secure?: boolean; gpu?: boolean; timers?: boolean } = {}
): Env {
  const reported: unknown[] = [];
  // A window function refuses another receiver (Illegal invocation).
  vi.stubGlobal('reportError', function (this: unknown, e: unknown) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Illegal invocation');
    }
    reported.push(e);
  });
  vi.stubGlobal('Path2D', class {});
  const { fake, timers } = installFakeGpu(opts);
  return { fake, timers, reported };
}

export function tearDown(): void {
  uninstallFakeGpu();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

/** Runs the microtasks queued, many hops deep. */
export async function flush(n = 200): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

export function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
}

export type GpuTexture = ShaderTexture & {
  calls: string[];
  loaded: Set<string>;
  waiting: Set<string>;
  finish(source: string): void;
  /** The rasteriser's own code, run before it returns; a throw is its throw. */
  hook?: (source: string) => unknown;
};

/**
 * A custom texture whose rasteriser returns a 2D canvas tagged with the
 * source (or an ImageData with `image`). Sources in `waiting` load only
 * when `finish(source)` is called.
 */
export function gpuTexture(
  opts: {
    waiting?: Iterable<string>;
    image?: boolean;
    size?: [number, number] | ((source: string) => [number, number]);
  } = {}
): GpuTexture {
  const calls: string[] = [];
  const waiting = new Set(opts.waiting ?? []);
  const loaded = new Set<string>();
  const pending = new Map<string, () => void>();
  const size = (s: string) =>
    typeof opts.size === 'function' ? opts.size(s) : (opts.size ?? [4, 4]);
  const t: GpuTexture = {
    calls,
    loaded,
    waiting,
    finish(source) {
      loaded.add(source);
      pending.get(source)?.();
      pending.delete(source);
    },
    load(source) {
      if (!waiting.has(source) || loaded.has(source)) return Promise.resolve();
      return new Promise<void>((resolve) => pending.set(source, resolve));
    },
    check(source) {
      if (waiting.has(source) && !loaded.has(source)) {
        throw new Error(`${source} is not loaded`);
      }
    },
    rasterize(source) {
      if (waiting.has(source) && !loaded.has(source)) {
        throw new Error(`${source} is not loaded`);
      }
      calls.push(source);
      const r = t.hook?.(source);
      if (r !== undefined) return r as HTMLCanvasElement;
      const [w, h] = size(source);
      return opts.image
        ? (taggedImage(source, w, h) as unknown as ImageData)
        : taggedCanvas(source, '2d', w, h);
    },
  };
  return t;
}

export interface Made {
  shader: Shader<
    { glow: number; time: number; tint: string; k: number },
    'tex'
  >;
  canvas: HTMLCanvasElement;
  tex: GpuTexture;
  errors: TempoError[];
}

/** A shader of FRAGMENT with one texture, `tex`, on a fresh canvas. */
export function make(
  opts: {
    tex?: GpuTexture;
    source?: string;
    canvas?: HTMLCanvasElement;
    onError?: (e: TempoError) => void;
    onLost?: () => void;
    onRestored?: () => void;
  } = {}
): Made {
  const canvas = opts.canvas ?? document.createElement('canvas');
  const tex = opts.tex ?? gpuTexture();
  const errors: TempoError[] = [];
  const shader = createWgslShader({
    canvas,
    width: 64,
    height: 32,
    fragment: FRAGMENT,
    uniforms: { glow: 0.5, time: 0, tint: '#ffffff', k: 1 },
    textures: { tex: { texture: tex, source: opts.source ?? 'A' } },
    onError: opts.onError ?? ((e) => void errors.push(e)),
    ...(opts.onLost && { onLost: opts.onLost }),
    ...(opts.onRestored && { onRestored: opts.onRestored }),
  });
  return { shader, canvas, tex, errors };
}

const VERDICT = Symbol.for('tempo.drawVerdict');

/** The verdict of a shader's last draw (§5.3.1). */
export function verdictOf(target: object): Promise<TempoError | undefined> {
  return (target as Record<symbol, () => Promise<TempoError | undefined>>)[
    VERDICT
  ]!();
}

/** Makes the shader ready: load() and the microtasks, resolved. */
export async function ready(shader: { load(): Promise<void> }): Promise<void> {
  const p = shader.load();
  await flush();
  await p;
}

/** A spy on the backend's run(), whose contexts are the backends made. */
export function backends(): () => WgslBackend {
  const spy = vi.spyOn(WgslBackend.prototype, 'run');
  return () => spy.mock.contexts.at(-1) as WgslBackend;
}
