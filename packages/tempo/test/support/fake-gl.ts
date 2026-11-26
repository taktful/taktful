import type { ShaderTexture } from '../../src/shader.ts';

/** One `drawArrays`: every uniform and texture as they were bound then. */
export interface FakeFrame {
  uniforms: Record<string, number | number[]>;
  textures: Record<string, string>;
}

interface FakeProgram {
  source: string;
  uniforms: Map<string, number | number[]>;
}

interface FakeTexture {
  source?: string;
}

const TYPES: Record<string, number> = {
  float: 0x1406,
  int: 0x1404,
  bool: 0x8b56,
  vec2: 0x8b50,
  vec3: 0x8b51,
  vec4: 0x8b52,
  sampler2D: 0x8b5e,
};

/**
 * A WebGL2 context that keeps what is set and records each draw, enough
 * for the shader target (happy-dom has no WebGL). Tests can lose it, make
 * an upload or a draw set a GL error without throwing, mark a uniform
 * inactive, and see whether the canvas was cleared after its last frame.
 */
export class FakeGl {
  readonly frames: FakeFrame[] = [];
  readonly uploads: string[] = [];
  /** The frame the canvas shows: the last drawn, or null once cleared. */
  current: FakeFrame | null = null;
  lost = false;
  /** Errors getError() gives, in order. */
  readonly errors: number[] = [];
  /** Sets this GL error at the next texImage2D, once. */
  failNextUpload = 0;
  /** Sets this GL error at every texImage2D while set. */
  failUploads = 0;
  /** Sets this GL error at the next drawArrays, once. */
  failNextDraw = 0;
  /** Uniforms the "compiler" drops: not reported active. */
  readonly inactive = new Set<string>();
  /** A link error to report, while set. */
  linkError = '';
  /** Every pixelStorei call, for the unpack state. */
  readonly unpack: [number, unknown][] = [];
  readonly disabled = new Set<number>();
  attributes: Record<string, unknown> = {};
  maxTexture = 4096;
  onLoseContext: (() => void) | null = null;
  #program: FakeProgram | null = null;
  #units = new Map<number, FakeTexture | null>();
  #active = 0;

  readonly NO_ERROR = 0;
  readonly INVALID_VALUE = 0x0501;
  readonly OUT_OF_MEMORY = 0x0505;
  readonly VERTEX_SHADER = 0x8b31;
  readonly FRAGMENT_SHADER = 0x8b30;
  readonly COMPILE_STATUS = 0x8b81;
  readonly LINK_STATUS = 0x8b82;
  readonly ACTIVE_UNIFORMS = 0x8b86;
  readonly TEXTURE_2D = 0x0de1;
  readonly TEXTURE_MIN_FILTER = 0x2801;
  readonly TEXTURE_MAG_FILTER = 0x2800;
  readonly TEXTURE_WRAP_S = 0x2802;
  readonly TEXTURE_WRAP_T = 0x2803;
  readonly LINEAR = 0x2601;
  readonly CLAMP_TO_EDGE = 0x812f;
  readonly TEXTURE0 = 0x84c0;
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL = 0x9241;
  readonly UNPACK_FLIP_Y_WEBGL = 0x9240;
  readonly UNPACK_COLORSPACE_CONVERSION_WEBGL = 0x9243;
  readonly NONE = 0;
  readonly RGBA = 0x1908;
  readonly RGBA8 = 0x8058;
  readonly UNSIGNED_BYTE = 0x1401;
  readonly COLOR_BUFFER_BIT = 0x4000;
  readonly TRIANGLES = 0x0004;
  readonly FRAMEBUFFER = 0x8d40;
  readonly BLEND = 0x0be2;
  readonly DEPTH_TEST = 0x0b71;
  readonly STENCIL_TEST = 0x0b90;
  readonly SCISSOR_TEST = 0x0c11;
  readonly MAX_VIEWPORT_DIMS = 0x0d3a;
  readonly MAX_RENDERBUFFER_SIZE = 0x84e8;
  readonly MAX_TEXTURE_SIZE = 0x0d33;
  readonly FLOAT = TYPES.float!;
  readonly INT = TYPES.int!;
  readonly BOOL = TYPES.bool!;
  readonly FLOAT_VEC2 = TYPES.vec2!;
  readonly FLOAT_VEC3 = TYPES.vec3!;
  readonly FLOAT_VEC4 = TYPES.vec4!;
  readonly SAMPLER_2D = TYPES.sampler2D!;

  isContextLost(): boolean {
    return this.lost;
  }
  getContextAttributes(): Record<string, unknown> {
    return { ...this.attributes };
  }
  getParameter(p: number): unknown {
    if (p === this.MAX_VIEWPORT_DIMS) return new Int32Array([8192, 8192]);
    if (p === this.MAX_RENDERBUFFER_SIZE) return 8192;
    if (p === this.MAX_TEXTURE_SIZE) return this.maxTexture;
    return null;
  }
  getError(): number {
    if (this.lost) return this.NO_ERROR;
    return this.errors.shift() ?? this.NO_ERROR;
  }
  getExtension(name: string): object | null {
    if (name !== 'WEBGL_lose_context') return null;
    return {
      loseContext: () => {
        this.lost = true;
        this.onLoseContext?.();
      },
    };
  }
  createShader(): { source: string } {
    return { source: '' };
  }
  shaderSource(s: { source: string }, source: string): void {
    s.source = source;
  }
  compileShader(): void {}
  getShaderParameter(): boolean {
    return true;
  }
  getShaderInfoLog(): string {
    return '';
  }
  deleteShader(): void {}
  createProgram(): FakeProgram {
    return { source: '', uniforms: new Map() };
  }
  attachShader(p: FakeProgram, s: { source: string }): void {
    p.source += s.source;
  }
  linkProgram(): void {}
  getProgramParameter(p: FakeProgram, what: number): unknown {
    if (what === this.LINK_STATUS) return !this.linkError;
    if (what === this.ACTIVE_UNIFORMS) return this.#active_(p).length;
    return null;
  }
  getProgramInfoLog(): string {
    return this.linkError;
  }
  /** The uniforms the program uses: every declared one but the inactive. */
  #active_(p: FakeProgram): { name: string; type: number }[] {
    const out: { name: string; type: number }[] = [];
    const re = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([\w\s,]+);/g;
    const text = p.source
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/.*$/gm, '');
    for (const m of text.matchAll(re)) {
      for (const name of m[2]!.split(',').map((x) => x.trim())) {
        if (this.inactive.has(name)) continue;
        if (out.some((u) => u.name === name)) continue;
        out.push({ name, type: TYPES[m[1]!] ?? 0 });
      }
    }
    return out;
  }
  getActiveUniform(
    p: FakeProgram,
    i: number
  ): { name: string; type: number; size: number } | null {
    const u = this.#active_(p)[i];
    return u ? { ...u, size: 1 } : null;
  }
  deleteProgram(): void {}
  getUniformLocation(p: FakeProgram, name: string): { name: string } | null {
    return this.#active_(p).some((u) => u.name === name) ? { name } : null;
  }
  createTexture(): FakeTexture {
    return {};
  }
  deleteTexture(): void {}
  bindTexture(_target: number, t: FakeTexture | null): void {
    this.#units.set(this.#active, t);
  }
  activeTexture(unit: number): void {
    this.#active = unit - this.TEXTURE0;
  }
  texParameteri(): void {}
  pixelStorei(p: number, v: unknown): void {
    this.unpack.push([p, v]);
  }
  enable(cap: number): void {
    this.disabled.delete(cap);
  }
  disable(cap: number): void {
    this.disabled.add(cap);
  }
  bindFramebuffer(): void {}
  texImage2D(...args: unknown[]): void {
    if (this.lost) return;
    const pixels = args[5] as { source?: string };
    const err = this.failNextUpload || this.failUploads;
    this.failNextUpload = 0;
    if (err) {
      this.errors.push(err);
      return;
    }
    const t = this.#units.get(this.#active);
    if (t) t.source = pixels.source;
    this.uploads.push(pixels.source ?? '?');
  }
  viewport(): void {}
  useProgram(p: FakeProgram | null): void {
    this.#program = p;
  }
  #set(loc: { name: string } | null, v: number | number[]): void {
    if (loc) this.#program!.uniforms.set(loc.name, v);
  }
  uniform1f(loc: { name: string }, v: number): void {
    this.#set(loc, v);
  }
  uniform1i(loc: { name: string }, v: number): void {
    this.#set(loc, v);
  }
  uniform2f(loc: { name: string }, x: number, y: number): void {
    this.#set(loc, [x, y]);
  }
  uniform2fv(loc: { name: string }, v: number[]): void {
    this.#set(loc, [...v]);
  }
  uniform3fv(loc: { name: string }, v: number[]): void {
    this.#set(loc, [...v]);
  }
  uniform4fv(loc: { name: string }, v: number[]): void {
    this.#set(loc, [...v]);
  }
  clearColor(): void {}
  clear(): void {
    if (this.lost) return;
    this.current = null;
  }
  drawArrays(): void {
    if (this.lost) return;
    if (this.failNextDraw) {
      this.errors.push(this.failNextDraw);
      this.failNextDraw = 0;
    }
    const uniforms = Object.fromEntries(this.#program!.uniforms);
    const textures: Record<string, string> = {};
    for (const [name, v] of this.#program!.uniforms) {
      if (typeof v !== 'number') continue;
      const t = this.#units.get(v);
      if (t?.source !== undefined && name.startsWith('tex')) {
        textures[name] = t.source;
      }
    }
    const frame = { uniforms, textures };
    this.frames.push(frame);
    this.current = frame;
  }
}

export interface FakeCanvas {
  canvas: HTMLCanvasElement;
  gl: FakeGl;
  lose(): void;
  restore(): void;
}

/**
 * A canvas whose WebGL2 context is a FakeGl, with loss and restore. With
 * `kind: '2d'` it has a 2D context already, so WebGL2 gives null; with
 * `attributes` it has a WebGL2 context made with those.
 */
export function fakeCanvas(
  opts: { kind?: '2d'; attributes?: Record<string, unknown> } = {}
): FakeCanvas {
  const canvas = document.createElement('canvas');
  const gl = new FakeGl();
  let made = !!opts.attributes;
  if (opts.attributes) gl.attributes = { ...opts.attributes };
  Object.defineProperty(canvas, 'getContext', {
    value: (kind: string, attrs?: Record<string, unknown>) => {
      if (kind !== 'webgl2' || opts.kind === '2d') return null;
      if (!made) {
        made = true;
        gl.attributes = { ...attrs };
      }
      return gl;
    },
  });
  const lose = () => {
    gl.lost = true;
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  };
  gl.onLoseContext = () =>
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  return {
    canvas,
    gl,
    lose,
    restore() {
      // A restored context is the same object, with no resources left.
      gl.lost = false;
      canvas.dispatchEvent(new Event('webglcontextrestored'));
    },
  };
}

/** Pixels a fake texture gives: a canvas carrying its source. */
export function fakePixels(
  source: string,
  width = 4,
  height = 4
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  (c as unknown as { source: string }).source = source;
  return c;
}

/**
 * A texture that counts its rasterisations. Sources in `waiting` are not
 * loaded until `load()` resolves for them (or `loaded.add()`).
 */
export function countingTexture(
  opts: { waiting?: Iterable<string> } = {}
): ShaderTexture & {
  calls: string[];
  loaded: Set<string>;
  waiting: Set<string>;
  /** Resolves a pending load(source). */
  finish(source: string): void;
} {
  const calls: string[] = [];
  const waiting = new Set(opts.waiting ?? []);
  const loaded = new Set<string>();
  const pending = new Map<string, () => void>();
  return {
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
      this.check!(source);
      calls.push(source);
      return fakePixels(source);
    },
  };
}

/**
 * A 2D context for happy-dom, which has none: every method a no-op, every
 * property kept, `lang` included.
 */
export function fake2d(canvas?: HTMLCanvasElement): CanvasRenderingContext2D {
  const state: Record<string | symbol, unknown> = {
    lang: 'inherit',
    // A copy carries the source of the pixels it copies.
    drawImage: (src: { source?: string }) => {
      if (canvas)
        (canvas as unknown as { source?: string }).source = src.source;
    },
  };
  const image = (w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(4 * w * h),
  });
  return new Proxy(state, {
    get: (t, k) => {
      // Own keys only, so a key a test sets on Object.prototype is no state.
      if (Object.hasOwn(t, k)) return t[k];
      if (k === 'getImageData')
        return (_x: number, _y: number, w: number, h: number) => image(w, h);
      if (k === 'createImageData') return (w: number, h: number) => image(w, h);
      return () => {};
    },
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/** Stands in for happy-dom's missing 2D context: `getContext('2d')` gives fake2d(). */
export function with2d(this: HTMLCanvasElement, kind: string): unknown {
  return kind === '2d' ? fake2d(this) : null;
}
