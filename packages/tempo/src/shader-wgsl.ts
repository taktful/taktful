import { shownValue, TempoError, thrownMessage } from './errors.ts';
import type { WgslShader, WgslShaderOptions } from './shader.ts';
import { ShaderImpl, type BackendKind } from './shader-core.ts';
import {
  observe,
  RuledShader,
  type DrawRecord,
  type RulesBackend,
  type RulesKind,
  type RulesSetup,
  type ShaderHost,
  type TextureSlot,
} from './shader-rules.ts';
import { uniformValue } from './shader-values.ts';
import {
  checkTextureName,
  LINE_BREAK,
  moduleNames,
  wgslHeader,
  wgslLayout,
  type WgslLayout,
} from './shader-wgsl-decl.ts';

/**
 * The WGSL backend (§5.11.3): a WebGPU device of the shader's own, a
 * pipeline from the author's module and tempo's header, and a texture per
 * `textures` entry. Its GPU errors come after the draw, through error
 * scopes, so each draw has a verdict (`drawVerdict`, §5.3.1) the shader
 * applies in draw order. Importing this module runs nothing: the factory
 * takes the platform functions it uses when it runs (`platform()`), and
 * `load()` gets the device. SHADER.md, "The WGSL backend", has the design
 * and the sketch this follows.
 */

/** WebGPU's default `maxTextureDimension2D`, which the device has. */
const MAX_TEXTURE = 8192;
/** WebGPU's default `maxSampledTexturesPerShaderStage`. */
const MAX_TEXTURES = 16;
/** A deadline, from the push of a set of scopes, and its one grace (§5.11.3). */
const DEADLINE = 10_000;
const GRACE = 1_000;

const KINDS = ['validation', 'out-of-memory', 'internal'] as const;
type Kind = (typeof KINDS)[number];

/** The resolution of an attempt's end, which every wait of `run()` races. */
const ENDED: unique symbol = Symbol('ended');
/** What a deadline's stall names: a draw, the setup, or a texture's slot. */
const DRAW: unique symbol = Symbol('draw');
const SETUP: unique symbol = Symbol('setup');

type Fn = (...args: never[]) => unknown;
type Get = () => unknown;

/**
 * Every platform function and getter the backend calls or reads, taken
 * once when the factory runs (§5.11.3, A read is a call), and called through
 * the `apply` taken with them. A missing one is undefined: a browser with
 * WebGPU has every WebGPU one; `OffscreenCanvas` and an `ImageData`'s
 * `pixelFormat` are tested before use.
 */
interface Platform {
  readonly apply: typeof Reflect.apply;
  readonly gpu: object;
  readonly performance: object;
  readonly now: Fn;
  readonly setTimeout: Fn;
  readonly clearTimeout: Fn;
  readonly queueMicrotask: (cb: () => void) => void;
  readonly reportError: (e: unknown) => void;
  readonly document: object | undefined;
  readonly createElement: Fn | undefined;
  readonly canvasWidth: Get | undefined;
  readonly canvasHeight: Get | undefined;
  readonly canvasSetWidth: Fn | undefined;
  readonly canvasSetHeight: Fn | undefined;
  readonly canvasGetContext: Fn | undefined;
  readonly offscreenWidth: Get | undefined;
  readonly offscreenHeight: Get | undefined;
  readonly offscreenGetContext: Fn | undefined;
  readonly drawImage: Fn | undefined;
  readonly imageWidth: Get | undefined;
  readonly imageHeight: Get | undefined;
  readonly imageData: Get | undefined;
  readonly imageColorSpace: Get | undefined;
  readonly imagePixelFormat: Get | undefined;
  readonly ImageData: (new (...args: never[]) => object) | undefined;
  readonly arrays: Readonly<Record<string, new (data: never) => object>>;
  readonly requestAdapter: Fn;
  readonly preferredFormat: Fn;
  readonly requestDevice: Fn;
  readonly deviceQueue: Get;
  readonly deviceLost: Get;
  readonly createShaderModule: Fn;
  readonly createBindGroupLayout: Fn;
  readonly createPipelineLayout: Fn;
  readonly createRenderPipelineAsync: Fn;
  readonly createBuffer: Fn;
  readonly createSampler: Fn;
  readonly createTexture: Fn;
  readonly createBindGroup: Fn;
  readonly createCommandEncoder: Fn;
  readonly pushErrorScope: Fn;
  readonly popErrorScope: Fn;
  readonly destroyDevice: Fn;
  readonly copyExternalImageToTexture: Fn;
  readonly writeBuffer: Fn;
  readonly submit: Fn;
  readonly createView: Fn;
  readonly destroyTexture: Fn;
  readonly destroyBuffer: Fn | undefined;
  readonly beginRenderPass: Fn;
  readonly finish: Fn;
  readonly setPipeline: Fn;
  readonly setBindGroup: Fn;
  readonly draw: Fn;
  readonly end: Fn;
  readonly configure: Fn;
  readonly unconfigure: Fn;
  readonly getConfiguration: Fn | undefined;
  readonly getCurrentTexture: Fn;
  readonly getCompilationInfo: Fn;
  readonly compilationMessages: Get;
  readonly messageType: Get;
  readonly messageLine: Get;
  readonly messagePos: Get;
  readonly messageText: Get;
  readonly gpuErrorMessage: Get | undefined;
  readonly domMessage: Get | undefined;
  readonly textureUsage: number;
  readonly bufferUsage: number;
}

/** A property's descriptor, found up the prototype chain. */
function descriptorOf(
  proto: object | null | undefined,
  key: PropertyKey
): PropertyDescriptor | undefined {
  for (let p = proto; p; p = Object.getPrototypeOf(p) as object | null) {
    const d = Object.getOwnPropertyDescriptor(p, key);
    if (d) return d;
  }
  return undefined;
}

const G = globalThis as unknown as Record<string, unknown>;
const protoOf = (name: string) =>
  (G[name] as { prototype?: object } | undefined)?.prototype;
const getterOf = (name: string, key: string) =>
  descriptorOf(protoOf(name), key)?.get as Get | undefined;
const methodOf = (name: string, key: string) => {
  const v: unknown = descriptorOf(protoOf(name), key)?.value;
  return typeof v === 'function' ? (v as Fn) : undefined;
};

/**
 * Takes the platform (§5.11.3, A read is a call): `Reflect.apply` first,
 * then `navigator.gpu` through its own getter, found up from `navigator`
 * itself; with none it throws 'build' and takes nothing more. Then every
 * function, getter and value the backend uses, as they are now.
 */
function platform(): Platform {
  const apply = Reflect.apply;
  const nav = G.navigator as object | undefined;
  const gpuDesc = descriptorOf(nav, 'gpu');
  let gpu: unknown;
  if (gpuDesc?.get) gpu = apply(gpuDesc.get, nav, []);
  else if (gpuDesc) gpu = gpuDesc.value;
  if (!gpu || typeof gpu !== 'object') {
    throw new TempoError(
      'build',
      G.isSecureContext === false
        ? 'shader: the page has no navigator.gpu: WebGPU needs a secure context (https:, localhost or file:), and this page is not one'
        : 'shader: the page has no navigator.gpu: this browser has no WebGPU'
    );
  }
  const need = (name: string, key: string): Fn => {
    const f = methodOf(name, key);
    if (!f)
      throw new TempoError('build', `shader: WebGPU has no ${name}.${key}`);
    return f;
  };
  const needGet = (name: string, key: string): Get => {
    const f = getterOf(name, key);
    if (!f)
      throw new TempoError('build', `shader: WebGPU has no ${name}.${key}`);
    return f;
  };
  // The usage flags, copied: a texture's COPY_DST (2) is not a buffer's (8).
  const flags = (name: string) => {
    const ns = G[name] as Record<string, number>;
    return Object.freeze({
      __proto__: null,
      COPY_DST: ns.COPY_DST,
      TEXTURE_BINDING: ns.TEXTURE_BINDING,
      RENDER_ATTACHMENT: ns.RENDER_ATTACHMENT,
      UNIFORM: ns.UNIFORM,
    }) as unknown as Record<string, number>;
  };
  const tu = flags('GPUTextureUsage');
  const bu = flags('GPUBufferUsage');
  const perf = G.performance as { now: Fn };
  const arrays = Object.create(null) as Record<
    string,
    new (d: never) => object
  >;
  if (typeof G.Uint8ClampedArray === 'function') {
    arrays['rgba-unorm8'] = G.Uint8ClampedArray as never;
  }
  if (typeof G.Float16Array === 'function') {
    arrays['rgba-float16'] = G.Float16Array as never;
  }
  const doc = G.document as object | undefined;
  return Object.freeze({
    __proto__: null,
    apply,
    gpu,
    performance: perf,
    now: perf.now,
    setTimeout: G.setTimeout as Fn,
    clearTimeout: G.clearTimeout as Fn,
    queueMicrotask: G.queueMicrotask as (cb: () => void) => void,
    reportError:
      typeof G.reportError === 'function'
        ? (G.reportError as (e: unknown) => void)
        : (e: unknown) => console.error(e),
    document: doc,
    createElement: methodOf('Document', 'createElement'),
    canvasWidth: getterOf('HTMLCanvasElement', 'width'),
    canvasHeight: getterOf('HTMLCanvasElement', 'height'),
    canvasSetWidth: descriptorOf(protoOf('HTMLCanvasElement'), 'width')?.set as
      Fn | undefined,
    canvasSetHeight: descriptorOf(protoOf('HTMLCanvasElement'), 'height')
      ?.set as Fn | undefined,
    canvasGetContext: methodOf('HTMLCanvasElement', 'getContext'),
    offscreenWidth: getterOf('OffscreenCanvas', 'width'),
    offscreenHeight: getterOf('OffscreenCanvas', 'height'),
    offscreenGetContext: methodOf('OffscreenCanvas', 'getContext'),
    drawImage: methodOf('CanvasRenderingContext2D', 'drawImage'),
    imageWidth: getterOf('ImageData', 'width'),
    imageHeight: getterOf('ImageData', 'height'),
    imageData: getterOf('ImageData', 'data'),
    imageColorSpace: getterOf('ImageData', 'colorSpace'),
    imagePixelFormat: getterOf('ImageData', 'pixelFormat'),
    ImageData: G.ImageData as never,
    arrays: Object.freeze(arrays),
    requestAdapter: need('GPU', 'requestAdapter'),
    preferredFormat: need('GPU', 'getPreferredCanvasFormat'),
    requestDevice: need('GPUAdapter', 'requestDevice'),
    deviceQueue: needGet('GPUDevice', 'queue'),
    deviceLost: needGet('GPUDevice', 'lost'),
    createShaderModule: need('GPUDevice', 'createShaderModule'),
    createBindGroupLayout: need('GPUDevice', 'createBindGroupLayout'),
    createPipelineLayout: need('GPUDevice', 'createPipelineLayout'),
    createRenderPipelineAsync: need('GPUDevice', 'createRenderPipelineAsync'),
    createBuffer: need('GPUDevice', 'createBuffer'),
    createSampler: need('GPUDevice', 'createSampler'),
    createTexture: need('GPUDevice', 'createTexture'),
    createBindGroup: need('GPUDevice', 'createBindGroup'),
    createCommandEncoder: need('GPUDevice', 'createCommandEncoder'),
    pushErrorScope: need('GPUDevice', 'pushErrorScope'),
    popErrorScope: need('GPUDevice', 'popErrorScope'),
    destroyDevice: need('GPUDevice', 'destroy'),
    copyExternalImageToTexture: need('GPUQueue', 'copyExternalImageToTexture'),
    writeBuffer: need('GPUQueue', 'writeBuffer'),
    submit: need('GPUQueue', 'submit'),
    createView: need('GPUTexture', 'createView'),
    destroyTexture: need('GPUTexture', 'destroy'),
    destroyBuffer: methodOf('GPUBuffer', 'destroy'),
    beginRenderPass: need('GPUCommandEncoder', 'beginRenderPass'),
    finish: need('GPUCommandEncoder', 'finish'),
    setPipeline: need('GPURenderPassEncoder', 'setPipeline'),
    setBindGroup: need('GPURenderPassEncoder', 'setBindGroup'),
    draw: need('GPURenderPassEncoder', 'draw'),
    end: need('GPURenderPassEncoder', 'end'),
    configure: need('GPUCanvasContext', 'configure'),
    unconfigure: need('GPUCanvasContext', 'unconfigure'),
    getConfiguration: methodOf('GPUCanvasContext', 'getConfiguration'),
    getCurrentTexture: need('GPUCanvasContext', 'getCurrentTexture'),
    getCompilationInfo: need('GPUShaderModule', 'getCompilationInfo'),
    compilationMessages: needGet('GPUCompilationInfo', 'messages'),
    messageType: needGet('GPUCompilationMessage', 'type'),
    messageLine: needGet('GPUCompilationMessage', 'lineNum'),
    messagePos: needGet('GPUCompilationMessage', 'linePos'),
    messageText: needGet('GPUCompilationMessage', 'message'),
    gpuErrorMessage: getterOf('GPUError', 'message'),
    // A GPUPipelineError's message and an OperationError's live on
    // DOMException.prototype in Chromium.
    domMessage: getterOf('DOMException', 'message'),
    textureUsage: tu.TEXTURE_BINDING! | tu.COPY_DST! | tu.RENDER_ATTACHMENT!,
    bufferUsage: bu.UNIFORM! | bu.COPY_DST!,
  }) as unknown as Platform;
}

/** A promise's outcome as a null-prototype record, so resolving reads no then. */
type Joined<T> = { __proto__: null; values: T[] };

/**
 * `Promise.all`'s outcome as a null-prototype record, so resolving it reads
 * no `then` through `Array.prototype` (§5.11.3, No internal promise reads a
 * then); it rejects with the first rejection. Given `until`, it resolves
 * with `ENDED` once that does, dropping the outcomes it holds and any that
 * come after: nothing an ended attempt made stays reachable through it.
 */
function join<T>(ps: Promise<T>[]): Promise<Joined<T>>;
function join<T>(
  ps: Promise<T>[],
  until: Promise<typeof ENDED>
): Promise<Joined<T> | typeof ENDED>;
function join<T>(
  ps: Promise<T>[],
  until?: Promise<typeof ENDED>
): Promise<Joined<T> | typeof ENDED> {
  // The state in one record, and no closure over `ps`: once ended, the
  // pending reactions reach nothing the promises gave.
  let resolve!: (v: Joined<T> | typeof ENDED) => void;
  let reject!: (e: unknown) => void;
  const out = new Promise<Joined<T> | typeof ENDED>((y, n) => {
    resolve = y;
    reject = n;
  });
  const st = { __proto__: null, values: [] as T[] | undefined, n: ps.length };
  if (!st.n) {
    resolve({ __proto__: null, values: [] });
    return out;
  }
  until?.then(() => {
    st.values = undefined;
    resolve(ENDED);
  });
  for (let i = 0; i < ps.length; i++) {
    ps[i]!.then((v) => {
      if (!st.values) return;
      st.values[i] = v;
      if (--st.n === 0) resolve({ __proto__: null, values: st.values });
    }, reject);
  }
  return out;
}

const noop = () => {};

/** An end signal: a promise and its resolver, made where they close over nothing. */
function endSignal(): {
  until: Promise<typeof ENDED>;
  end: (v: typeof ENDED) => void;
} {
  let end!: (v: typeof ENDED) => void;
  const until = new Promise<typeof ENDED>((r) => (end = r));
  return { __proto__: null, until, end } as {
    until: Promise<typeof ENDED>;
    end: (v: typeof ENDED) => void;
  };
}

/** Takes an end signal out of its set; closes over the set and the end alone. */
const leaveSet =
  (set: Set<(v: typeof ENDED) => void>, end: (v: typeof ENDED) => void) =>
  (): void =>
    void set.delete(end);

/** A source's load() outcome as a record; at module scope, so it closes over nothing. */
type SourceOutcome = { __proto__: null; e: unknown } | null;
const sourceLoaded = (): SourceOutcome => null;
const sourceFailed = (e: unknown): SourceOutcome =>
  ({ __proto__: null, e }) as SourceOutcome;

/** A value in a null-prototype record; at module scope, so it closes over nothing. */
const box = <T>(x: T) => ({ __proto__: null, x }) as { __proto__: null; x: T };

/** The pipeline's outcome as a record; at module scope, so it closes over nothing. */
const pipelineMade = (p: object) =>
  ({ __proto__: null, p }) as { __proto__: null; p?: object; e?: unknown };
const pipelineRefused = (e: unknown) =>
  ({ __proto__: null, e }) as { __proto__: null; p?: object; e?: unknown };

type Dict = Record<string, unknown>;
const ITERATOR: typeof Symbol.iterator = Symbol.iterator;

/**
 * A dictionary the backend passes to WebGPU or to a canvas (§5.11.3, A
 * read is a call): WebIDL reads every member of a dictionary through its
 * prototype chain, so each has none, nested ones included, and nothing a
 * page puts on Object.prototype is read as a member (an inherited
 * `origin` getter that calls set() in the middle of a copy).
 */
function dict(d: Dict): Dict {
  return { __proto__: null, ...d } as Dict;
}

/**
 * A sequence the backend passes to WebGPU: WebIDL reads it through its
 * `Symbol.iterator`, so it is a null-prototype iterable with an iterator of
 * its own, whose steps have no prototype either. What it guarantees:
 * WebIDL's read of the sequence touches nothing inherited, nothing a page
 * puts on Object.prototype, Array.prototype or the array iterator's
 * prototype. Building it is the language's own machinery: a call
 * `seq(...entries)` spreads through %ArrayIteratorPrototype%.next, which
 * is trusted as the spread itself is.
 */
function seq(...items: unknown[]): Iterable<unknown> {
  const s = { __proto__: null } as unknown as Record<symbol, unknown>;
  s[ITERATOR] = () => {
    let i = 0;
    return dict({
      next: () =>
        i < items.length
          ? dict({ done: false, value: items[i++] })
          : dict({ done: true, value: undefined }),
    });
  };
  return s as unknown as Iterable<unknown>;
}

/** A draw's record (SHADER.md, the sketch's `draw()`). */
interface Rec extends DrawRecord {
  readonly seq: number;
  readonly gen: number;
  readonly deps: Promise<TempoError | null>[];
  /** Its outcome once applied or known: a failure, or null for none. */
  result: TempoError | null | undefined;
  primary: TempoError | undefined;
  /** It drew nothing: a dispose() or another draw came in its rasteriser. */
  stopped: boolean;
  /** The first failure one of its outcomes gave, as it arrived. */
  seen: TempoError | undefined;
  settled: boolean;
  resolve: (f: TempoError | undefined) => void;
  verdict: Promise<TempoError | undefined>;
}

/** A texture, its view and their allocation's outcome, installed whole. */
interface Alloc {
  readonly gen: number;
  readonly tex: object;
  readonly view: object;
  readonly width: number;
  readonly height: number;
  outcome: Promise<TempoError | null> | undefined;
  confirmed: boolean;
}

/** A copy of a source into an allocation's texture. */
interface Upload {
  readonly alloc: Alloc;
  readonly src: string;
  readonly outcome: Promise<TempoError | null>;
  confirmed: boolean;
}

/** A texture slot's GPU state. */
interface Slot {
  readonly name: string;
  readonly core: TextureSlot;
  readonly binding: number;
  alloc: Alloc | undefined;
  upload: Upload | undefined;
}

/** Pixels read by brand, never through the value's own properties. */
interface Px {
  readonly source: object;
  readonly width: number;
  readonly height: number;
  /** A custom canvas, which the draw checks is 2D; undefined otherwise. */
  readonly canvas: object | undefined;
  readonly getContext: Fn | undefined;
  readonly image: boolean;
}

/**
 * What a pending browser call's reaction reaches of the shader: the backend
 * and the attempt, both cleared when the attempt ends (§5.11.3, An ended
 * attempt holds nothing). A held adapter, device, compilation or set of
 * pops then reaches nothing of the shader's, its canvas included.
 */
interface Link {
  b: WgslBackend | undefined;
  att: Attempt | undefined;
}

/** A link already cleared: a generation with no attempt. */
const DEAD: Link = Object.freeze({
  __proto__: null,
  b: undefined,
  att: undefined,
}) as Link;

/** One attempt to get ready: load()'s, or a restore's. */
interface Attempt {
  readonly gen: number;
  /** The link its pending browser calls reach the backend through. */
  readonly link: Link;
  readonly kind: 'load' | 'restore';
  readonly restarted: boolean;
  ended: boolean;
  ready: boolean;
  wake: (v: typeof ENDED) => void;
  ended$: Promise<typeof ENDED>;
  device: object | undefined;
  queue: object | undefined;
  info: { __proto__: null; lines?: string[]; e?: unknown } | undefined;
  pipeline: object | undefined;
  bgl: object | undefined;
  buffer: object | undefined;
  sampler: object | undefined;
  drawRec: Rec | undefined;
}

/** The bind group a draw made, and the allocations whose views it holds. */
interface BindGroup {
  readonly group: object;
  readonly allocs: Alloc[];
}

/** A pending deadline (§5.11.3, Deadlines). */
interface Deadline {
  readonly gen: number;
  due: number;
  graced: boolean;
  readonly resolve: (v: TempoError | null | typeof ENDED) => void;
  /**
   * What the scopes were for: a draw, the setup, or a texture by its name.
   * Only the name, never the slot: a pending pop's reaction keeps the
   * entry, and a slot reaches the texture, its rasteriser and whatever that
   * holds (the caller's canvas) after the attempt has ended.
   */
  readonly what: typeof DRAW | typeof SETUP | string;
}

/**
 * A load() call waiting on the attempt and the first draw. The reaction on
 * its sources reaches it while a texture's load() is pending, so dispose()
 * clears it: its error, its draw and its resolvers, which keep the call's
 * promise and so its rejection.
 */
interface PendingLoad {
  error: unknown;
  hasError: boolean;
  sourcesDone: boolean;
  joined: Rec | undefined;
  resolve: () => void;
  reject: (e: unknown) => void;
}

/** The checked WGSL options. */
interface WgslState {
  fragment: string;
  width: number;
  height: number;
  layout: WgslLayout | undefined;
}

/**
 * The backend (SHADER.md's sketch, split where stage A's interface puts
 * the line): the shared shader reads the options, checks values, runs
 * `set()` and `load()`'s source loading; this keeps the device, the
 * attempts, the draws and their verdicts, the failures, and the deadlines.
 */
export class WgslBackend implements RulesBackend {
  readonly #P: Platform;
  readonly #ctx: object;
  readonly #host: ShaderHost;
  readonly #code: string;
  /**
   * The author's lines, counted by WGSL's line breaks, as the compiler
   * counts them, in the assembled source's prefix: a trailing lone CR and
   * the header's newline are one CR LF, one break.
   */
  readonly #authorLines: number;
  readonly #layout: WgslLayout | undefined;
  readonly #slots: Slot[];
  #gen = 0;
  #seq = 0;
  #queue: Rec[] = [];
  #last: Rec | undefined;
  /** Every failure this backend made, and its identity (kind and message). */
  readonly #own = new WeakSet<object>();
  /** Devices destroyed, so none is destroyed twice. */
  readonly #destroyed = new WeakSet<object>();
  readonly #keys = new WeakMap<object, string>();
  readonly #stalls = new WeakSet<object>();
  /** The late failures reported, each object once (§5.11.1, Late errors). */
  readonly #reported = new WeakSet<object>();
  #failed: { __proto__: null; failure: TempoError; seq: number } | null = null;
  #waiting: TempoError | null;
  #lostFailure: TempoError | undefined;
  #attempt: Attempt | undefined;
  #device: object | undefined;
  #gpuQueue: object | undefined;
  #pipeline: object | undefined;
  #bgl: object | undefined;
  #buffer: object | undefined;
  #sampler: object | undefined;
  #bindGroup: BindGroup | undefined;
  /** Ready once: a later loss does not make it unready (§5.11.1). */
  #ready = false;
  #disposed = false;
  readonly #beforeFirstDraw: Promise<TempoError | undefined>;
  #disposedVerdict: Promise<undefined> | undefined;
  /** load()'s attempt has settled: ready, or a build error. */
  #settled = false;
  #buildError: TempoError | undefined;
  #firstDraw: Rec | undefined;
  readonly #loads = new Set<PendingLoad>();
  /**
   * What the reaction on load()'s sources reaches of the backend: cleared
   * by dispose(), so a texture's load() pending after it keeps nothing.
   */
  readonly #loadLink: { b: WgslBackend | undefined } = {
    __proto__: null,
    b: this,
  } as { b: WgslBackend | undefined };
  /**
   * One end signal per load() whose sources are still pending, resolved by
   * dispose(): that join then drops the outcomes it holds (a rejection's
   * stack keeps its frames' receivers, the shader among them) and any that
   * come after. A join that completes takes its own out, so nothing of a
   * completed load() stays reachable through the shader.
   */
  readonly #loadEnds = new Set<(v: typeof ENDED) => void>();
  readonly #deadlines = new Set<Deadline>();
  #timer: unknown;

  constructor(P: Platform, ctx: object, state: WgslState, setup: RulesSetup) {
    this.#P = P;
    this.#ctx = ctx;
    this.#host = setup.host;
    this.#layout = state.layout;
    this.#slots = setup.slots.map((core, i) => ({
      __proto__: null,
      name: core.name,
      core,
      binding: i + 2,
      alloc: undefined,
      upload: undefined,
    }));
    this.#authorLines = `${state.fragment}\n`.split(LINE_BREAK).length - 1;
    this.#code = `${state.fragment}\n${wgslHeader(
      !!state.layout,
      setup.slots.map((s) => s.name),
      state.width,
      state.height
    )}`;
    const w = setup.waiting;
    this.#waiting = this.#mine(
      w
        ? new TempoError('draw', w.message, { cause: w.cause })
        : new TempoError(
            'draw',
            'shader: waiting for load(), which gets the WebGPU device'
          ),
      'waiting'
    );
    this.#beforeFirstDraw = Object.freeze(Promise.resolve(this.#waiting));
  }

  // ---- what the shared shader reads -------------------------------------

  get failure(): TempoError | undefined {
    if (this.#disposed) return undefined;
    return (
      this.#lostFailure ?? this.#failed?.failure ?? this.#waiting ?? undefined
    );
  }

  verdict(): Promise<TempoError | undefined> {
    if (this.#disposed) return this.#disposedVerdict!;
    return this.#last ? this.#last.verdict : this.#beforeFirstDraw;
  }

  #apply<R = unknown>(f: Fn | Get, self: unknown, args: unknown[] = []): R {
    return this.#P.apply(f as Fn, self, args) as R;
  }

  // ---- failures ----------------------------------------------------------

  /**
   * Every failure the backend makes goes through here: it is the backend's
   * own (a WeakSet), its identity is kept in a WeakMap, never on it, and it
   * gets an own `then`, undefined and fixed, before anything sees it.
   */
  #mine<E extends TempoError>(f: E, key: string): E {
    this.#own.add(f);
    this.#keys.set(f, key);
    Object.defineProperty(f, 'then', {
      __proto__: null,
      value: undefined,
    } as PropertyDescriptor);
    return f;
  }

  /**
   * A thrown value as a failure: the backend's own as it is; anything else,
   * another shader's TempoError included, read once for its message and
   * name, wrapped with it as cause.
   */
  #make(e: unknown): TempoError {
    if (this.#own.has(e as object)) return e as TempoError;
    const message = thrownMessage(e);
    let name: string;
    try {
      name = e instanceof Error ? String(e.name) : typeof e;
    } catch {
      name = typeof e;
    }
    return this.#mine(
      new TempoError('draw', `shader: ${message.replace(/^shader: /, '')}`, {
        cause: e,
      }),
      `${name}\0${message}`
    );
  }

  #build(message: string, cause?: unknown): TempoError {
    return this.#mine(
      new TempoError(
        'build',
        message,
        cause === undefined ? undefined : { cause }
      ),
      `build\0${message}`
    );
  }

  /** A build error as it is, or one made from the thrown value. */
  #asBuild(e: unknown): TempoError {
    if (this.#own.has(e as object) && (e as TempoError).code === 'build') {
      return e as TempoError;
    }
    return this.#build(
      `shader: ${thrownMessage(e).replace(/^shader: /, '')}`,
      e
    );
  }

  /**
   * Records a failed draw's failure: the waiting and the lost failures as
   * they are; one with the standing failure's identity keeps that object.
   */
  #record(f: TempoError, seq: number): TempoError {
    if (f === this.#waiting || f === this.#lostFailure) return f;
    const s = this.#failed;
    if (s && this.#keys.get(s.failure) === this.#keys.get(f)) {
      if (seq > s.seq) s.seq = seq;
      return s.failure;
    }
    this.#failed = { __proto__: null, failure: f, seq };
    return f;
  }

  #stallOf(what: Deadline['what']): TempoError {
    const message =
      what === DRAW
        ? 'shader: the GPU gave no outcome for a draw within 10 s'
        : what === SETUP
          ? 'shader: the GPU gave no outcome for the setup within 10 s'
          : `shader: the GPU gave no outcome for texture "${what}" within 10 s`;
    const f = this.#mine(new TempoError('draw', message), `stall\0${message}`);
    this.#stalls.add(f);
    return f;
  }

  /** A GPU error's failure, its kind from the scope. */
  #gpuError(kind: Kind, err: object): TempoError {
    let message: string;
    try {
      message = String(this.#apply(this.#P.gpuErrorMessage!, err));
    } catch {
      message = thrownMessage(err);
    }
    return this.#mine(
      new TempoError('draw', `shader: GPU ${kind} error: ${message}`, {
        cause: err,
      }),
      `${kind}\0${message}`
    );
  }

  /** A DOMException's message by its captured getter, else the thrown value's. */
  #domMessage(e: unknown): string {
    try {
      return String(this.#apply(this.#P.domMessage!, e));
    } catch {
      return thrownMessage(e);
    }
  }

  // ---- scopes and deadlines ---------------------------------------------

  /**
   * The three pops on `d`, mapped so the promise never rejects: the first
   * error with its scope's kind, a rejection as a failure, or null.
   */
  #popAll(d: object, link: Link): Promise<TempoError | null> {
    const pops: Promise<unknown>[] = [];
    for (let i = 0; i < KINDS.length; i++) {
      try {
        pops.push(this.#apply<Promise<unknown>>(this.#P.popErrorScope, d));
      } catch (e) {
        pops.push(Promise.reject(e));
      }
    }
    return WgslBackend.#popped(join(pops), link);
  }

  /**
   * The pops' outcome, mapped through the link alone: held pops reach
   * nothing of the shader once its generation ends, and then give null
   * (an ended generation's outcomes are ignored).
   */
  static #popped(
    pops: Promise<Joined<unknown>>,
    link: Link
  ): Promise<TempoError | null> {
    // Popped innermost first: internal, out-of-memory, validation.
    return pops.then(
      ({ values }) => {
        const b = link.b;
        if (!b) return null;
        for (let k = 0; k < KINDS.length; k++) {
          const err = values[KINDS.length - 1 - k];
          if (err) return b.#gpuError(KINDS[k]!, err as object);
        }
        return null;
      },
      (r: unknown) => {
        const b = link.b;
        if (!b) return null;
        const message = b.#domMessage(r);
        return b.#mine(
          new TempoError(
            'draw',
            `shader: popErrorScope() rejected: ${message}`,
            {
              cause: r,
            }
          ),
          `pop\0${message}`
        );
      }
    );
  }

  /**
   * Every set of scopes: pushed on the device the caller names, the calls
   * made, popped on it in a finally, always. The outcome is bounded by a
   * deadline and given to `keep` only when the calls returned and the
   * caller keeps it; else the pops are drained.
   */
  #scoped(
    d: object,
    gen: number,
    body: () => void,
    keep: ((p: Promise<TempoError | null>) => void) | undefined,
    what: Deadline['what']
  ): void {
    const t0 = this.#now();
    const link = this.#linkOf(gen);
    for (const k of KINDS) this.#apply(this.#P.pushErrorScope, d, [k]);
    let ok = false;
    try {
      body();
      ok = true;
    } finally {
      const pops = this.#popAll(d, link);
      if (ok && keep) keep(this.#bounded(pops, gen, t0, what, link));
      else pops.then(noop);
    }
  }

  /** The link of a generation's attempt while it lasts; else one already cleared. */
  #linkOf(gen: number): Link {
    const att = this.#attempt;
    return att && att.gen === gen ? att.link : DEAD;
  }

  #now(): number {
    return this.#apply<number>(this.#P.now, this.#P.performance);
  }

  /** An outcome, or a stall failure at the second timer run past its deadline. */
  #bounded(
    p: Promise<TempoError | null>,
    gen: number,
    t0: number,
    what: Deadline['what'],
    link: Link
  ): Promise<TempoError | null> {
    // An ended generation's outcome is ignored, and has no deadline.
    if (!link.b) return Promise.resolve(null);
    let r!: (v: TempoError | null) => void;
    const out = new Promise<TempoError | null>((x) => (r = x));
    // An ended attempt's entry resolves with null: run() races the end
    // itself, and a draw of it is settled already.
    const e = {
      __proto__: null,
      gen,
      due: t0 + DEADLINE,
      graced: false,
      resolve: (v: TempoError | null | typeof ENDED) =>
        r(v === ENDED ? null : v),
      what,
    } as Deadline;
    this.#deadlines.add(e);
    this.#arm();
    WgslBackend.#settleDeadline(p, e, link);
    return out;
  }

  /**
   * Gives a deadline its outcome when the pops settle, through the link
   * alone: the end resolved the entry, and held pops reach nothing after.
   */
  static #settleDeadline(
    p: Promise<TempoError | null>,
    e: Deadline,
    link: Link
  ): void {
    p.then((v) => {
      const b = link.b;
      if (!b || !b.#deadlines.delete(e)) return;
      b.#disarmIfIdle();
      e.resolve(v);
    });
  }

  #arm(): void {
    if (this.#timer !== undefined || !this.#deadlines.size) return;
    let due = Infinity;
    for (const e of this.#deadlines) due = Math.min(due, e.due);
    this.#timer = this.#apply(this.#P.setTimeout, G, [
      () => this.#fire(),
      Math.max(0, due - this.#now()),
    ]);
  }

  #disarmIfIdle(): void {
    if (this.#deadlines.size || this.#timer === undefined) return;
    this.#apply(this.#P.clearTimeout, G, [this.#timer]);
    this.#timer = undefined;
  }

  /** One grace per outcome: a new deadline 1 s after the run that finds it overdue. */
  #fire(): void {
    this.#timer = undefined;
    const now = this.#now();
    for (const e of [...this.#deadlines]) {
      if (e.due > now) continue;
      if (!e.graced) {
        e.graced = true;
        e.due = now + GRACE;
        continue;
      }
      this.#deadlines.delete(e);
      e.resolve(this.#stallOf(e.what));
    }
    this.#arm();
  }

  /** Resolves every entry of a generation with `v`. */
  #endDeadlines(gen: number, v: TempoError | typeof ENDED): void {
    for (const e of [...this.#deadlines]) {
      if (e.gen !== gen) continue;
      this.#deadlines.delete(e);
      e.resolve(v);
    }
    this.#disarmIfIdle();
  }

  // ---- drawing -----------------------------------------------------------

  /** Pixels by brand (§5.11.3, A read is a call), or undefined. */
  #pixelsOf(p: unknown, slot: Slot): Px | undefined {
    if (p === null || typeof p !== 'object') return undefined;
    const P = this.#P;
    const size = (w: Get | undefined, h: Get | undefined) => {
      if (!w || !h) return undefined;
      try {
        const width = this.#apply<unknown>(w, p);
        const height = this.#apply<unknown>(h, p);
        if (typeof width === 'number' && typeof height === 'number') {
          return [width, height] as const;
        }
      } catch {
        // not this brand
      }
      return undefined;
    };
    const image = size(P.imageWidth, P.imageHeight);
    if (image) {
      return {
        source: p,
        width: image[0],
        height: image[1],
        canvas: undefined,
        getContext: undefined,
        image: true,
      };
    }
    for (const [w, h, getContext] of [
      [P.canvasWidth, P.canvasHeight, P.canvasGetContext],
      [P.offscreenWidth, P.offscreenHeight, P.offscreenGetContext],
    ] as const) {
      const s = size(w, h);
      if (s) {
        return {
          source: p,
          width: s[0],
          height: s[1],
          // A built-in's canvas is the backend's own 2D canvas.
          canvas: slot.core.kind ? undefined : p,
          getContext,
          image: false,
        };
      }
    }
    return undefined;
  }

  /** What rasterising ahead keeps for a source (§5.11.3, Rasterising ahead). */
  keepAhead(core: TextureSlot, pixels: unknown): unknown {
    const slot = this.#slots.find((s) => s.core === core)!;
    const px = this.#pixelsOf(pixels, slot);
    if (!px) {
      observe(pixels);
      return undefined;
    }
    if (px.canvas) return undefined; // a custom canvas is never kept
    if (core.kind === 'kept') return px;
    if (px.image) return this.#keepImage(px);
    return this.#copyCanvas(px);
  }

  /** An ImageData's copy, its array by its pixel format; another format is not kept. */
  #keepImage(px: Px): Px | undefined {
    const P = this.#P;
    if (!P.ImageData || !P.imageData) return undefined;
    const data = this.#apply<object>(P.imageData, px.source);
    const format = P.imagePixelFormat
      ? String(this.#apply(P.imagePixelFormat, px.source))
      : 'rgba-unorm8';
    const A = P.arrays[format];
    if (!A) return undefined;
    const settings = dict({ pixelFormat: format });
    if (P.imageColorSpace) {
      settings.colorSpace = this.#apply(P.imageColorSpace, px.source);
    }
    const source = new P.ImageData(
      new A(data as never) as never,
      px.width as never,
      px.height as never,
      settings as never
    );
    return { ...px, source };
  }

  /** A scratch built-in's canvas, copied into a 2D sRGB canvas the backend makes. */
  #copyCanvas(px: Px): Px | undefined {
    const P = this.#P;
    if (!P.createElement || !P.canvasGetContext || !P.drawImage) {
      return undefined;
    }
    const c = this.#apply<object>(P.createElement, P.document, ['canvas']);
    this.#apply(P.canvasSetWidth!, c, [px.width]);
    this.#apply(P.canvasSetHeight!, c, [px.height]);
    const c2 = this.#apply<object | null>(P.canvasGetContext, c, [
      '2d',
      dict({ willReadFrequently: true, colorSpace: 'srgb' }),
    ]);
    if (!c2) return undefined;
    this.#apply(P.drawImage, c2, [px.source, 0, 0]);
    return { ...px, source: c, canvas: undefined };
  }

  /** A draw's own values, the uniform buffer's bytes; throws for a bad value. */
  #bytes(vals: Record<string, unknown>): Uint8Array {
    const layout = this.#layout!;
    const buf = new ArrayBuffer(layout.size);
    const view = new DataView(buf);
    for (const f of layout.fields) {
      const v = uniformValue(f.name, f.type, vals[f.name], shownValue);
      if (typeof v === 'number') {
        if (f.type === 'float') view.setFloat32(f.offset, v, true);
        else if (f.type === 'int') view.setInt32(f.offset, v, true);
        else view.setUint32(f.offset, v, true);
      } else {
        v.forEach((x, i) => view.setFloat32(f.offset + 4 * i, x, true));
      }
    }
    return new Uint8Array(buf);
  }

  #newRec(seq: number, gen: number): Rec {
    let resolve!: (f: TempoError | undefined) => void;
    const verdict = Object.freeze(
      new Promise<TempoError | undefined>((r) => (resolve = r))
    );
    const rec: Rec = {
      __proto__: null,
      seq,
      gen,
      deps: [],
      result: undefined,
      primary: undefined,
      stopped: false,
      seen: undefined,
      settled: false,
      resolve: (f) => {
        if (rec.settled) return;
        rec.settled = true;
        resolve(f);
      },
      verdict,
    } as Rec;
    return rec;
  }

  /**
   * A draw (§5.11.3, Drawing): its record, which every caller captures.
   * A throw is its outcome at once; otherwise it settles once its pops and
   * the outcomes it depends on are in, and is applied in draw order.
   */
  draw(): Rec | undefined {
    if (this.#disposed) {
      this.#host.skipped();
      return undefined;
    }
    const P = this.#P;
    // The values, read once, first, by descriptor: no author code.
    const vals = this.#host.values();
    const d = this.#device;
    const gen = this.#gen;
    const seq = ++this.#seq;
    const rec = this.#newRec(seq, gen);
    this.#queue.push(rec);
    this.#last = rec;
    const dep = (p: Promise<TempoError | null>) => {
      rec.deps.push(p);
      p.then((e) => {
        if (e && !rec.seen) rec.seen = e;
      });
    };
    let stopped = false;
    try {
      // Step 1.
      if (this.#lostFailure) throw this.#lostFailure;
      if (!this.#ready || !d) throw this.#waiting ?? this.#lostFailure;
      // Step 2.
      for (const slot of this.#slots) {
        const src = vals[slot.name];
        const up = slot.upload;
        if (up && up.src === src && up.alloc === slot.alloc) {
          if (!up.alloc.confirmed) dep(up.alloc.outcome!);
          if (!up.confirmed) dep(up.outcome);
          continue;
        }
        slot.upload = undefined;
        if (typeof src !== 'string') {
          throw new Error(
            `shader: texture ${slot.name}: the source must be a string`
          );
        }
        let px = this.#host.takeAhead(slot.name, src) as Px | undefined;
        if (!px) {
          const pixels = this.#apply(slot.core.rasterize, slot.core.texture, [
            src,
          ]); // author code
          this.#host.rasterized(slot.name);
          px = this.#pixelsOf(pixels, slot);
          if (!px) {
            observe(pixels);
            if (!this.#disposed && this.#gen === gen && this.#seq === seq) {
              throw new Error(
                `shader: texture ${slot.name}: rasterize() must return a canvas, an OffscreenCanvas or an ImageData (an ImageBitmap or a VideoFrame is refused, so one custom texture serves every backend)`
              );
            }
          }
        }
        // No scope is open: a dispose() or a draw in the author's code
        // ends this draw, with no more GPU calls.
        if (this.#disposed || this.#gen !== gen || this.#seq !== seq) {
          stopped = rec.stopped = true;
          break;
        }
        const pxs = px!;
        if (pxs.width === 0 || pxs.height === 0) {
          throw new Error(
            `shader: texture ${slot.name}: rasterize() gave an empty ${pxs.width}×${pxs.height} texture`
          );
        }
        if (pxs.width > MAX_TEXTURE || pxs.height > MAX_TEXTURE) {
          throw new Error(
            `shader: texture ${slot.name}: ${pxs.width}×${pxs.height} is over WebGPU's maxTextureDimension2D of ${MAX_TEXTURE}`
          );
        }
        const had = slot.alloc;
        if (!had || had.width !== pxs.width || had.height !== pxs.height) {
          this.#allocate(d, slot, pxs, dep);
        } else if (!had.confirmed) dep(had.outcome!);
        const a = slot.alloc!;
        this.#scoped(
          d,
          gen,
          () => {
            this.#apply(P.copyExternalImageToTexture, this.#gpuQueue, [
              dict({ source: pxs.source, flipY: false }),
              dict({
                texture: a.tex,
                premultipliedAlpha: true,
                colorSpace: 'srgb',
              }),
              dict({ width: pxs.width, height: pxs.height }),
            ]);
            // Then a custom canvas only with a 2D context: after the copy,
            // which throws for a canvas with none, so this makes none.
            if (
              pxs.canvas &&
              this.#apply(pxs.getContext!, pxs.canvas, ['2d']) === null
            ) {
              throw new Error(
                `shader: texture ${slot.name}: rasterize() returned a canvas whose context is not 2D; draw it into a 2D canvas inside rasterize(), right after rendering it (a WebGL canvas made with preserveDrawingBuffer false is blank in a later task)`
              );
            }
          },
          (p) => {
            const u: Upload = {
              __proto__: null,
              alloc: a,
              src,
              outcome: p,
              confirmed: false,
            } as Upload;
            slot.upload = u;
            dep(p);
            p.then((err) => {
              if (this.#gen !== gen || slot.upload !== u) return;
              if (!err) u.confirmed = true;
              else slot.upload = undefined; // the texture stays
            });
          },
          slot.name
        );
      }
      // Step 3.
      if (!stopped) {
        let bg: BindGroup | undefined;
        this.#scoped(
          d,
          gen,
          () => {
            bg = this.#bindGroup ?? this.#makeBindGroup(d);
            if (this.#layout) {
              this.#apply(P.writeBuffer, this.#gpuQueue, [
                this.#buffer,
                0,
                this.#bytes(vals),
              ]);
            }
            this.#pass(d, bg);
          },
          (p) => {
            this.#bindGroup = bg;
            dep(p);
            // Only the bind group: a confirmed upload stays.
            p.then((e) => {
              if (e && this.#bindGroup === bg) this.#bindGroup = undefined;
            });
          },
          DRAW
        );
      }
    } catch (e) {
      // The failure is made first: making it reads the thrown value, which
      // can dispose or draw; the rechecks follow, using only f.
      const f = this.#make(e);
      if (this.#disposed) return rec;
      if (this.#gen !== gen || this.#seq !== seq) {
        // A throw after a newer draw is this draw's own failure, for its
        // caller: not standing, and no clear (the newer draw drew).
        rec.stopped = true;
        rec.primary = rec.result = f;
      } else {
        rec.primary = rec.result = this.#record(f, seq);
        this.#clear(d);
      }
      this.#apply(P.queueMicrotask, G, [() => this.#commit()]);
      return rec;
    }
    join(rec.deps).then(({ values }) => {
      if (rec.result !== undefined) return; // settled by a loss or dispose()
      rec.result = values.find(Boolean) ?? null;
      this.#commit();
    });
    return rec;
  }

  /** One render pass: clears the current texture to transparent and draws the canvas. */
  #pass(d: object, bg: { group: object } | undefined): void {
    const P = this.#P;
    const enc = this.#apply<object>(P.createCommandEncoder, d);
    const target = this.#apply<object>(P.getCurrentTexture, this.#ctx);
    const view = this.#apply<object>(P.createView, target);
    const pass = this.#apply<object>(P.beginRenderPass, enc, [
      dict({
        colorAttachments: seq(
          dict({
            view,
            clearValue: dict({ r: 0, g: 0, b: 0, a: 0 }),
            loadOp: 'clear',
            storeOp: 'store',
          })
        ),
      }),
    ]);
    if (bg) {
      this.#apply(P.setPipeline, pass, [this.#pipeline]);
      this.#apply(P.setBindGroup, pass, [0, bg.group]);
      this.#apply(P.draw, pass, [3]);
    }
    this.#apply(P.end, pass);
    this.#apply(P.submit, this.#gpuQueue, [seq(this.#apply(P.finish, enc))]);
  }

  #makeBindGroup(d: object): BindGroup {
    const entries: Dict[] = [];
    if (this.#layout) {
      entries.push(
        dict({ binding: 0, resource: dict({ buffer: this.#buffer }) })
      );
    }
    if (this.#slots.length) {
      entries.push(dict({ binding: 1, resource: this.#sampler }));
    }
    const allocs: Alloc[] = [];
    for (const s of this.#slots) {
      allocs.push(s.alloc!);
      entries.push(dict({ binding: s.binding, resource: s.alloc!.view }));
    }
    const group = this.#apply<object>(this.#P.createBindGroup, d, [
      dict({ layout: this.#bgl, entries: seq(...entries) }),
    ]);
    return { __proto__: null, group, allocs } as BindGroup;
  }

  /**
   * A texture and its view, made in scopes of their own and installed into
   * the slot together once the view is made; a throw leaves the slot as it
   * was.
   */
  #allocate(
    d: object,
    slot: Slot,
    px: Px,
    dep: (p: Promise<TempoError | null>) => void
  ): void {
    const P = this.#P;
    const gen = this.#gen;
    let a: Alloc | undefined;
    this.#scoped(
      d,
      gen,
      () => {
        const tex = this.#apply<object>(P.createTexture, d, [
          dict({
            size: dict({ width: px.width, height: px.height }),
            format: 'rgba8unorm',
            usage: P.textureUsage,
          }),
        ]);
        let view: object;
        try {
          view = this.#apply<object>(P.createView, tex);
        } catch (e) {
          this.#destroyTexture(tex); // abandoned; its pops are drained
          throw e;
        }
        const old = slot.alloc;
        a = {
          __proto__: null,
          gen,
          tex,
          view,
          width: px.width,
          height: px.height,
          outcome: undefined,
          confirmed: false,
        } as Alloc;
        slot.alloc = a;
        this.#bindGroup = undefined;
        if (old) this.#destroyTexture(old.tex);
      },
      (p) => {
        const mine = a!;
        mine.outcome = p;
        dep(p);
        p.then((err) => {
          if (this.#gen !== gen) return;
          if (!err) {
            mine.confirmed = true;
            return;
          }
          if (slot.alloc !== mine) return; // the slot holds another
          slot.alloc = undefined; // its upload no longer matches
          if (this.#bindGroup?.allocs.includes(mine))
            this.#bindGroup = undefined;
          this.#destroyTexture(mine.tex);
        });
      },
      slot.name
    );
  }

  /** Destroys a device once. */
  #destroyDevice(d: object): void {
    if (this.#destroyed.has(d)) return;
    this.#destroyed.add(d);
    try {
      this.#apply(this.#P.destroyDevice, d);
    } catch {
      // already gone
    }
  }

  #destroyTexture(tex: object): void {
    try {
      this.#apply(this.#P.destroyTexture, tex);
    } catch {
      // nothing to give back
    }
  }

  /** After a failure: clears the canvas, in drained scopes; a throw is dropped. */
  #clear(d: object | undefined): void {
    if (!d || this.#disposed) return;
    try {
      this.#scoped(
        d,
        this.#gen,
        () => this.#pass(d, undefined),
        undefined,
        DRAW
      );
    } catch {
      // the verdict is failed whatever the clear does
    }
  }

  /**
   * Applies the outcomes known, in draw order (§5.11.1, Late errors), then
   * reports each new failure, in draw order, until an onError disposes.
   */
  #commit(): void {
    const reports: [Rec, TempoError][] = [];
    while (this.#queue[0]?.result !== undefined) {
      const rec = this.#queue.shift()!;
      if (rec.primary) {
        rec.resolve(rec.primary);
        continue;
      }
      if (rec.result) {
        let f: TempoError;
        let fresh = true;
        const s = this.#failed;
        if (s && s.seq > rec.seq) {
          // Older than the failure that stands: only reported.
          f = this.#make(rec.result);
        } else {
          const before = s?.failure;
          f = this.#record(rec.result, rec.seq);
          fresh = f !== before;
          if (rec === this.#last) this.#clear(this.#device);
        }
        // Each failure object once, though several draws share it (an
        // upload they reused).
        if (fresh && !this.#reported.has(f)) {
          this.#reported.add(f);
          reports.push([rec, f]);
        }
        rec.resolve(f);
      } else {
        if (!rec.stopped) {
          // A stopped draw drew nothing, so it ends nothing.
          const s = this.#failed;
          if (!s || s.seq < rec.seq) this.#failed = null;
          this.#waiting = null;
          this.#host.drew();
        }
        rec.resolve(undefined);
      }
    }
    for (const [rec, f] of reports) {
      if (this.#disposed) break;
      if (!this.#loadTakes(rec)) this.#host.report(f);
    }
  }

  // ---- load() and the attempts ------------------------------------------

  /** Whether a load() waiting on this draw rejects with its failure. */
  #loadTakes(rec: Rec): boolean {
    for (const pl of this.#loads) {
      if (pl.joined === rec && !pl.hasError) return true;
    }
    return false;
  }

  load(start: () => Promise<void>[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const pl: PendingLoad = {
        __proto__: null,
        error: undefined,
        hasError: false,
        sourcesDone: false,
        joined: undefined,
        resolve,
        reject,
      } as PendingLoad;
      // Registered before any loader runs: one that disposes the shader
      // rejects this call with 'state' (dispose()).
      this.#loads.add(pl);
      // Observed at once: a source's error is that load()'s, never
      // unhandled. The mappers are module-level: inline ones would keep
      // this scope, and the backend with it, while a texture's load() is
      // pending.
      const outcomes = start().map((p) => p.then(sourceLoaded, sourceFailed));
      if (this.#disposed) return;
      if (!this.#attempt && !this.#settled) this.#start('load');
      // Made at module scope, never in this scope: the reaction stays
      // pending while a texture's load() does, and a closure made here
      // would keep this scope, and the backend with it.
      const sig = endSignal();
      this.#loadEnds.add(sig.end);
      WgslBackend.#sourcesDone(
        outcomes,
        pl,
        this.#loadLink,
        sig.until,
        leaveSet(this.#loadEnds, sig.end)
      );
    });
  }

  /**
   * The sources' outcomes, joined, to the load() call through the load
   * link alone, which dispose() clears: a texture's load() still pending
   * then reaches the call's record and nothing of the shader, its canvas
   * included (§5.11.3, An ended attempt holds nothing).
   */
  static #sourcesDone(
    outcomes: Promise<SourceOutcome>[],
    pl: PendingLoad,
    link: { b: WgslBackend | undefined },
    until: Promise<typeof ENDED>,
    done: () => void
  ): void {
    join(outcomes, until).then((joined) => {
      done(); // this join's end signal leaves the shader's set
      const b = link.b;
      // disposed: the call was rejected with 'state'
      if (!b || joined === ENDED) return;
      const failed = joined.values.find(Boolean);
      pl.hasError = !!failed;
      pl.error = failed?.e;
      pl.sourcesDone = true;
      if (b.#settled) b.#finishLoad(pl, undefined);
    });
  }

  /** The outcome of load()'s attempt, once: ready (with its draw), or an error. */
  #settleLoading(o: {
    __proto__: null;
    error: TempoError | undefined;
    draw: Rec | undefined;
    /** The test of every source made in this turn, false: not made again. */
    unloaded?: true;
  }): void {
    if (this.#settled) return;
    this.#settled = true;
    if (o.error) this.#buildError = o.error;
    for (const pl of [...this.#loads]) {
      if (this.#disposed) return;
      if (pl.sourcesDone) this.#finishLoad(pl, o.draw, o.unloaded);
    }
  }

  /**
   * A load() whose sources and attempt have settled (§5.11.1, Loading): a
   * build error wins; it waits on the first draw while that is not
   * settled; else, while the waiting failure stands, the call after which
   * every current source is loaded draws, and waits on that draw.
   */
  #finishLoad(pl: PendingLoad, draw: Rec | undefined, unloaded?: true): void {
    if (!this.#loads.has(pl)) return;
    if (this.#buildError) {
      this.#loads.delete(pl);
      pl.reject(this.#buildError);
      return;
    }
    if (draw) return this.#join(pl, draw);
    const pending = this.#firstDraw;
    if (pending && !pending.settled) return this.#join(pl, pending);
    if (this.#waiting && this.#ready) {
      const all = !unloaded && this.#host.allLoaded(() => this.#disposed);
      if (this.#disposed || !this.#loads.has(pl)) return;
      const again = this.#firstDraw;
      if (again && !again.settled) return this.#join(pl, again);
      if (all && this.#waiting) {
        const rec = this.draw();
        if (this.#disposed || !rec) return;
        this.#firstDraw = rec;
        this.#join(pl, rec);
        if (rec.primary && !this.#loadTakes(rec))
          this.#host.report(rec.primary);
        return;
      }
    }
    this.#loads.delete(pl);
    if (pl.hasError) pl.reject(pl.error);
    else pl.resolve();
  }

  /** A load() settles once the draw it waits on is settled. */
  #join(pl: PendingLoad, rec: Rec): void {
    pl.joined = rec;
    rec.verdict.then((f) => {
      if (!this.#loads.delete(pl)) return;
      if (pl.hasError) pl.reject(pl.error);
      else if (f) pl.reject(f);
      else pl.resolve();
    });
  }

  #stateError(): TempoError {
    return new TempoError('state', 'shader.load: the shader is disposed');
  }

  /** One attempt, load()'s or a restore's, with a generation of its own. */
  #start(kind: 'load' | 'restore', restarted = false): void {
    if (this.#disposed) {
      return this.#settleLoading({
        __proto__: null,
        error: this.#stateError(),
        draw: undefined,
      });
    }
    let wake!: (v: typeof ENDED) => void;
    const ended$ = new Promise<typeof ENDED>((r) => (wake = r));
    const link = { __proto__: null, b: this, att: undefined } as Link;
    const att: Attempt = {
      __proto__: null,
      gen: ++this.#gen,
      link,
      kind,
      restarted,
      ended: false,
      ready: false,
      wake,
      ended$,
      device: undefined,
      queue: undefined,
      info: undefined,
      pipeline: undefined,
      bgl: undefined,
      buffer: undefined,
      sampler: undefined,
      drawRec: undefined,
    } as Attempt;
    link.att = att;
    this.#attempt = att;
    void this.run(att);
  }

  /** Starting over, dispose() and the attempt's own end: it holds nothing after. */
  #endAttempt(att: Attempt): void {
    if (att.ended) return;
    att.ended = true;
    // First: a browser call still pending reaches nothing of the shader.
    att.link.b = att.link.att = undefined;
    att.wake(ENDED);
    this.#endDeadlines(att.gen, ENDED);
    const d = att.device;
    // Every GPU reference it holds, and the backend's copies of them.
    att.device = att.queue = att.pipeline = att.bgl = undefined;
    att.buffer = att.sampler = att.info = undefined;
    if (d && this.#device === d) this.#forget();
    // The canvas, configured on its device by its setup: unconfigured before
    // onLost or a restore runs, so getConfiguration() gives no dead device
    // while the next attempt waits. Not after dispose(), which unconfigured
    // already, and whose caller may have configured the canvas since.
    if (d && !this.#disposed) {
      try {
        this.#apply(this.#P.unconfigure, this.#ctx);
      } catch {
        // nothing configured
      }
    }
    // The slots' textures, views and uploads of its generation: forgotten,
    // not destroyed (the device's destroy() takes them; none is called on a
    // dead device's texture).
    for (const s of this.#slots) {
      if (s.alloc?.gen === att.gen || s.upload?.alloc.gen === att.gen) {
        s.alloc = undefined;
        s.upload = undefined;
      }
    }
    if (d) this.#destroyDevice(d);
  }

  /** The backend's copies of the ready attempt's device and what it made. */
  #forget(): void {
    this.#device = this.#gpuQueue = this.#pipeline = this.#bgl = undefined;
    this.#buffer = this.#sampler = this.#bindGroup = undefined;
  }

  /** The bind group layout's entries: every binding, explicit. */
  #entries(): Iterable<unknown> {
    const FRAGMENT = 2; // GPUShaderStage.FRAGMENT
    const out: Dict[] = [];
    if (this.#layout) {
      out.push(
        dict({
          binding: 0,
          visibility: FRAGMENT,
          buffer: dict({ type: 'uniform' }),
        })
      );
    }
    if (this.#slots.length) {
      out.push(
        dict({
          binding: 1,
          visibility: FRAGMENT,
          sampler: dict({ type: 'filtering' }),
        })
      );
    }
    for (const s of this.#slots) {
      out.push(
        dict({
          binding: s.binding,
          visibility: FRAGMENT,
          texture: dict({ sampleType: 'float', viewDimension: '2d' }),
        })
      );
    }
    return seq(...out);
  }

  /**
   * The compiler's error messages, as `line:column message`, read once.
   * Static, given the platform and the author's line count: a held
   * compilation's reaction reaches nothing of the shader.
   */
  static #diagnostics(
    P: Platform,
    info: object,
    authorLines: number
  ): string[] {
    const apply = <R>(f: Fn | Get, self: unknown) =>
      P.apply(f as Fn, self, []) as R;
    const messages = apply<readonly object[]>(P.compilationMessages, info);
    const out: string[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]!;
      if (apply(P.messageType, m) !== 'error') continue;
      const line = Number(apply(P.messageLine, m));
      const pos = Number(apply(P.messagePos, m));
      const text = String(apply(P.messageText, m));
      out.push(
        line > authorLines
          ? `${line}:${pos} ${text} (in the shader's header, its line ${line - authorLines})`
          : `${line}:${pos} ${text}`
      );
    }
    return out;
  }

  /**
   * The attempt (§5.11.3, load()): the adapter, the device, then the setup
   * in one set of scopes; ready once the compilation, the pipeline and the
   * scopes have all given no error. Every await races the attempt's end;
   * after each, it goes on only while the attempt is current. Never rejects.
   */
  async run(att: Attempt): Promise<void> {
    const P = this.#P;
    const live = () => att === this.#attempt && !att.ended && !this.#disposed;
    const wait = <T>(p: Promise<T>) => Promise.race([p, att.ended$]);
    let d: object | undefined;
    let ok = false;
    try {
      const got = await wait(
        this.#apply<Promise<object | null>>(P.requestAdapter, P.gpu).then(box)
      );
      if (!live() || got === ENDED) return;
      const adapter = got.x;
      if (!adapter) {
        throw this.#build(
          'shader: the page has no WebGPU adapter: requestAdapter() gave null'
        );
      }
      const dev = await wait(
        WgslBackend.#deviceOf(
          P,
          this.#apply<Promise<object>>(P.requestDevice, adapter),
          att.link
        )
      );
      d = dev === ENDED ? undefined : dev?.x;
      if (!live()) {
        if (d) this.#destroyDevice(d);
        return;
      }
      const device = d!;
      att.device = device;
      att.queue = this.#apply<object>(P.deviceQueue, device);
      this.#watchLoss(att, device);
      let module: object | undefined;
      let pipe:
        Promise<{ __proto__: null; p?: object; e?: unknown }> | undefined;
      let scopes: Promise<TempoError | null> | undefined;
      this.#scoped(
        device,
        att.gen,
        () => {
          module = this.#apply<object>(P.createShaderModule, device, [
            dict({ code: this.#code }),
          ]);
          const bgl = this.#apply<object>(P.createBindGroupLayout, device, [
            dict({ entries: this.#entries() }),
          ]);
          att.bgl = bgl;
          const layout = this.#apply<object>(P.createPipelineLayout, device, [
            dict({ bindGroupLayouts: seq(bgl) }),
          ]);
          const format = this.#apply<string>(P.preferredFormat, P.gpu);
          pipe = this.#apply<Promise<object>>(
            P.createRenderPipelineAsync,
            device,
            [
              dict({
                layout,
                vertex: dict({ module, entryPoint: 'tempo_vertex' }),
                // No entryPoint: the source's one @fragment function.
                fragment: dict({ module, targets: seq(dict({ format })) }),
                primitive: dict({ topology: 'triangle-list' }),
              }),
            ]
          ).then(pipelineMade, pipelineRefused);
          this.#apply(P.configure, this.#ctx, [
            dict({
              device,
              format,
              alphaMode: 'premultiplied',
              colorSpace: 'srgb',
            }),
          ]);
          if (this.#layout) {
            att.buffer = this.#apply<object>(P.createBuffer, device, [
              dict({ size: this.#layout.size, usage: P.bufferUsage }),
            ]);
          }
          if (this.#slots.length) {
            att.sampler = this.#apply<object>(P.createSampler, device, [
              dict({
                magFilter: 'linear',
                minFilter: 'linear',
                mipmapFilter: 'nearest',
                addressModeU: 'clamp-to-edge',
                addressModeV: 'clamp-to-edge',
              }),
            ]);
          }
        },
        (p) => (scopes = p),
        SETUP
      );
      const info = WgslBackend.#compilation(
        P,
        module!,
        this.#authorLines,
        att.link
      );
      const stall = this.#setupStall(scopes!);
      const res = await Promise.race([
        att.ended$,
        stall,
        join<unknown>([info, pipe!, scopes!], att.ended$).then((j) =>
          j === ENDED
            ? ENDED
            : ({
                __proto__: null,
                ci: j.values[0] as Attempt['info'],
                pl: j.values[1] as { p?: object; e?: unknown },
                err: j.values[2] as TempoError | null,
              } as {
                __proto__: null;
                ci?: Attempt['info'];
                pl?: { p?: object; e?: unknown };
                err?: TempoError | null;
                stall?: undefined;
              })
        ),
      ]);
      if (!live() || res === ENDED) return; // what comes after the end: dropped
      const ci = ('ci' in res ? res.ci : undefined) ?? att.info;
      const lines = ci?.lines ?? [];
      if (lines.length) {
        throw this.#build(
          `shader: the WGSL module does not compile:\n${lines.join('\n')}`
        );
      }
      if ('stall' in res && res.stall) {
        throw this.#build(
          'shader: the GPU gave no outcome for the setup within 10 s'
        );
      }
      const r = res as {
        pl: { p?: object; e?: unknown };
        err: TempoError | null;
        ci: Attempt['info'];
      };
      if (r.pl.e !== undefined) {
        throw this.#build(
          `shader: the render pipeline was refused: ${this.#domMessage(r.pl.e)}`,
          r.pl.e
        );
      }
      if (r.err) {
        const message = Object.getOwnPropertyDescriptor(r.err, 'message')
          ?.value as string;
        const cause = Object.getOwnPropertyDescriptor(r.err, 'cause')?.value;
        throw this.#build(message, cause);
      }
      if (r.ci && 'e' in r.ci) {
        throw this.#build(
          `shader: getCompilationInfo() rejected: ${this.#domMessage(r.ci.e)}`,
          r.ci.e
        );
      }
      att.pipeline = r.pl.p;
      ok = true;
    } catch (e) {
      if (live()) this.#fail(att, e); // a superseded attempt's error changes nothing
    }
    if (ok) this.#becomeReady(att, d!);
  }

  // What run() leaves pending on the browser (the device, the device's
  // loss, the compilation, the setup's scopes) is made here, outside it.
  // The static ones close over the platform, primitives and the attempt's
  // link alone, which its end clears: a held call keeps none of run()'s
  // device, module or pipeline reachable, and nothing of the shader, its
  // canvas included (§5.11.3, An ended attempt holds nothing).

  /**
   * The device, boxed while the attempt lasts. One that arrives after its
   * end is destroyed, unused, by the captured function: the link is
   * cleared, and the device is new, so destroyed once.
   */
  static #deviceOf(
    P: Platform,
    requested: Promise<object>,
    link: Link
  ): Promise<{ __proto__: null; x: object } | undefined> {
    return requested.then(
      (x) => {
        const b = link.b;
        if (b && link.att === b.#attempt && !b.#disposed) return box(x);
        try {
          P.apply(P.destroyDevice, x, []);
        } catch {
          // already gone
        }
        return undefined;
      },
      (e: unknown) => {
        const b = link.b;
        if (!b) return undefined; // the end won the race: dropped
        throw b.#build(
          `shader: the browser gave no WebGPU device: ${b.#domMessage(e)}`,
          e
        );
      }
    );
  }

  /** The device's lost promise, to the attempt's lost callback, through its link. */
  #watchLoss(att: Attempt, device: object): void {
    const link = att.link;
    this.#apply<Promise<unknown>>(this.#P.deviceLost, device).then(() => {
      const b = link.b;
      const a = link.att;
      if (b && a) b.#lostCallback(a);
    });
  }

  /** The diagnostics, read when they arrive, into strings; kept on the attempt while it lasts. */
  static #compilation(
    P: Platform,
    module: object,
    authorLines: number,
    link: Link
  ): Promise<Attempt['info']> {
    const info = (
      P.apply(P.getCompilationInfo, module, []) as Promise<object>
    ).then(
      (i) =>
        ({
          __proto__: null,
          lines: WgslBackend.#diagnostics(P, i, authorLines),
        }) as Attempt['info'],
      (e: unknown) => ({ __proto__: null, e }) as Attempt['info']
    );
    info.then((r) => {
      const a = link.att;
      if (a) a.info = r; // what comes after the end: dropped
    });
    return info;
  }

  /** The setup's stall, which ends the wait at once: a promise of its own. */
  #setupStall(
    scopes: Promise<TempoError | null>
  ): Promise<{ __proto__: null; stall: TempoError }> {
    let r!: (v: { __proto__: null; stall: TempoError }) => void;
    const out = new Promise<{ __proto__: null; stall: TempoError }>(
      (x) => (r = x)
    );
    scopes.then((err) => {
      if (err && this.#stalls.has(err)) r({ __proto__: null, stall: err });
    });
    return out;
  }

  /** The attempt's device's lost callback, through the attempt's guard. */
  #lostCallback(att: Attempt): void {
    if (att !== this.#attempt || att.ended || this.#disposed) return;
    if (att.ready) return this.#lost(att);
    this.#endAttempt(att);
    if (att.kind === 'load') {
      if (!att.restarted)
        this.#start('load', true); // not reported
      else {
        this.#fail(
          att,
          this.#build(
            'shader: the WebGPU device was lost twice while getting ready'
          )
        );
      }
      return;
    }
    // A restore's device lost during its setup: a second loss in a row.
    // The first loss's failure stands; this loss goes to onLost.
    this.#host.onLost('shader: the WebGPU device was lost');
    this.#fail(att, new Error('shader: the new WebGPU device was lost too'));
  }

  /** The attempt failed: a build error at startup, or the restore failed. */
  #fail(att: Attempt, e: unknown): void {
    this.#endAttempt(att);
    if (this.#disposed) return; // nothing to report, and no unconfigure
    try {
      this.#apply(this.#P.unconfigure, this.#ctx);
    } catch {
      // nothing configured
    }
    if (att.kind === 'load') {
      return this.#settleLoading({
        __proto__: null,
        error: this.#asBuild(e),
        draw: undefined,
      });
    }
    // The restore failed: the lost failure stands until dispose().
    this.#host.report(
      this.#mine(
        new TempoError(
          'draw',
          `shader: the WebGPU device could not be restored: ${thrownMessage(e).replace(/^shader: /, '')}`,
          { cause: e }
        ),
        'restore'
      )
    );
  }

  /** The attempt succeeded: the first draw, or the restore in §5.11.1's order. */
  #becomeReady(att: Attempt, d: object): void {
    const gone = () => this.#disposed || this.#attempt !== att;
    att.ready = true;
    this.#ready = true;
    this.#device = d;
    this.#gpuQueue = att.queue;
    this.#pipeline = att.pipeline;
    this.#bgl = att.bgl;
    this.#buffer = att.buffer;
    this.#sampler = att.sampler;
    if (att.kind === 'load') {
      const all = this.#host.allLoaded(gone); // author code: check()
      if (gone()) return;
      if (!all) {
        return this.#settleLoading({
          __proto__: null,
          error: undefined,
          draw: undefined,
          unloaded: true,
        });
      }
      const rec = this.draw(); // author code: rasterize()
      if (gone() || !rec) return;
      this.#firstDraw = rec;
      this.#settleLoading({ __proto__: null, error: undefined, draw: rec });
      if (rec.primary && !this.#loadTakes(rec)) this.#host.report(rec.primary);
      return;
    }
    // A restore: the loss ends, it counts, every upload is forgotten, the
    // current values are drawn, a throw goes to onError, then onRestored.
    this.#lostFailure = undefined;
    this.#host.restored();
    for (const s of this.#slots) {
      s.alloc = undefined;
      s.upload = undefined;
    }
    this.#bindGroup = undefined;
    const rec = this.draw();
    att.drawRec = rec;
    if (gone() || !rec) return;
    if (rec.primary) this.#host.report(rec.primary);
    if (gone()) return;
    this.#host.onRestored();
  }

  /** The ready device's loss (§5.11.3, Loss and restore). */
  #lost(att: Attempt): void {
    // A second loss in a row: a restore's device lost before its draw settled.
    const again =
      att.kind === 'restore' && !!att.drawRec && !att.drawRec.settled;
    const lost = this.#mine(
      new TempoError('draw', 'shader: the WebGPU device is lost'),
      'lost'
    );
    this.#lostFailure = lost;
    for (const rec of this.#queue) {
      if (rec.gen !== att.gen) continue;
      rec.result ??= lost; // its outcomes' later result is ignored
      rec.resolve(rec.primary ?? lost);
    }
    this.#queue = this.#queue.filter((rec) => rec.gen !== att.gen);
    this.#endDeadlines(att.gen, lost); // allocations and uploads too
    this.#endAttempt(att);
    this.#host.onLost('shader: the WebGPU device was lost'); // author code
    if (this.#disposed) return; // no restore, no onError
    if (again) {
      this.#fail(
        att,
        new Error(
          'shader: the new WebGPU device was lost before its first draw settled'
        )
      );
    } else this.#start('restore');
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true; // first: author code it interrupts sees it
    const cancel = this.#mine(
      new TempoError('state', 'shader: disposed before the draw settled'),
      'cancel'
    );
    for (const rec of this.#queue) {
      rec.result ??= cancel;
      rec.resolve(rec.primary ?? (rec.seen && this.#make(rec.seen)) ?? cancel);
    }
    this.#queue = [];
    // No timer is left: no stall failure, and no onError, after it.
    for (const e of this.#deadlines) e.resolve(ENDED);
    this.#deadlines.clear();
    if (this.#timer !== undefined) {
      this.#apply(this.#P.clearTimeout, G, [this.#timer]);
      this.#timer = undefined;
    }
    const P = this.#P;
    try {
      this.#apply(P.unconfigure, this.#ctx);
    } catch {
      // nothing configured
    }
    // The textures and the buffer, then the device. A lost device's slots
    // were forgotten at the loss (an ended attempt clears its slots), so an
    // allocation left here is the live device's, and this.#device is set:
    // that half of the test is a safety check, never false today.
    for (const s of this.#slots) {
      if (s.alloc && this.#device) this.#destroyTexture(s.alloc.tex);
      s.alloc = undefined;
      s.upload = undefined;
    }
    if (this.#buffer && P.destroyBuffer) {
      try {
        this.#apply(P.destroyBuffer, this.#buffer);
      } catch {
        // gone
      }
    }
    const device = this.#device;
    if (this.#attempt) this.#endAttempt(this.#attempt);
    if (device) this.#destroyDevice(device);
    this.#forget();
    // A texture's load() still pending reaches nothing of the backend.
    this.#loadLink.b = undefined;
    for (const end of this.#loadEnds) end(ENDED);
    this.#loadEnds.clear();
    const err = this.#stateError();
    for (const pl of [...this.#loads]) {
      this.#loads.delete(pl);
      pl.reject(err);
      // A texture's load() still pending reaches this record: it keeps no
      // rejection, whose stack keeps its frames' receivers (the backend and
      // the shader among them) until it is formatted, and no draw.
      pl.resolve = pl.reject = noop;
      pl.error = pl.joined = undefined;
    }
    this.#failed = null;
    this.#waiting = null;
    this.#lostFailure = undefined;
    this.#disposedVerdict = Object.freeze(Promise.resolve(undefined));
  }

  /** For tests: the attempt in flight, and its device (§6.21's hooks). */
  get attemptForTest(): Readonly<Attempt> | undefined {
    return this.#attempt;
  }
  /** For tests: the backend's own copies of what the ready attempt made. */
  get heldForTest(): Record<string, unknown> {
    return {
      device: this.#device,
      queue: this.#gpuQueue,
      pipeline: this.#pipeline,
      bgl: this.#bgl,
      buffer: this.#buffer,
      sampler: this.#sampler,
      bindGroup: this.#bindGroup,
    };
  }
  /** For tests: each slot's allocation and upload. */
  get slotsForTest(): { alloc: unknown; upload: unknown }[] {
    return this.#slots.map((s) => ({ alloc: s.alloc, upload: s.upload }));
  }
  /** For tests: starts an attempt, as load() would (the disposed-start hook). */
  startForTest(): void {
    this.#start('load');
  }
  /** For tests: the deadline entries pending. */
  get deadlinesForTest(): number {
    return this.#deadlines.size;
  }
}

/** The WGSL options, checked by the factory, and its shader's rules. */
function wgslKind(P: Platform): BackendKind<WgslState> {
  const rules: RulesKind<WgslState> = {
    textureType: 'texture_2d',
    apply: P.apply,
    // Called with the global as this: a captured window function refuses
    // another receiver (Illegal invocation).
    report: (e) => P.apply(P.reportError, G, [e]),
    // The creator taken when the factory ran: an options getter that
    // replaces document.createElement is not called.
    canvas() {
      if (!P.createElement) {
        throw new TempoError(
          'build',
          'shader: the page has no document to make a canvas in; give a canvas'
        );
      }
      return P.apply(P.createElement, P.document, [
        'canvas',
      ]) as HTMLCanvasElement;
    },
    textures(state, names, declared) {
      if (names.length > MAX_TEXTURES) {
        throw new TempoError(
          'build',
          `shader: ${names.length} textures, over WebGPU's maxSampledTexturesPerShaderStage of ${MAX_TEXTURES}`
        );
      }
      const module = moduleNames(state.fragment);
      for (const n of names) {
        try {
          checkTextureName(n);
        } catch (e) {
          throw new TempoError('build', (e as Error).message, { cause: e });
        }
        if (module.has(n)) {
          throw new TempoError(
            'build',
            `shader: the source declares ${n} at module scope, the name of textures.${n}, which the header declares`
          );
        }
        if (declared.has(n)) {
          throw new TempoError(
            'build',
            `shader: textures.${n}: struct Uniforms has a field of that name; give the texture another name`
          );
        }
        declared.set(n, 'texture_2d');
      }
    },
    textureSize(name, width, height) {
      if (width > MAX_TEXTURE || height > MAX_TEXTURE) {
        throw new TempoError(
          'build',
          `shader: texture ${name}: ${width}×${height} is over WebGPU's maxTextureDimension2D of ${MAX_TEXTURE}`
        );
      }
    },
    attach(canvas, state, setup) {
      // Built-in textures' sizes were checked with their fields; the canvas, last.
      let ctx: object | null = null;
      if (P.canvasGetContext) {
        try {
          ctx = P.apply(P.canvasGetContext, canvas, ['webgpu']) as
            object | null;
        } catch (e) {
          throw new TempoError(
            'build',
            `shader: canvas must be a canvas element: ${thrownMessage(e)}`,
            { cause: e }
          );
        }
      }
      if (!ctx) {
        throw new TempoError(
          'build',
          setup.given
            ? 'shader: the canvas gives no WebGPU context (it has a 2D or WebGL context)'
            : 'shader: the page gives no WebGPU canvas context'
        );
      }
      if (P.getConfiguration && P.apply(P.getConfiguration, ctx, []) !== null) {
        throw new TempoError(
          'build',
          "shader: the canvas's WebGPU context is configured: it was made elsewhere; give a canvas with no context"
        );
      }
      return new WgslBackend(P, ctx, state, setup);
    },
    resize(canvas, width, height) {
      if (P.canvasSetWidth && P.canvasSetHeight) {
        P.apply(P.canvasSetWidth, canvas, [width]);
        P.apply(P.canvasSetHeight, canvas, [height]);
      }
    },
  };
  return {
    textureType: 'texture_2d',
    options(o) {
      const fragment = o.fragment;
      if (typeof fragment !== 'string') {
        throw new TempoError('build', 'shader: fragment must be a WGSL module');
      }
      for (const k of ['width', 'height'] as const) {
        const v = o[k] as number;
        if (v > MAX_TEXTURE) {
          throw new TempoError(
            'build',
            `shader: ${k} ${v} is over WebGPU's maxTextureDimension2D of ${MAX_TEXTURE}`
          );
        }
      }
      return {
        fragment,
        width: o.width as number,
        height: o.height as number,
        layout: undefined,
      };
    },
    declared(state) {
      let layout: WgslLayout | undefined;
      try {
        layout = wgslLayout(state.fragment);
      } catch (e) {
        throw new TempoError('build', (e as Error).message, { cause: e });
      }
      state.layout = layout;
      return new Map((layout?.fields ?? []).map((f) => [f.name, f.type]));
    },
    rules: (base) => new RuledShader(base, rules),
  };
}

/**
 * A shader target drawn with WebGPU from a WGSL module (§5.11.3). The
 * factory takes no device and never draws: `load()` gets the device and
 * the pipeline, and makes the first draw.
 */
export function createWgslShader<
  U extends Record<string, number | string>,
  T extends string = never,
>(options: WgslShaderOptions<U, T>): WgslShader<U, T> {
  const P = platform();
  return new ShaderImpl(
    options as unknown as WgslShaderOptions<
      Record<string, number | string>,
      string
    >,
    wgslKind(P) as BackendKind<unknown>
  ) as unknown as WgslShader<U, T>;
}
