import {
  messageOf,
  ownCopy,
  shownValue,
  TempoError,
  thrownMessage,
} from './errors.ts';
import { drawFailure, drawVerdict } from './keys.ts';
import type { ShaderStats } from './shader.ts';
import {
  buildError,
  type RulesBase,
  type ShaderImpl,
  type ShaderRules,
} from './shader-core.ts';
import {
  REFUSED_NAMES,
  uniformValue,
  type UniformType,
} from './shader-values.ts';
import {
  KINDS_OF,
  SYNTAX_ONLY,
  TEXTURE_SIZE,
  type ShaderTexture,
} from './shader-textures.ts';

/**
 * The shared shader under the author-code rule (SHADER.md, "Author code:
 * one rule"; §5.11.3, A read is a call): what `ShaderImpl` hands over to,
 * once the options are read, for a kind with `rules`. Only the WGSL
 * factory imports this module, so a GLSL graphic's bundle carries none of
 * it; GLSL keeps its own path in `shader-core.ts` until issue #1's
 * follow-up turns the rule on for it.
 *
 * The rule: the argument of `set()` and `load()` read once, with the
 * disposal check on both sides of the read and after each `check()`; a
 * value `check()` returns refused and observed; a refused value described
 * by its type; `acceptsValue`'s refusal made by the shader; a texture's
 * fields read once at creation and its methods called with it as `this`;
 * `set()`'s destination check and definitions; the current sources read by
 * descriptor; and the pixels kept ahead by the backend. Its backend's draws
 * settle later: it keeps the failures and the verdicts.
 */

/**
 * Observes a value author code returned where nothing was expected (a
 * promise from an `async` `check()` or `rasterize()`): a rejection is
 * handled, never unhandled. Reading its `then` is author code.
 */
export function observe(r: unknown): void {
  if (r === null || (typeof r !== 'object' && typeof r !== 'function')) return;
  try {
    Promise.resolve(r).then(undefined, () => {});
  } catch {
    // a then that throws: nothing to observe
  }
}

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * What the reaction on a texture's pending `load()` reaches (§5.11.3, An
 * ended attempt holds nothing): this record alone, whose continuation
 * `dispose()` clears. The promise is the author's and may outlive the
 * shader (a texture shared across graphics, or kept by the page): it then
 * reaches nothing of the shader, its backend or its canvas.
 */
interface PendingLoad {
  /** Run once the promise settles, with whether it fulfilled; cleared by dispose(). */
  go: ((fulfilled: boolean) => void) | undefined;
}

/**
 * A texture's `load()` outcome, awaited, then the record's continuation; a
 * rejection (or a throw from the call, given as `threw`) passed on, which
 * the backend observes at once. At module scope, so the await closes over
 * the record alone: one in a method would keep the method's scope, and the
 * shader with it. The await reads the value's `then`, as one in the
 * shader's method would.
 */
async function afterLoad(
  rec: PendingLoad,
  r: unknown,
  threw: boolean
): Promise<void> {
  try {
    if (threw) throw r;
    await r;
  } catch (e) {
    const go = rec.go;
    rec.go = undefined;
    go?.(false);
    throw e;
  }
  const go = rec.go;
  rec.go = undefined;
  go?.(true);
}

/**
 * A texture as the rule reads it: its fields read once, when the shader is
 * made (§5.11.3, A read is a call), each method called with the texture as
 * `this`.
 */
export interface TextureSlot {
  readonly name: string;
  readonly texture: ShaderTexture;
  readonly load: AnyFunction | undefined;
  readonly check: AnyFunction | undefined;
  readonly rasterize: AnyFunction;
  /** A built-in factory's rasteriser's kind (KINDS_OF), or undefined. */
  readonly kind: 'kept' | 'scratch' | undefined;
  /** A built-in texture's size. */
  readonly size: { width: number; height: number } | undefined;
  /** A built-in texture whose check() refuses syntax only (a path). */
  readonly syntaxOnly: boolean;
}

/**
 * What the shader gives its backend: the current values by descriptor,
 * the pixels kept ahead, the test of every source, the counts, and the
 * author's callbacks, each called safely.
 */
export interface ShaderHost {
  /** Every uniform's and texture's value, read by descriptor: a getter gives undefined. */
  values(): Record<string, unknown>;
  /** The pixels the last `load()` kept for a source, as the backend kept them. */
  takeAhead(name: string, source: string): unknown;
  /** Counts a rasterisation. */
  rasterized(name: string): void;
  /** Counts a draw that succeeded, one skipped, a restore. */
  drew(): void;
  skipped(): void;
  restored(): void;
  /**
   * Whether every current source is loaded: each an own data property
   * holding a string, and each `check()` called with the texture as
   * `this`, and `gone()` after each: none runs after one that disposed the
   * shader.
   */
  allLoaded(gone: () => boolean): boolean;
  /** Gives a failure to onError (default: reportError); a throw or a rejection goes to reportError. */
  report(failure: TempoError): void;
  /** Calls onLost, or warns. */
  onLost(warning: string): void;
  onRestored(): void;
}

/** What the backend returns from a draw. */
export interface DrawRecord {
  /** The failure the draw threw, known at once, or undefined. */
  readonly primary: TempoError | undefined;
}

/** A backend whose draws settle later (§5.11.3). */
export interface RulesBackend {
  /** The outstanding failure, which the backend keeps. */
  readonly failure: TempoError | undefined;
  /** The verdict of the last draw (§5.3.1). */
  verdict(): Promise<TempoError | undefined>;
  /** A draw's record, or undefined on a disposed shader; never throws. */
  draw(): DrawRecord | undefined;
  /**
   * `load()`'s wait for the attempt and the first draw: the call is
   * registered first, then `start()` starts each source's load, so a
   * loader that disposes the shader rejects this call with `'state'`.
   */
  load(start: () => Promise<void>[]): Promise<void>;
  /** The pixels kept ahead for a rasterised source, or undefined to keep none. */
  keepAhead(slot: TextureSlot, pixels: unknown): unknown;
  /** Gives back what it holds, silently. */
  dispose(): void;
}

/** What the backend is given when it takes the canvas. */
export interface RulesSetup {
  readonly width: number;
  readonly height: number;
  /** Whether the caller gave the canvas. */
  readonly given: boolean;
  readonly slots: readonly TextureSlot[];
  readonly host: ShaderHost;
  /** The waiting failure's message and cause, when a current source was not loaded at creation. */
  readonly waiting: { message: string; cause: unknown } | undefined;
}

/** What a kind with rules gives them: its checks, its canvas, its backend. */
export interface RulesKind<S> {
  /** The name of its texture type in messages (`texture_2d`). */
  readonly textureType: string;
  /** Checks the texture names once read, and adds each to the declarations. */
  textures(state: S, names: string[], declared: Map<string, string>): void;
  /** Checks a built-in texture's size, read once at creation; throws a build error. */
  textureSize(name: string, width: number, height: number): void;
  /** Makes the default canvas, with the creator taken when the factory ran. */
  canvas(): HTMLCanvasElement;
  /**
   * Takes the canvas, running no author code; throws a build error, having
   * given back what it made. It leaves the canvas's size to `resize()`.
   */
  attach(canvas: HTMLCanvasElement, state: S, setup: RulesSetup): RulesBackend;
  /**
   * Sizes the taken canvas, once its hooks are on. A customised built-in's
   * attribute callback runs in the width and height setters.
   */
  resize(canvas: HTMLCanvasElement, width: number, height: number): void;
  /** The `Reflect.apply` taken when the factory ran. */
  readonly apply: typeof Reflect.apply;
  /** The `reportError` taken when the factory ran. */
  readonly report: (e: unknown) => void;
}

const REFUSED_NAME =
  "the name is refused (a tween option, then, an Object.prototype member or one of the shader's own)";

/** A descriptor with no prototype: nothing on Object.prototype is read as one of its fields. */
const descriptor = (d: PropertyDescriptor): PropertyDescriptor =>
  ({ __proto__: null, ...d }) as PropertyDescriptor;

export class RuledShader<S> implements ShaderRules {
  readonly canvas: HTMLCanvasElement;
  readonly discrete: ReadonlySet<string>;
  readonly #shader: ShaderImpl;
  readonly #uniformTypes = new Map<string, UniformType>();
  /** Each texture's fields, read once at creation. */
  readonly #slots: TextureSlot[] = [];
  readonly #onLost: (() => void) | undefined;
  readonly #onRestored: (() => void) | undefined;
  readonly #onError: (error: TempoError) => void;
  readonly #backend: RulesBackend;
  readonly #apply: typeof Reflect.apply;
  readonly #report: (e: unknown) => void;
  readonly #kind: RulesKind<S>;
  /** The refusals made from a thrown value, by identity. */
  readonly #authored = new WeakSet<Error>();
  /** Pixels rasterised ahead by the last `load()` call, per texture and source. */
  readonly #ahead = new Map<string, Map<string, unknown>>();
  /** The records of the texture loads pending; dispose() clears each. */
  readonly #pending = new Set<PendingLoad>();
  #disposed = false;
  #loadCall = 0;
  /** The counts, private: `stats` gives a frozen copy (author code cannot stop a count). */
  #draws = 0;
  #skipped = 0;
  #restored = 0;
  readonly #rasterized = new Map<string, number>();

  readonly #host: ShaderHost = {
    values: () => {
      const out = Object.create(null) as Record<string, unknown>;
      for (const n of this.#uniformTypes.keys()) out[n] = this.#ownValue(n);
      for (const s of this.#slots) out[s.name] = this.#ownValue(s.name);
      return out;
    },
    takeAhead: (name, source) => this.#ahead.get(name)?.get(source),
    rasterized: (name) => this.#count(name),
    drew: () => void this.#draws++,
    skipped: () => void this.#skipped++,
    restored: () => void this.#restored++,
    allLoaded: (gone) => this.#allLoaded(gone),
    report: (f) => this.#callback(() => this.#onError(f)),
    onLost: (warning) =>
      this.#callback(this.#onLost, () => console.warn(warning)),
    onRestored: () => this.#callback(this.#onRestored),
  };

  constructor(base: RulesBase<S>, kind: RulesKind<S>) {
    const { shader, options, o, state, declared, uniforms, textures } = base;
    this.#shader = shader;
    this.#kind = kind;
    this.#apply = kind.apply;
    this.#report = kind.report;
    const textureType = kind.textureType;
    kind.textures(state, Object.keys(textures), declared);
    const given = new Set<string>();
    const name = (n: string, what: string) => {
      if (REFUSED_NAMES.has(n))
        throw buildError(`${what} ${n}: ${REFUSED_NAME}`);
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
      Object.defineProperty(
        shader,
        n,
        descriptor({
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        })
      );
    for (const n of Object.keys(uniforms)) {
      const type = name(n, 'uniform');
      if (type === textureType) {
        throw buildError(
          `uniform ${n} is a ${textureType}; give it under textures`
        );
      }
      const value = uniforms[n];
      try {
        uniformValue(n, type as UniformType, value, shownValue);
      } catch (e) {
        throw buildError(messageOf(e), e);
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
        texture?: unknown;
        source?: unknown;
      };
      this.#slots.push(this.#slotOf(n, spec));
      this.#ahead.set(n, new Map());
      this.#rasterized.set(n, 0);
      own(n, spec.source);
    }
    for (const n of declared.keys()) {
      if (!given.has(n)) {
        throw buildError(`uniform ${n} is declared and not given a value`);
      }
    }
    this.discrete = new Set(this.#slots.map((s) => s.name));
    const callbacks = o as {
      onLost?: () => void;
      onRestored?: () => void;
      onError?: (e: TempoError) => void;
    };
    this.#onLost = callbacks.onLost?.bind(options);
    this.#onRestored = callbacks.onRestored?.bind(options);
    this.#onError = callbacks.onError
      ? callbacks.onError.bind(options)
      : (e) => this.#report(e);

    // Syntax (a path) is checked now; a source not loaded waits (§5.11).
    const waiting = this.#creationChecks();
    // The waiting error read now, before the canvas's checks: its message
    // may be a getter (author code), which could change the canvas.
    const waitingRecord = waiting && {
      message: `shader: texture ${waiting.name} is waiting for its source: ${thrownMessage(waiting.error)}`,
      cause: waiting.error,
    };

    // Both hooks must go on the canvas before it is taken: a canvas that
    // cannot take them is refused with its context untouched. From these
    // checks to the hooks no author code runs; the canvas is sized after.
    // Each key is looked for on the canvas itself, by descriptor: `in` would
    // run a has trap of a proxy in its prototype chain (author code), which
    // could install a key and say it is not there. A shader puts both keys
    // on the canvas as its own; one inherited is shadowed by the hooks.
    const canvas = (o.canvas as HTMLCanvasElement | undefined) ?? kind.canvas();
    if (Object.getOwnPropertyDescriptor(canvas, drawFailure)) {
      throw buildError(
        'the canvas belongs to another shader, live or disposed; give a new canvas'
      );
    }
    if (
      !Object.isExtensible(canvas) ||
      Object.getOwnPropertyDescriptor(canvas, drawVerdict)
    ) {
      throw buildError(
        "the canvas cannot take the shader's drawFailure and drawVerdict (it is not extensible, or has a drawVerdict of its own); give a new canvas"
      );
    }
    const backend = kind.attach(canvas, state, {
      width: base.width,
      height: base.height,
      given: Boolean(o.canvas),
      slots: this.#slots,
      host: this.#host,
      waiting: waitingRecord,
    });
    this.#backend = backend;
    this.canvas = canvas;
    Object.defineProperty(
      canvas,
      drawFailure,
      descriptor({
        get: () => this.failure,
        configurable: false,
        enumerable: false,
      })
    );
    // §5.3.1: the verdict of the last draw, on the shader and its canvas.
    const verdict = () => backend.verdict();
    for (const target of [canvas, shader]) {
      Object.defineProperty(
        target,
        drawVerdict,
        descriptor({
          value: verdict,
          configurable: false,
          enumerable: false,
          writable: false,
        })
      );
    }
    // Last, the size: a customised built-in canvas's attributeChangedCallback
    // runs inside the width setter (author code), and finds the hooks on.
    kind.resize(canvas, base.width, base.height);
  }

  get stats(): Readonly<ShaderStats> {
    return Object.freeze({
      draws: this.#draws,
      skipped: this.#skipped,
      rasterized: Object.freeze(Object.fromEntries(this.#rasterized)),
      restored: this.#restored,
    });
  }

  get failure(): TempoError | undefined {
    return this.#disposed ? undefined : this.#backend.failure;
  }

  #count(name: string): void {
    this.#rasterized.set(name, this.#rasterized.get(name)! + 1);
  }

  /**
   * A uniform's value or texture's source read by descriptor, so a getter
   * defined on the shader is never called and gives undefined (§5.11.3, A
   * read is a call).
   */
  #ownValue(name: string): unknown {
    const d = Object.getOwnPropertyDescriptor(this.#shader, name);
    return d && Object.hasOwn(d, 'value') ? d.value : undefined;
  }

  /** A texture's fields read once, at creation, and checked as GLSL checks them. */
  #slotOf(
    n: string,
    spec: { texture?: unknown; source?: unknown }
  ): TextureSlot {
    const t = spec.texture as Record<PropertyKey, unknown> | undefined;
    const isObject =
      t !== null && (typeof t === 'object' || typeof t === 'function');
    const rasterize = isObject ? t!.rasterize : undefined;
    const load = isObject ? t!.load : undefined;
    const check = isObject ? t!.check : undefined;
    if (typeof rasterize !== 'function') {
      throw buildError(`texture ${n}: a texture with rasterize() is needed`);
    }
    if (typeof load === 'function' && typeof check !== 'function') {
      throw buildError(
        `texture ${n}: a texture with load() needs check(), which says when a source is loaded`
      );
    }
    if (typeof spec.source !== 'string') {
      throw buildError(`texture ${n}: the source must be a string`);
    }
    return Object.freeze({
      __proto__: null,
      name: n,
      texture: t as unknown as ShaderTexture,
      load: typeof load === 'function' ? (load as AnyFunction) : undefined,
      check: typeof check === 'function' ? (check as AnyFunction) : undefined,
      rasterize: rasterize as AnyFunction,
      kind: KINDS_OF.get(rasterize),
      size: this.#sizeOf(n, t![TEXTURE_SIZE]),
      syntaxOnly: t![SYNTAX_ONLY] === true,
    }) as TextureSlot;
  }

  /**
   * A built-in texture's size, read once into a frozen record of two
   * numbers and checked, with the texture's other fields: before the
   * canvas's checks, so its getters (author code) cannot change the canvas
   * between those checks and the hooks.
   */
  #sizeOf(n: string, size: unknown): TextureSlot['size'] {
    if (size === undefined) return undefined;
    const record = size as { width?: unknown; height?: unknown } | null;
    const width = record?.width;
    const height = record?.height;
    if (typeof width !== 'number' || typeof height !== 'number') {
      throw buildError(`texture ${n}: its size must be two numbers`);
    }
    this.#kind.textureSize(n, width, height);
    return Object.freeze({ __proto__: null, width, height }) as {
      width: number;
      height: number;
    };
  }

  /**
   * The checks at creation (SHADER.md, the author code table's creation
   * row): each texture's `check()` with its first source, the texture as
   * `this`. A throw is a waiting source, or a build error for a texture
   * that refuses syntax only; a returned value is a build error, and is
   * observed. Gives the first waiting source.
   */
  #creationChecks(): { name: string; error: unknown } | undefined {
    let waiting: { name: string; error: unknown } | undefined;
    for (const slot of this.#slots) {
      if (!slot.check) continue;
      let r: unknown;
      let threw = false;
      let error: unknown;
      try {
        r = this.#apply(slot.check, slot.texture, [this.#ownValue(slot.name)]);
      } catch (e) {
        threw = true;
        error = e;
      }
      if (threw) {
        if (slot.syntaxOnly) {
          throw buildError(
            `texture ${slot.name}: ${thrownMessage(error)}`,
            error
          );
        }
        waiting ??= { name: slot.name, error };
      } else if (r !== undefined) {
        observe(r);
        throw buildError(
          `texture ${slot.name}: check() returned a value; it must throw or return nothing (an async check()?)`
        );
      }
    }
    return waiting;
  }

  /**
   * The value check for set() and acceptsValue (§5.11.3, Author code). It
   * throws only errors the shader made, whose message is a string it set:
   * a refused value is described by its type, never its string form; a
   * check() that throws is a refusal with the thrown value as cause; one
   * that returns a value is refused, and the value observed.
   */
  check(k: string, v: unknown): void {
    const type = this.#uniformTypes.get(k);
    if (type) {
      uniformValue(k, type, v, shownValue);
      return;
    }
    const slot = this.#slots.find((s) => s.name === k);
    if (!slot) return;
    if (typeof v !== 'string') {
      throw new Error(
        `texture ${k} takes a source string, not ${shownValue(v)}`
      );
    }
    let r: unknown;
    try {
      r = slot.check && this.#apply(slot.check, slot.texture, [v]);
    } catch (e) {
      const refusal = new Error(thrownMessage(e), {
        __proto__: null,
        cause: e,
      } as ErrorOptions);
      this.#authored.add(refusal);
      throw refusal;
    }
    if (r !== undefined) {
      observe(r);
      throw new Error(
        `texture ${k}: check() returned a value; it must throw or return nothing (an async check()?)`
      );
    }
  }

  /** A draw: its record, or undefined on a disposed shader. */
  #draw(): DrawRecord | undefined {
    if (this.#disposed) {
      this.#skipped++;
      return undefined;
    }
    return this.#backend.draw();
  }

  draw(): void {
    const rec = this.#draw();
    if (rec?.primary) throw rec.primary;
  }

  /**
   * An author callback: a throw goes to reportError, and a returned
   * promise is observed, never awaited, so its rejection goes to
   * reportError and the callbacks keep their order (§5.11.3, Author code).
   */
  #callback(fn: (() => unknown) | undefined, fallback?: () => void): void {
    try {
      const r = fn ? fn() : fallback?.();
      if (r !== undefined) Promise.resolve(r).then(undefined, this.#report);
    } catch (e) {
      this.#report(e);
    }
  }

  #stateError(what: string): TempoError {
    return new TempoError('state', `shader.${what}: the shader is disposed`);
  }

  /**
   * set() (§5.11.3, Author code): the values read once, with the disposal
   * check on both sides of the read and after each check(); then every
   * destination checked before the first assignment, and each value
   * defined, never assigned; then the draw, its failure to onError.
   */
  set(values: Record<string, number | string>): void {
    if (this.#disposed) throw this.#stateError('set');
    if (!values || typeof values !== 'object') {
      throw new TempoError('bind', 'shader.set: expected an object of values');
    }
    const entries = Object.entries(values);
    if (this.#disposed) throw this.#stateError('set');
    for (const [k, v] of entries) {
      if (!this.#uniformTypes.has(k) && !this.discrete.has(k)) {
        throw new TempoError('bind', `shader.set: no uniform or texture ${k}`);
      }
      try {
        this.check(k, v);
      } catch (e) {
        // A refusal made from a thrown value has that value as cause.
        const authored = e instanceof Error && this.#authored.has(e);
        const cause = authored
          ? Object.getOwnPropertyDescriptor(e, 'cause')?.value
          : e;
        throw new TempoError(
          'bind',
          `shader.set: ${k}: ${(e as Error).message}`,
          { cause }
        );
      }
      // A check() that disposed: nothing assigned, no other check().
      if (this.#disposed) return;
    }
    // No author code runs from here to the draw.
    const shader = this.#shader;
    for (const [k] of entries) {
      const d = Object.getOwnPropertyDescriptor(shader, k);
      if (
        d
          ? !Object.hasOwn(d, 'value') || d.writable !== true
          : !Object.isExtensible(shader)
      ) {
        throw new TempoError(
          'bind',
          `shader.set: ${k}: the property cannot be written`
        );
      }
    }
    for (const [k, v] of entries) {
      Object.defineProperty(
        shader,
        k,
        Object.getOwnPropertyDescriptor(shader, k)
          ? descriptor({ value: v })
          : descriptor({
              value: v,
              writable: true,
              enumerable: true,
              configurable: true,
            })
      );
    }
    const rec = this.#draw();
    if (rec?.primary && !this.#disposed) {
      const f = rec.primary;
      this.#callback(() => this.#onError(f));
    }
  }

  /**
   * load(): the sources read once, with the disposal check on both sides
   * of the read (the current ones by descriptor); the backend registers
   * the call, then each source's load and rasterising ahead starts, none
   * after a loader that disposed the shader; the backend waits for them,
   * the attempt and the first draw (§5.11.3, load()).
   */
  load(sources?: Record<string, string>): Promise<void> {
    if (this.#disposed) throw this.#stateError('load');
    const read: [string, unknown][] =
      sources === undefined
        ? this.#slots.map((s) => [s.name, this.#ownValue(s.name)])
        : Object.entries(sources);
    if (this.#disposed) throw this.#stateError('load');
    const given: [TextureSlot, string][] = [];
    for (const [n, v] of read) {
      const slot = this.#slots.find((s) => s.name === n);
      if (!slot) throw new TempoError('bind', `shader.load: no texture ${n}`);
      if (typeof v !== 'string') {
        // A current source that is not a string is not loaded; a given one
        // is refused.
        if (sources === undefined) continue;
        throw new TempoError(
          'bind',
          `shader.load: texture ${n}: the source must be a string`
        );
      }
      given.push([slot, v]);
    }
    // The pixels rasterised ahead belong to the last call made.
    const call = ++this.#loadCall;
    for (const m of this.#ahead.values()) m.clear();
    return this.#backend.load(() => {
      const started: Promise<void>[] = [];
      for (const [slot, source] of given) {
        if (this.#disposed) break;
        started.push(this.#loadSource(call, slot, source));
      }
      return started;
    });
  }

  /**
   * A texture's load() and rasterising ahead, per source (§5.11.3, Author
   * code): after each call into author code, the disposal and the call are
   * checked again; the pixels are kept as the backend keeps them, read
   * before that check. The wait on the texture's promise reaches only its
   * record (afterLoad), which dispose() clears.
   */
  #loadSource(call: number, slot: TextureSlot, source: string): Promise<void> {
    if (!slot.load) {
      this.#rasterizeAhead(call, slot, source);
      return Promise.resolve();
    }
    let r: unknown;
    let threw = false;
    try {
      r = this.#apply(slot.load, slot.texture, [source]);
    } catch (e) {
      r = e;
      threw = true;
    }
    const rec = { __proto__: null, go: undefined } as PendingLoad;
    // A load() that disposed the shader has had dispose() clear #pending
    // already: its record gets no go, so the author's promise reaches
    // nothing of the shader.
    if (!this.#disposed) {
      rec.go = (fulfilled) => {
        this.#pending.delete(rec);
        if (fulfilled) this.#rasterizeAhead(call, slot, source);
      };
      this.#pending.add(rec);
    }
    return afterLoad(rec, r, threw);
  }

  /** A source's rasterising ahead, once its load() has fulfilled. */
  #rasterizeAhead(call: number, slot: TextureSlot, source: string): void {
    if (this.#disposed || call !== this.#loadCall) return;
    const ahead = this.#ahead.get(slot.name)!;
    if (ahead.has(source)) return;
    try {
      const pixels = this.#apply(slot.rasterize, slot.texture, [source]);
      this.#count(slot.name);
      const kept = this.#backend.keepAhead(slot, pixels);
      // A load() made inside rasterize() owns the cache now.
      if (this.#disposed || call !== this.#loadCall) return;
      if (kept) ahead.set(source, kept);
    } catch {
      // The draw rasterises again, and fails there.
    }
  }

  /**
   * The test of every source: each current source read by descriptor, and
   * one that is not a string (absent, a getter, another value) is not
   * loaded, whether its texture has a check() or not; then each check()
   * with the texture as `this`; a throw or a returned value (observed) is
   * not loaded; `gone()` after each, so none runs after one that disposed.
   */
  #allLoaded(gone: () => boolean): boolean {
    for (const slot of this.#slots) {
      const v = this.#ownValue(slot.name);
      if (typeof v !== 'string') return false;
      if (!slot.check) continue;
      let ok = true;
      try {
        const r = this.#apply(slot.check, slot.texture, [v]);
        if (r !== undefined) {
          observe(r);
          ok = false;
        }
      } catch {
        ok = false;
      }
      if (gone() || !ok) return false;
    }
    return true;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    // A texture's pending load() reaches nothing of the shader after this.
    for (const rec of this.#pending) rec.go = undefined;
    this.#pending.clear();
    this.#backend.dispose();
    this.#ahead.clear();
  }
}
