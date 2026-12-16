import {
  ownCopy,
  report,
  shownValue,
  TempoError,
  thrownMessage,
  thrownName,
} from './errors.ts';
import {
  acceptsValue,
  discreteProps,
  drawFailure,
  drawTarget,
  type AcceptsValue,
  type DiscreteProps,
  type DrawTarget,
} from './keys.ts';
import type { ShaderOptions, ShaderStats } from './shader.ts';
import {
  REFUSED_NAMES,
  uniformValue,
  type UniformType,
} from './shader-values.ts';
import {
  KEPT_PIXELS,
  SYNTAX_ONLY,
  type BuiltinTexture,
  type ShaderTexture,
} from './shader-textures.ts';

/**
 * The shader every backend shares (§5.11.1): the options read once, the names,
 * the own properties, the value checks, the failures and their identity, `set`,
 * `load`'s source loading and first-draw rule, rasterising ahead, `dispose`'s
 * shared part and the stats. It holds a backend, by composition, that owns the
 * context and draws. Importing this module runs nothing.
 */

export function buildError(message: string, cause?: unknown): TempoError {
  return new TempoError(
    'build',
    `shader: ${message}`,
    // By the argument count: a thrown `undefined` is still the cause.
    arguments.length < 2 ? undefined : { cause }
  );
}

export type Pixels = HTMLCanvasElement | OffscreenCanvas | ImageData;

/**
 * A registered brand every shader carries: `true` while it is live, `false`
 * once disposed. A host tells a shader from an object of the same shape by
 * it, across copies of the library (an export's checkpoints judge a shader
 * by its canvas, and a disposed one as gone). It is not one of `keys.ts`'
 * drawing keys: no write or draw reads it.
 */
const shaderBrand: unique symbol = Symbol.for('tempo.shader');

interface PendingLoad {
  reject(e: unknown): void;
}

/**
 * A copy of rasterised pixels, so a scratch canvas or buffer reused later
 * cannot change them.
 */
function keep(pixels: Pixels): Pixels {
  if (typeof ImageData !== 'undefined' && pixels instanceof ImageData) {
    // Its colour space and pixel format kept (a float16 ImageData too).
    const { colorSpace, pixelFormat } = pixels as ImageData & {
      pixelFormat?: string;
    };
    const settings: Record<string, string> = {};
    if (colorSpace) settings.colorSpace = colorSpace;
    if (pixelFormat) settings.pixelFormat = pixelFormat;
    return new ImageData(
      pixels.data.slice(),
      pixels.width,
      pixels.height,
      settings as ImageDataSettings
    );
  }
  const src = pixels as HTMLCanvasElement | OffscreenCanvas;
  const copy = document.createElement('canvas');
  copy.width = src.width;
  copy.height = src.height;
  const c = copy.getContext('2d', {
    willReadFrequently: true,
    colorSpace: 'srgb',
  });
  if (!c) return src;
  c.globalCompositeOperation = 'copy';
  c.drawImage(src, 0, 0);
  return copy;
}

/** What a draw reads from the shared shader, in the backend's order. */
export interface ShaderFrame {
  /** A texture's current source; throws when it is not a string. */
  source(name: string): string;
  /**
   * The pixels rasterised ahead for the source, or rasterised now by
   * `texture`, the backend's own reference to the texture named.
   */
  pixels(name: string, texture: ShaderTexture, source: string): unknown;
  /** A uniform's current value as the backend sets it, or a throw. */
  value(name: string, type: UniformType): number | number[];
}

/** What a backend tells the shared shader. */
export interface BackendEvents {
  /** The context was lost; the warning is given when there is no onLost. */
  lost(warning: string): void;
  /** The context was restored; the shared shader rebuilds and draws. */
  restored(): void;
}

/** What the backend is given when it takes the canvas. */
export interface BackendSetup {
  width: number;
  height: number;
  /** Whether the caller gave the canvas. */
  given: boolean;
  uniforms: ReadonlyMap<string, UniformType>;
  textures: readonly (readonly [string, ShaderTexture])[];
  /** The texture names, in the order given. */
  discrete: ReadonlySet<string>;
  events: BackendEvents;
}

/** A backend that holds a canvas's context and draws on it. */
export interface ShaderBackend {
  /** Whether the context is lost. */
  readonly lost: boolean;
  /** The message of the lost context's failure. */
  readonly lostMessage: string;
  /**
   * Draws the frame, or throws. On a lost context what it throws does not
   * count: the shared shader throws the loss's failure.
   */
  draw(frame: ShaderFrame): void;
  /** After a failed draw: clears the canvas, best effort; never throws. */
  clear(): void;
  /** After a restore: makes what it draws with again. */
  rebuild(): void;
  /** Starts listening for losses, once the canvas is the shader's. */
  listen(): void;
  /** Gives back what it holds, silently. */
  dispose(): void;
}

/**
 * What the shared shader has read when a kind with `rules` takes over: the
 * options' own copy, the checked size, the backend's state and
 * declarations, and each uniform's value and texture's spec, read once.
 */
export interface RulesBase<S> {
  readonly shader: ShaderImpl;
  /** The options as given, the `this` of their callbacks. */
  readonly options: object;
  readonly o: Readonly<Record<string, unknown>>;
  readonly width: number;
  readonly height: number;
  readonly state: S;
  readonly declared: Map<string, string>;
  readonly uniforms: Readonly<Record<string, unknown>>;
  readonly textures: Readonly<Record<string, unknown>>;
}

/**
 * The rest of a shader whose kind has `rules` (shader-rules.ts, which
 * only such a kind's factory imports): the shared shader calls it for
 * every member after the options are read.
 */
export interface ShaderRules {
  readonly canvas: HTMLCanvasElement;
  readonly discrete: ReadonlySet<string>;
  readonly stats: Readonly<ShaderStats>;
  readonly failure: TempoError | undefined;
  /** Whether `dispose()` has run. */
  readonly disposed: boolean;
  check(prop: string, value: unknown): void;
  draw(): void;
  set(values: Record<string, number | string>): void;
  load(sources?: Record<string, string>): Promise<void>;
  dispose(): void;
}

/** A backend's language: its options, its declarations, its context. */
export interface BackendKind<S> {
  /** The name of its texture type in messages (`sampler2D`). */
  readonly textureType: string;
  /** Checks the backend's own options, after width and height. */
  options(o: Record<string, unknown>): S;
  /** The uniforms the source declares, by name; a texture by textureType. */
  declared(state: S): Map<string, string>;
  /**
   * Takes the canvas: its context, its size, the limits and the program.
   * Throws a build error, having given back whatever it made.
   */
  attach?(
    canvas: HTMLCanvasElement,
    state: S,
    setup: BackendSetup
  ): ShaderBackend;
  /**
   * The author-code rule's shader (shader-rules.ts), which takes over once the
   * options are read: WGSL's, read as the kind's own property. GLSL has none
   * until issue #1's follow-up, so it stays as it was, and a GLSL graphic's
   * bundle carries none of it.
   */
  readonly rules?: (base: RulesBase<S>) => ShaderRules;
}

export class ShaderImpl implements DrawTarget, DiscreteProps, AcceptsValue {
  /** The uniforms and texture sources, as own properties. */
  [uniform: string]: unknown;

  readonly #canvas: HTMLCanvasElement;
  /** A kind's rules, which own every member past the options' reading. */
  readonly #r: ShaderRules | undefined;
  readonly #uniformTypes = new Map<string, UniformType>();
  readonly #textureSpecs: [string, ShaderTexture][] = [];
  readonly #discrete: ReadonlySet<string>;
  readonly #onLost!: (() => void) | undefined;
  readonly #onRestored!: (() => void) | undefined;
  readonly #onError!: (error: TempoError) => void;
  readonly #backend!: ShaderBackend;
  /** Pixels rasterised ahead by the last `load()` call, per texture and source. */
  readonly #ahead = new Map<string, Map<string, Pixels>>();
  #disposed = false;
  /** The lost context's failure: one object per loss, made at the first read. */
  #lostFailure: TempoError | undefined;
  /** The failed draw's failure, until a draw succeeds. */
  #drawnFailure: TempoError | undefined;
  /** The waiting failure, from creation until the first draw that succeeds. */
  #waiting: TempoError | undefined;
  #loadCall = 0;
  readonly #pending = new Set<PendingLoad>();
  readonly #stats!: ShaderStats;
  readonly #frame: ShaderFrame = {
    source: (name) => {
      const source = this.#own(name);
      if (typeof source !== 'string') {
        throw new Error(`shader: texture ${name}: the source must be a string`);
      }
      return source;
    },
    pixels: (name, texture, source) => {
      let pixels: unknown = this.#ahead.get(name)!.get(source);
      if (!pixels) {
        pixels = texture.rasterize(source);
        this.#stats.rasterized[name]!++;
      }
      return pixels;
    },
    value: (name, type) => uniformValue(name, type, this.#own(name)),
  };
  readonly #events: BackendEvents = {
    lost: (warning) => {
      if (this.#disposed) return;
      this.#callback(this.#onLost, () => console.warn(warning));
    },
    restored: () => {
      if (this.#disposed) return;
      this.#stats.restored++;
      this.#lostFailure = undefined;
      try {
        this.#backend.rebuild();
        this.#draw();
      } catch (e) {
        const f =
          e instanceof TempoError && e.code === 'draw' ? e : this.#failed(e);
        this.#reportDrawError(f);
      }
      this.#callback(this.#onRestored);
    },
  };

  constructor(
    options: ShaderOptions<Record<string, number | string>, string>,
    kind: BackendKind<unknown>
  ) {
    // Read once from the options' own enumerable keys (#1): an option on
    // Object.prototype is not one, and a getter gives one answer.
    const o = ownCopy(options) as unknown as typeof options;
    const { width, height } = o;
    for (const [k, v] of [
      ['width', width],
      ['height', height],
    ] as const) {
      if (!(typeof v === 'number' && Number.isInteger(v) && v > 0)) {
        throw buildError(`${k} must be a whole number above 0`);
      }
    }
    const state = kind.options(o as unknown as Record<string, unknown>);
    // The same for uniforms and textures: a value that is not an object is
    // refused, never read as none.
    for (const [k, entry] of [
      ['uniforms', 'value'],
      ['textures', '{ texture, source }'],
    ] as const) {
      const v = o[k] as unknown;
      if (v !== undefined && (v === null || typeof v !== 'object')) {
        throw buildError(
          `${k} must be an object of name: ${entry}, got ${shownValue(v)}`
        );
      }
    }
    const declared = kind.declared(state);
    const textureType = kind.textureType;
    // Each uniform's value and texture's spec read once, from own keys.
    const uniforms = ownCopy(o.uniforms);
    const textures = ownCopy(o.textures);
    const rules = Object.hasOwn(kind, 'rules') ? kind.rules : undefined;
    if (rules) {
      const r = rules({
        shader: this,
        options,
        o: o as unknown as Record<string, unknown>,
        width,
        height,
        state,
        declared,
        uniforms,
        textures,
      });
      this.#r = r;
      this.#canvas = r.canvas;
      this.#discrete = r.discrete;
      return;
    }
    const given = new Set<string>();
    const name = (n: string, what: string) => {
      if (REFUSED_NAMES.has(n)) {
        throw buildError(
          `${what} ${n}: the name is refused (a tween option, then, an Object.prototype member or one of the shader's own)`
        );
      }
      if (given.has(n)) {
        throw buildError(`${n} is given under both uniforms and textures`);
      }
      given.add(n);
      const type = declared.get(n);
      if (type === undefined) {
        throw buildError(`the fragment declares no uniform ${n}`);
      }
      return type;
    };
    const own = (n: string, value: unknown) =>
      Object.defineProperty(this, n, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    for (const n of Object.keys(uniforms)) {
      const type = name(n, 'uniform');
      if (type === textureType) {
        throw buildError(
          `uniform ${n} is a ${textureType}; give it under textures`
        );
      }
      const value = uniforms[n];
      try {
        uniformValue(n, type as UniformType, value);
      } catch (e) {
        throw buildError(thrownMessage(e), e);
      }
      this.#uniformTypes.set(n, type as UniformType);
      own(n, value);
    }
    for (const n of Object.keys(textures)) {
      const type = name(n, 'texture');
      if (type !== textureType) {
        throw buildError(
          `texture ${n}: the fragment declares it as ${type}; give it under uniforms`
        );
      }
      const spec = ownCopy(textures[n]) as {
        texture?: ShaderTexture;
        source?: unknown;
      };
      if (typeof spec.texture?.rasterize !== 'function') {
        throw buildError(`texture ${n}: a texture with rasterize() is needed`);
      }
      if (
        typeof spec.texture.load === 'function' &&
        typeof spec.texture.check !== 'function'
      ) {
        throw buildError(
          `texture ${n}: a texture with load() needs check(), which says when a source is loaded`
        );
      }
      if (typeof spec.source !== 'string') {
        throw buildError(`texture ${n}: the source must be a string`);
      }
      this.#textureSpecs.push([n, spec.texture]);
      this.#ahead.set(n, new Map());
      own(n, spec.source);
    }
    for (const n of declared.keys()) {
      if (!given.has(n)) {
        throw buildError(`uniform ${n} is declared and not given a value`);
      }
    }
    this.#discrete = new Set(this.#textureSpecs.map(([n]) => n));
    this.#onLost = o.onLost?.bind(options);
    this.#onRestored = o.onRestored?.bind(options);
    this.#onError = o.onError ? o.onError.bind(options) : (e) => report(e);
    this.#stats = {
      draws: 0,
      skipped: 0,
      rasterized: Object.fromEntries(this.#textureSpecs.map(([n]) => [n, 0])),
      restored: 0,
    };

    // Syntax (a path) is checked now; a source not loaded waits (§5.11).
    let waiting: { name: string; error: unknown } | undefined;
    for (const [n, texture] of this.#textureSpecs) {
      try {
        texture.check?.(this[n] as string);
      } catch (e) {
        if ((texture as BuiltinTexture)[SYNTAX_ONLY]) {
          throw buildError(`texture ${n}: ${thrownMessage(e)}`, e);
        }
        waiting ??= { name: n, error: e };
      }
    }

    const canvas = o.canvas ?? document.createElement('canvas');
    if (drawFailure in canvas) {
      throw buildError(
        'the canvas belongs to another shader, live or disposed; give a new canvas'
      );
    }
    this.#backend = kind.attach!(canvas, state, {
      width,
      height,
      given: Boolean(o.canvas),
      uniforms: this.#uniformTypes,
      textures: this.#textureSpecs,
      discrete: this.#discrete,
      events: this.#events,
    });
    this.#canvas = canvas;
    Object.defineProperty(canvas, drawFailure, {
      get: () => this.failure,
      configurable: false,
      enumerable: false,
    });
    this.#backend.listen();

    if (waiting) {
      this.#waiting = new TempoError(
        'draw',
        `shader: texture ${waiting.name} is waiting for its source: ${thrownMessage(waiting.error)}`,
        { cause: waiting.error }
      );
    } else {
      try {
        this.#draw();
      } catch (f) {
        // No caller gets it: recorded, then reported.
        this.#reportDrawError(f as TempoError);
      }
    }
  }

  get canvas(): HTMLCanvasElement {
    return this.#canvas;
  }

  get [shaderBrand](): boolean {
    return this.#r ? !this.#r.disposed : !this.#disposed;
  }

  get stats(): Readonly<ShaderStats> {
    if (this.#r) return this.#r.stats;
    return this.#stats;
  }

  get failure(): TempoError | undefined {
    if (this.#r) return this.#r.failure;
    if (this.#disposed) return undefined;
    if (this.#backend.lost) {
      return (this.#lostFailure ??= new TempoError(
        'draw',
        this.#backend.lostMessage
      ));
    }
    return this.#drawnFailure ?? this.#waiting;
  }

  get [drawFailure](): TempoError | undefined {
    return this.failure;
  }

  /**
   * A uniform's value or texture's source, read only while an own property
   * of the shader, enumerable or not (#1): one deleted is undefined, never a
   * value Object.prototype gives under its name.
   */
  #own(name: string): unknown {
    return Object.hasOwn(this, name) ? this[name] : undefined;
  }

  get [discreteProps](): ReadonlySet<string> {
    return this.#discrete;
  }

  /** The value check at bind (§5.3.1): a throw is a refusal. */
  [acceptsValue](prop: string, value: number | string | boolean): void {
    if (this.#r) return this.#r.check(prop, value);
    this.#check(prop, value);
  }

  #check(prop: string, value: unknown): void {
    const type = this.#uniformTypes.get(prop);
    if (type) {
      uniformValue(prop, type, value);
      return;
    }
    const texture = this.#textureSpecs.find(([n]) => n === prop)?.[1];
    if (!texture) return;
    if (typeof value !== 'string') {
      throw new Error(
        `texture ${prop} takes a source string, not ${String(value)}`
      );
    }
    texture.check?.(value);
  }

  /**
   * Records a failed draw's failure (§5.11): the one standing is kept while
   * its cause has the same name and message, otherwise a new one is made.
   * On a lost context, the lost context's failure.
   */
  #failed(cause: unknown): TempoError {
    if (this.#backend.lost) return this.failure!;
    const prev = this.#drawnFailure;
    const name = thrownName(cause);
    const message = thrownMessage(cause);
    if (prev) {
      const c = prev.cause;
      if (thrownName(c) === name && thrownMessage(c) === message) {
        return prev;
      }
    }
    const f = new TempoError(
      'draw',
      `shader: ${message.replace(/^shader: /, '')}`,
      { cause }
    );
    this.#drawnFailure = f;
    return f;
  }

  /**
   * Draws the current properties (§5.11.1, "Drawing"), or clears the canvas
   * and throws the outstanding failure.
   */
  #draw(): void {
    if (this.#disposed) {
      this.#stats.skipped++;
      return;
    }
    const backend = this.#backend;
    if (backend.lost) throw this.failure!;
    try {
      backend.draw(this.#frame);
    } catch (e) {
      // Never the frame before, nor a texture uploaded earlier.
      backend.clear();
      if (backend.lost) throw this.failure!;
      throw this.#failed(e);
    }
    this.#drawnFailure = undefined;
    this.#waiting = undefined;
    this.#stats.draws++;
  }

  [drawTarget](): void {
    if (this.#r) return this.#r.draw();
    this.#draw();
  }

  /** A draw error no caller gets: recorded already, then to onError. */
  #reportDrawError(f: TempoError): void {
    try {
      this.#onError(f);
    } catch (e) {
      report(e);
    }
  }

  #callback(fn: (() => void) | undefined, fallback?: () => void): void {
    try {
      if (fn) fn();
      else fallback?.();
    } catch (e) {
      report(e);
    }
  }

  #stateError(what: string): TempoError {
    return new TempoError('state', `shader.${what}: the shader is disposed`);
  }

  set(values: Record<string, number | string>): void {
    if (this.#r) return this.#r.set(values);
    if (this.#disposed) throw this.#stateError('set');
    if (!values || typeof values !== 'object') {
      throw new TempoError('bind', 'shader.set: expected an object of values');
    }
    const entries = Object.entries(values);
    for (const [k, v] of entries) {
      if (!this.#uniformTypes.has(k) && !this.#discrete.has(k)) {
        throw new TempoError('bind', `shader.set: no uniform or texture ${k}`);
      }
      try {
        this.#check(k, v);
      } catch (e) {
        throw new TempoError('bind', `shader.set: ${k}: ${thrownMessage(e)}`, {
          cause: e,
        });
      }
    }
    for (const [k, v] of entries) this[k] = v;
    try {
      this.#draw();
    } catch (f) {
      this.#reportDrawError(f as TempoError);
    }
  }

  load(sources?: Record<string, string>): Promise<void> {
    if (this.#r) return this.#r.load(sources);
    if (this.#disposed) throw this.#stateError('load');
    const given: [string, string, ShaderTexture][] = [];
    if (sources === undefined) {
      for (const [n, t] of this.#textureSpecs)
        given.push([n, this.#own(n) as string, t]);
    } else {
      for (const [n, v] of Object.entries(sources)) {
        const t = this.#textureSpecs.find(([x]) => x === n)?.[1];
        if (!t) throw new TempoError('bind', `shader.load: no texture ${n}`);
        if (typeof v !== 'string') {
          throw new TempoError(
            'bind',
            `shader.load: texture ${n}: the source must be a string`
          );
        }
        given.push([n, v, t]);
      }
    }
    // The pixels rasterised ahead belong to the last call made.
    const call = ++this.#loadCall;
    for (const m of this.#ahead.values()) m.clear();
    return new Promise<void>((resolve, reject) => {
      const pending: PendingLoad = { reject };
      this.#pending.add(pending);
      const settle = (fn: () => void) => {
        if (this.#pending.delete(pending)) fn();
      };
      Promise.allSettled(
        given.map(async ([n, source, texture]) => {
          await texture.load?.(source);
          if (this.#disposed || call !== this.#loadCall) return;
          const ahead = this.#ahead.get(n)!;
          if (ahead.has(source)) return;
          try {
            const pixels = texture.rasterize(source);
            // Pixels the texture keeps per source are not held twice.
            ahead.set(
              source,
              (texture as BuiltinTexture)[KEPT_PIXELS] ? pixels : keep(pixels)
            );
            this.#stats.rasterized[n]!++;
          } catch {
            // The draw rasterises again, and fails there.
          }
        })
      ).then((results) =>
        settle(() => {
          // Every given source has settled; the first that failed to load
          // is the load's own error.
          const failed = results.find((r) => r.status === 'rejected');
          // The first draw waits for every current source (§5.11), also
          // after a load that failed for another source.
          if (this.#waiting && this.#allLoaded()) {
            try {
              this.#draw();
            } catch (f) {
              if (!failed) {
                reject(f);
                return;
              }
              // The load's own error wins; the draw's goes where no
              // caller gets it.
              this.#reportDrawError(f as TempoError);
            }
          }
          if (failed) reject(failed.reason);
          else resolve();
        })
      );
    });
  }

  #allLoaded(): boolean {
    for (const [n, t] of this.#textureSpecs) {
      try {
        t.check?.(this.#own(n) as string);
      } catch {
        return false;
      }
    }
    return true;
  }

  dispose(): void {
    if (this.#r) return this.#r.dispose();
    if (this.#disposed) return;
    this.#disposed = true;
    this.#backend.dispose();
    this.#ahead.clear();
    this.#lostFailure = undefined;
    this.#drawnFailure = undefined;
    this.#waiting = undefined;
    const err = this.#stateError('load');
    for (const p of [...this.#pending]) {
      this.#pending.delete(p);
      p.reject(err);
    }
  }
}
