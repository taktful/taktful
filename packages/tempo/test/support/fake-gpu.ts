import { vi } from 'vitest';

/**
 * A fake WebGPU for the WGSL backend's unit tests (§6.21; SHADER.md, "The
 * WGSL backend", §11): happy-dom has none, and the order of settles and
 * losses can only be tested where the test controls each promise.
 *
 * - Every interface is a class of the fake's own, installed as the global
 *   of its name, whose prototype chain ends at `null`, so the backend's
 *   captured functions are the fake's and the fake's own resolutions read
 *   no `then` on `Object.prototype`.
 * - Error scopes are kept per device; an error a call makes goes to the
 *   innermost pushed scope of its kind, or to `uncaptured` with none. Each
 *   pop is a `FakePop` the test resolves, rejects or leaves pending, in any
 *   order across draws; by default it resolves itself in a microtask.
 * - Calls can be made to fail (an error in a scope), to throw, or to hold
 *   (a pipeline, compilation messages, the adapter, the device).
 * - A canvas has one context, of the kind first asked for, and a copy of a
 *   canvas with no context throws, as Chromium's does.
 */

/** An error a call makes, by its scope's filter. */
export interface FakeError {
  kind: 'validation' | 'out-of-memory' | 'internal';
  message: string;
}

const KINDS = ['validation', 'out-of-memory', 'internal'] as const;

/** A promise the test settles. */
export interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

/** Makes a class's prototype chain end at null (the trusted-read tests). */
function bare(c: { prototype: object }): void {
  Object.setPrototypeOf(c.prototype, null);
}

// ---- WebIDL's reads ----------------------------------------------------

/**
 * WebIDL's conversion of a value to a dictionary, a sequence and the unions
 * WebGPU takes, as Chromium makes it: every member of the dictionary read
 * by an ordinary [[Get]], through the prototype chain, the inherited
 * dictionary's members first, each dictionary's in lexicographic order; a
 * sequence read by its `Symbol.iterator`, found the same way, and each
 * step's `done` and `value`. So a getter a page puts on Object.prototype
 * or Array.prototype under a member's name runs here when the backend
 * passes an object that inherits it, as it does in the browser.
 */
type Conv = (v: unknown) => unknown;
const ANY: Conv = (v) => v;

/** The names every member read so far, for the tests of what is read. */
export const DICTIONARY_MEMBERS = new Set<string>();

function dict(
  members: Record<string, Conv>,
  inherited: Record<string, Conv> = {}
): Conv {
  const order = [
    ...Object.keys(inherited).sort(),
    ...Object.keys(members).sort(),
  ];
  const all = { ...inherited, ...members };
  for (const k of order) DICTIONARY_MEMBERS.add(k);
  return (v) => {
    if (v === undefined || v === null) return {};
    if (typeof v !== 'object' && typeof v !== 'function') {
      throw new TypeError('not a dictionary');
    }
    if (Object.getPrototypeOf(v) !== null) {
      FakeGpu.current?.inherits.push(`a dictionary of ${order.join(', ')}`);
    }
    // The result has no prototype, as Chromium's is native: a getter-only
    // member on Object.prototype does not refuse its copy.
    const out = Object.create(null) as Record<string, unknown>;
    for (const k of order) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = all[k]!(x);
    }
    return out;
  };
}

const recordInherited = (what: string) => FakeGpu.current?.inherits.push(what);

/** A sequence from its value and the `Symbol.iterator` method read once. */
function fromMethod(v: object, method: unknown, item: Conv): unknown[] {
  if (typeof method !== 'function') throw new TypeError('not iterable');
  const it = method.call(v) as { next: unknown };
  if (it === null || (typeof it !== 'object' && typeof it !== 'function')) {
    throw new TypeError('the iterator is not an object');
  }
  if (!Object.hasOwn(it, 'next'))
    recordInherited('an iterator with no own next');
  const next = it.next as () => { done: unknown; value: unknown };
  const out: unknown[] = [];
  for (;;) {
    const r = next.call(it);
    if (r === null || (typeof r !== 'object' && typeof r !== 'function')) {
      throw new TypeError('a step is not an object');
    }
    if (Object.getPrototypeOf(r) !== null) {
      recordInherited('a step with a prototype');
    }
    if (r.done) return out;
    out.push(item(r.value));
  }
}

function seq(item: Conv = ANY): Conv {
  return (v) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) {
      throw new TypeError('not a sequence');
    }
    if (!Object.hasOwn(v, Symbol.iterator)) {
      recordInherited('a sequence with no iterator of its own');
    }
    return fromMethod(
      v,
      (v as { [Symbol.iterator]?: unknown })[Symbol.iterator],
      item
    );
  };
}

/**
 * A union of a sequence and a dictionary (GPUExtent3D, GPUColor), as
 * WebIDL picks it: `Symbol.iterator` read once, and the sequence made from
 * that method, not read again.
 */
function seqOr(d: Conv, item: Conv = ANY): Conv {
  return (v) => {
    if (v !== null && (typeof v === 'object' || typeof v === 'function')) {
      const method = (v as { [Symbol.iterator]?: unknown })[Symbol.iterator];
      if (method !== undefined && method !== null) {
        if (!Object.hasOwn(v, Symbol.iterator)) {
          recordInherited('a sequence with no iterator of its own');
        }
        return fromMethod(v, method, item);
      }
    }
    return d(v);
  };
}

/** A record<DOMString, …> (a stage's constants): its own enumerable keys. */
const record: Conv = (v) => {
  const out = Object.create(null) as Record<string, unknown>;
  for (const k of Reflect.ownKeys(v as object)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (d?.enumerable) out[String(k)] = (v as Record<PropertyKey, unknown>)[k];
  }
  return out;
};

const label = { label: ANY };
// Chromium 158 reads a legacy `depth` too.
const extent = seqOr(
  dict({ depth: ANY, depthOrArrayLayers: ANY, height: ANY, width: ANY })
);
const origin2d = seqOr(dict({ x: ANY, y: ANY }));
const origin3d = seqOr(dict({ x: ANY, y: ANY, z: ANY }));
const color = seqOr(dict({ a: ANY, b: ANY, g: ANY, r: ANY }));
const nullable =
  (c: Conv): Conv =>
  (v) =>
    v === null || v === undefined ? null : c(v);
const blendComponent = dict({ dstFactor: ANY, operation: ANY, srcFactor: ANY });
const stage = { constants: record, entryPoint: ANY, module: ANY };
const stencilFace = dict({
  compare: ANY,
  depthFailOp: ANY,
  failOp: ANY,
  passOp: ANY,
});

/** The dictionaries the backend passes, by WebGPU's and HTML's IDL. */
export const IDL = {
  texture: dict(
    {
      dimension: ANY,
      format: ANY,
      mipLevelCount: ANY,
      sampleCount: ANY,
      size: extent,
      textureBindingViewDimension: ANY,
      usage: ANY,
      viewFormats: seq(),
    },
    label
  ),
  view: dict(
    {
      arrayLayerCount: ANY,
      aspect: ANY,
      baseArrayLayer: ANY,
      baseMipLevel: ANY,
      dimension: ANY,
      format: ANY,
      mipLevelCount: ANY,
      swizzle: ANY,
      usage: ANY,
    },
    label
  ),
  buffer: dict({ mappedAtCreation: ANY, size: ANY, usage: ANY }, label),
  sampler: dict(
    {
      addressModeU: ANY,
      addressModeV: ANY,
      addressModeW: ANY,
      compare: ANY,
      lodMaxClamp: ANY,
      lodMinClamp: ANY,
      magFilter: ANY,
      maxAnisotropy: ANY,
      minFilter: ANY,
      mipmapFilter: ANY,
    },
    label
  ),
  bindGroupLayout: dict(
    {
      entries: seq(
        dict({
          binding: ANY,
          buffer: dict({
            hasDynamicOffset: ANY,
            minBindingSize: ANY,
            type: ANY,
          }),
          externalTexture: dict({}),
          sampler: dict({ type: ANY }),
          bindingArraySize: ANY,
          storageTexture: dict({
            access: ANY,
            format: ANY,
            viewDimension: ANY,
          }),
          texture: dict({
            multisampled: ANY,
            sampleType: ANY,
            viewDimension: ANY,
          }),
          visibility: ANY,
        })
      ),
    },
    label
  ),
  pipelineLayout: dict(
    { bindGroupLayouts: seq(), immediateSize: ANY, usesResourceTable: ANY },
    label
  ),
  bindGroup: dict(
    {
      entries: seq(
        dict({
          binding: ANY,
          // An interface as it is; anything else a GPUBufferBinding.
          resource: (v) =>
            v instanceof GPUSampler ||
            v instanceof GPUTextureView ||
            v instanceof GPUBuffer ||
            v instanceof GPUTexture
              ? v
              : dict({ buffer: ANY, offset: ANY, size: ANY })(v),
        })
      ),
      layout: ANY,
    },
    label
  ),
  shaderModule: dict(
    {
      code: ANY,
      compilationHints: seq(dict({ entryPoint: ANY, layout: ANY })),
    },
    label
  ),
  renderPipeline: dict(
    {
      depthStencil: dict({
        depthBias: ANY,
        depthBiasClamp: ANY,
        depthBiasSlopeScale: ANY,
        depthCompare: ANY,
        depthWriteEnabled: ANY,
        format: ANY,
        stencilBack: stencilFace,
        stencilFront: stencilFace,
        stencilReadMask: ANY,
        stencilWriteMask: ANY,
      }),
      fragment: dict({
        ...stage,
        targets: seq(
          nullable(
            dict({
              blend: dict({ alpha: blendComponent, color: blendComponent }),
              format: ANY,
              writeMask: ANY,
            })
          )
        ),
      }),
      multisample: dict({ alphaToCoverageEnabled: ANY, count: ANY, mask: ANY }),
      primitive: dict({
        cullMode: ANY,
        frontFace: ANY,
        stripIndexFormat: ANY,
        topology: ANY,
        unclippedDepth: ANY,
      }),
      vertex: dict({
        ...stage,
        buffers: seq(
          nullable(
            dict({
              arrayStride: ANY,
              attributes: seq(
                dict({ format: ANY, offset: ANY, shaderLocation: ANY })
              ),
              stepMode: ANY,
            })
          )
        ),
      }),
    },
    { ...label, layout: ANY }
  ),
  configuration: dict({
    alphaMode: ANY,
    colorSpace: ANY,
    device: ANY,
    format: ANY,
    toneMapping: dict({ mode: ANY }),
    usage: ANY,
    viewFormats: seq(),
  }),
  renderPass: dict(
    {
      colorAttachments: seq(
        nullable(
          dict({
            clearValue: color,
            depthSlice: ANY,
            loadOp: ANY,
            resolveTarget: ANY,
            storeOp: ANY,
            view: ANY,
          })
        )
      ),
      depthStencilAttachment: dict({
        depthClearValue: ANY,
        depthLoadOp: ANY,
        depthReadOnly: ANY,
        depthStoreOp: ANY,
        stencilClearValue: ANY,
        stencilLoadOp: ANY,
        stencilReadOnly: ANY,
        stencilStoreOp: ANY,
        view: ANY,
      }),
      maxDrawCount: ANY,
      occlusionQuerySet: ANY,
      resourceTable: ANY,
      timestampWrites: dict({
        beginningOfPassWriteIndex: ANY,
        endOfPassWriteIndex: ANY,
        querySet: ANY,
      }),
    },
    label
  ),
  encoder: dict({}, label),
  commandBuffer: dict({}, label),
  commandBuffers: seq(),
  copySource: dict({ flipY: ANY, origin: origin2d, source: ANY }),
  copyDest: dict(
    { colorSpace: ANY, premultipliedAlpha: ANY },
    { aspect: ANY, mipLevel: ANY, origin: origin3d, texture: ANY }
  ),
  extent,
  // Chromium's one dictionary for every context kind's settings.
  context2d: dict({
    alpha: ANY,
    antialias: ANY,
    colorSpace: ANY,
    colorType: ANY,
    depth: ANY,
    desynchronized: ANY,
    failIfMajorPerformanceCaveat: ANY,
    powerPreference: ANY,
    premultipliedAlpha: ANY,
    preserveDrawingBuffer: ANY,
    stencil: ANY,
    willReadFrequently: ANY,
    xrCompatible: ANY,
  }),
  imageData: dict({ colorSpace: ANY, pixelFormat: ANY }),
  adapterOptions: dict({
    featureLevel: ANY,
    forceFallbackAdapter: ANY,
    powerPreference: ANY,
  }),
  device: dict(
    {
      defaultQueue: dict({}, label),
      requiredFeatures: seq(),
      requiredLimits: record,
    },
    label
  ),
} satisfies Record<string, Conv>;

/** [width, height] of a GPUExtent3D once converted. */
function pair(e: unknown): [number, number] {
  const x = e as number[] | { width?: number; height?: number };
  return Array.isArray(x) ? [x[0]!, x[1] ?? 1] : [x.width!, x.height ?? 1];
}

// ---- errors -------------------------------------------------------------

export class GPUError {
  readonly #message: string;
  constructor(message: string) {
    this.#message = message;
  }
  get message(): string {
    return this.#message;
  }
}
bare(GPUError);
export class GPUValidationError extends GPUError {}
export class GPUOutOfMemoryError extends GPUError {}
export class GPUInternalError extends GPUError {}

const ERROR_CLASS = {
  validation: GPUValidationError,
  'out-of-memory': GPUOutOfMemoryError,
  internal: GPUInternalError,
};

/** A pipeline's refusal: a DOMException in Chromium, its message there. */
export class GPUPipelineError extends DOMException {
  readonly #reason: string;
  constructor(message: string, reason = 'validation') {
    super(message, 'OperationError');
    this.#reason = reason;
  }
  get reason(): string {
    return this.#reason;
  }
}

export class GPUCompilationMessage {
  readonly #m: {
    type: string;
    lineNum: number;
    linePos: number;
    message: string;
  };
  constructor(m: {
    type: string;
    lineNum: number;
    linePos: number;
    message: string;
  }) {
    this.#m = m;
  }
  get type(): string {
    return this.#m.type;
  }
  get lineNum(): number {
    return this.#m.lineNum;
  }
  get linePos(): number {
    return this.#m.linePos;
  }
  get message(): string {
    return this.#m.message;
  }
}
bare(GPUCompilationMessage);

export class GPUCompilationInfo {
  readonly #messages: readonly GPUCompilationMessage[];
  constructor(messages: readonly GPUCompilationMessage[]) {
    this.#messages = Object.freeze([...messages]);
  }
  get messages(): readonly GPUCompilationMessage[] {
    return this.#messages;
  }
}
bare(GPUCompilationInfo);

export class GPUDeviceLostInfo {
  readonly #reason: string;
  constructor(reason: string) {
    this.#reason = reason;
  }
  get reason(): string {
    return this.#reason;
  }
  get message(): string {
    return '';
  }
}
bare(GPUDeviceLostInfo);

// ---- scopes and pops ----------------------------------------------------

/** One pushed error scope; the three a backend pushes together share a set. */
interface Scope {
  kind: (typeof KINDS)[number];
  error: GPUError | null;
  /** Every call made while it was pushed. */
  calls: string[];
  set: FakeSet;
}

/**
 * The three pops of one set of scopes, which the test settles together:
 * `resolve()` gives each pop its scope's own error, `resolve(err)` gives
 * err to the pop of its kind and null to the others, `reject(e)` rejects
 * one pop.
 */
export class FakeSet {
  readonly pops: FakePop[] = [];
  readonly calls: string[] = [];
  get label(): FakePop['label'] {
    return labelOf(this.calls);
  }
  get settled(): boolean {
    return this.pops.length > 0 && this.pops.every((p) => p.settled);
  }
  /** The first error any of its scopes caught. */
  get error(): GPUError | null {
    return this.pops.find((p) => p.error)?.error ?? null;
  }
  resolve(error?: GPUError | null): void {
    for (const p of this.pops) {
      if (error === undefined) p.resolve();
      else if (error && p.kind === kindOf(error)) p.resolve(error);
      else p.resolve(null);
    }
  }
  reject(e: unknown): void {
    const [first, ...rest] = this.pops;
    first?.reject(e);
    for (const p of rest) p.resolve(null);
  }
}

function kindOf(e: GPUError): string {
  if (e instanceof GPUOutOfMemoryError) return 'out-of-memory';
  if (e instanceof GPUInternalError) return 'internal';
  return 'validation';
}

function labelOf(c: readonly string[]): FakePop['label'] {
  if (c.includes('createShaderModule') || c.includes('configure'))
    return 'setup';
  if (c.includes('createTexture')) return 'alloc';
  if (c.includes('copyExternalImageToTexture')) return 'upload';
  if (c.includes('setBindGroup') || c.includes('writeBuffer')) return 'draw';
  if (c.includes('beginRenderPass')) return 'clear';
  return 'other';
}

/**
 * One `popErrorScope()`: the scope's kind, its error, what was called
 * inside it (`label` sums that up), and the promise the test settles.
 */
export class FakePop {
  readonly kind: string;
  readonly error: GPUError | null;
  readonly calls: readonly string[];
  readonly device: FakeDevice;
  readonly set: FakeSet;
  readonly #d = deferred<GPUError | null>();
  settled = false;
  constructor(device: FakeDevice, scope: Scope) {
    this.device = device;
    this.kind = scope.kind;
    this.error = scope.error;
    this.calls = scope.calls;
    this.set = scope.set;
  }
  get promise(): Promise<GPUError | null> {
    return this.#d.promise;
  }
  /** What the scope was for: the setup, an allocation, an upload, a draw or the clear. */
  get label(): 'setup' | 'alloc' | 'upload' | 'draw' | 'clear' | 'other' {
    return labelOf(this.calls);
  }
  /** Resolves with the scope's own error, or with `error` when given. */
  resolve(error?: GPUError | null): void {
    if (this.settled) return;
    this.settled = true;
    this.#d.resolve(error === undefined ? this.error : error);
  }
  reject(e: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.#d.reject(e);
  }
}

// ---- the device and its objects -----------------------------------------

export class GPUSupportedLimits {
  get maxTextureDimension2D(): number {
    return 8192;
  }
  get maxSampledTexturesPerShaderStage(): number {
    return 16;
  }
  get maxUniformBufferBindingSize(): number {
    return 65536;
  }
  get maxSamplersPerShaderStage(): number {
    return 16;
  }
  get maxBindingsPerBindGroup(): number {
    return 1000;
  }
}
bare(GPUSupportedLimits);

export class GPUTextureView {
  readonly texture: FakeTexture;
  constructor(texture: FakeTexture) {
    this.texture = texture;
  }
}
bare(GPUTextureView);

export class GPUTexture {
  readonly device: FakeDevice;
  readonly width: number;
  readonly height: number;
  readonly usage: number;
  /** Made by a call that failed: every copy into it fails. */
  invalid = false;
  destroyed = false;
  /** The tag of the pixels last copied into it. */
  source: string | undefined;
  #canvas: WeakRef<FakeCanvasContext> | undefined;
  /**
   * For the canvas's current texture: its context, held weakly, so the
   * fake's records of a draw keep no canvas (the garbage-collection tests).
   */
  get canvas(): FakeCanvasContext | undefined {
    return this.#canvas?.deref();
  }
  set canvas(c: FakeCanvasContext | undefined) {
    this.#canvas = c && new WeakRef(c);
  }
  constructor(
    device: FakeDevice,
    width: number,
    height: number,
    usage: number
  ) {
    this.device = device;
    this.width = width;
    this.height = height;
    this.usage = usage;
  }
  createView(desc?: unknown): GPUTextureView {
    IDL.view(desc);
    this.device.call('createView');
    const t = this.device.takeThrow('createView');
    if (t) throw t;
    return new GPUTextureView(this);
  }
  destroy(): void {
    this.device.call('destroyTexture');
    this.destroyed = true;
  }
}
bare(GPUTexture);
export type FakeTexture = GPUTexture;

export class GPUBuffer {
  readonly size: number;
  readonly usage: number;
  bytes: Uint8Array;
  destroyed = false;
  constructor(size: number, usage: number) {
    this.size = size;
    this.usage = usage;
    this.bytes = new Uint8Array(size);
  }
  destroy(): void {
    this.destroyed = true;
  }
}
bare(GPUBuffer);
export type FakeBuffer = GPUBuffer;

/** One submitted pass: what a draw drew, or a clear. */
export interface FakeFrame {
  /** The uniform bytes, copied at the submit. */
  bytes: Uint8Array | undefined;
  /** The texture tags, by binding from 2. */
  textures: (string | undefined)[];
  /** True for a pass that only cleared. */
  clear: boolean;
  device: FakeDevice;
}

export class GPUBindGroup {
  readonly entries: { binding: number; resource: unknown }[];
  constructor(entries: { binding: number; resource: unknown }[]) {
    this.entries = entries;
  }
}
bare(GPUBindGroup);

export class GPURenderPassEncoder {
  readonly encoder: FakeEncoder;
  target: FakeTexture | undefined;
  group: GPUBindGroup | undefined;
  drew = false;
  constructor(encoder: FakeEncoder, target: FakeTexture | undefined) {
    this.encoder = encoder;
    this.target = target;
  }
  setPipeline(): void {
    this.encoder.device.call('setPipeline');
  }
  setBindGroup(_i: number, g: GPUBindGroup): void {
    this.encoder.device.call('setBindGroup');
    this.group = g;
  }
  draw(): void {
    this.encoder.device.call('draw');
    this.drew = true;
  }
  end(): void {
    this.encoder.device.call('end');
  }
}
bare(GPURenderPassEncoder);

export class GPUCommandBuffer {
  readonly pass: GPURenderPassEncoder | undefined;
  constructor(pass: GPURenderPassEncoder | undefined) {
    this.pass = pass;
  }
}
bare(GPUCommandBuffer);

export class GPUCommandEncoder {
  readonly device: FakeDevice;
  pass: GPURenderPassEncoder | undefined;
  constructor(device: FakeDevice) {
    this.device = device;
  }
  beginRenderPass(desc: unknown): GPURenderPassEncoder {
    const d = IDL.renderPass(desc) as {
      colorAttachments: ({ view: GPUTextureView } | null)[];
    };
    this.device.call('beginRenderPass');
    this.pass = new GPURenderPassEncoder(
      this,
      d.colorAttachments[0]?.view.texture
    );
    return this.pass;
  }
  finish(desc?: unknown): GPUCommandBuffer {
    IDL.commandBuffer(desc);
    this.device.call('finish');
    return new GPUCommandBuffer(this.pass);
  }
}
bare(GPUCommandEncoder);
type FakeEncoder = GPUCommandEncoder;

export class GPUQueue {
  readonly device: FakeDevice;
  constructor(device: FakeDevice) {
    this.device = device;
  }
  writeBuffer(
    buffer: FakeBuffer,
    offset: number,
    data: ArrayBuffer | ArrayBufferView
  ): void {
    const d = this.device;
    d.call('writeBuffer');
    const t = d.takeThrow('writeBuffer');
    if (t) throw t;
    if (d.takeFail('writeBuffer')) return;
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (offset + bytes.length > buffer.size) {
      d.error({
        kind: 'validation',
        message: 'writeBuffer past the end of the buffer',
      });
      return;
    }
    buffer.bytes.set(bytes, offset);
    d.gpu.writes.push(new Uint8Array(bytes));
  }
  copyExternalImageToTexture(
    sourceInfo: unknown,
    destInfo: unknown,
    copySize: unknown
  ): void {
    // Converted in the order given, each member read as WebIDL reads it.
    const source = IDL.copySource(sourceInfo) as {
      source: unknown;
      flipY?: boolean;
      origin?: unknown;
    };
    const dest = IDL.copyDest(destInfo) as {
      texture: FakeTexture;
      premultipliedAlpha?: boolean;
      colorSpace?: string;
      origin?: unknown;
    };
    const size = pair(IDL.extent(copySize));
    const d = this.device;
    d.call('copyExternalImageToTexture');
    d.gpu.copies.push({
      source: source.source,
      dest,
      size,
      flipY: source.flipY,
    });
    const t = d.takeThrow('copy');
    if (t) throw t;
    const src = source.source;
    if (d.gpu.isCanvas(src)) {
      if (d.gpu.tainted.has(src as object)) {
        throw new DOMException('the canvas is tainted', 'SecurityError');
      }
      if (!d.gpu.contexts.has(src as object)) {
        throw new DOMException(
          'copyExternalImageToTexture fails extracting valid resource from the canvas',
          'OperationError'
        );
      }
    }
    if (d.takeFail('copy')) return;
    const tex = dest.texture;
    if (tex.invalid || tex.destroyed) {
      d.error({
        kind: 'validation',
        message: '[Invalid Texture] used in a copy',
      });
      return;
    }
    tex.source = d.gpu.tagOf(src);
    d.gpu.uploads.push(tex.source ?? '?');
  }
  submit(commandBuffers: unknown): void {
    const buffers = IDL.commandBuffers(commandBuffers) as GPUCommandBuffer[];
    const d = this.device;
    d.call('submit');
    const t = d.takeThrow('submit');
    if (t) throw t;
    if (d.takeFail('submit')) return;
    for (const b of buffers) {
      const pass = b.pass;
      if (!pass) continue;
      const target = pass.target;
      const frame: FakeFrame = {
        bytes: undefined,
        textures: [],
        clear: !pass.drew,
        device: d,
      };
      if (pass.drew && pass.group) {
        for (const e of pass.group.entries) {
          const r = e.resource as { buffer?: FakeBuffer } | GPUTextureView;
          if ('buffer' in r && r.buffer)
            frame.bytes = new Uint8Array(r.buffer.bytes);
          else if (r instanceof GPUTextureView) {
            const tex = r.texture;
            if (tex.invalid || tex.destroyed) {
              d.error({
                kind: 'validation',
                message: '[Invalid Texture] bound in a draw',
              });
            }
            frame.textures[e.binding - 2] = tex.source;
          }
        }
      }
      d.gpu.frames.push(frame);
      if (target?.canvas) target.canvas.shown = frame.clear ? null : frame;
    }
  }
}
bare(GPUQueue);

export class GPUShaderModule {
  readonly device: FakeDevice;
  readonly code: string;
  readonly messages: {
    type: string;
    lineNum: number;
    linePos: number;
    message: string;
  }[];
  constructor(
    device: FakeDevice,
    code: string,
    messages: GPUShaderModule['messages']
  ) {
    this.device = device;
    this.code = code;
    this.messages = messages;
  }
  getCompilationInfo(): Promise<GPUCompilationInfo> {
    const gpu = this.device.gpu;
    this.device.call('getCompilationInfo');
    if (gpu.compilationRejects !== undefined) {
      return Promise.reject(gpu.compilationRejects);
    }
    const info = new GPUCompilationInfo(
      this.messages.map((m) => new GPUCompilationMessage(m))
    );
    if (gpu.holdCompilation) {
      const d = deferred<GPUCompilationInfo>();
      gpu.heldCompilations.push({
        release: () => d.resolve(info),
        reject: d.reject,
      });
      return d.promise;
    }
    return Promise.resolve(info);
  }
}
bare(GPUShaderModule);

export class GPURenderPipeline {}
bare(GPURenderPipeline);
export class GPUBindGroupLayout {
  readonly entries: unknown[];
  constructor(entries: unknown[]) {
    this.entries = entries;
  }
}
bare(GPUBindGroupLayout);
export class GPUPipelineLayout {}
bare(GPUPipelineLayout);
export class GPUSampler {}
bare(GPUSampler);

let deviceIds = 0;

export class GPUDevice {
  readonly gpu: FakeGpu;
  readonly id = ++deviceIds;
  /** The generation the fake gave it: 1 for the first device, and so on. */
  readonly generation: number;
  readonly #queue: GPUQueue;
  readonly #lost = deferred<GPUDeviceLostInfo>();
  readonly #limits = new GPUSupportedLimits();
  /** Pushed and not popped, innermost last. */
  readonly scopes: Scope[] = [];
  /** Every pop made, in order. */
  readonly pops: FakePop[] = [];
  /** Errors made with no matching scope pushed. */
  readonly uncaptured: GPUError[] = [];
  /** Calls made after destroy(). */
  callsAfterDestroy = 0;
  destroyed = false;
  /** Which pops stay pending until the test settles them. */
  hold: (pop: FakePop) => boolean = () => false;
  readonly buffers: FakeBuffer[] = [];
  readonly textures: FakeTexture[] = [];
  readonly #fails = new Map<string, FakeError[]>();
  readonly #throws = new Map<string, unknown[]>();
  constructor(gpu: FakeGpu, generation: number) {
    this.gpu = gpu;
    this.generation = generation;
    this.#queue = new GPUQueue(this);
  }
  get queue(): GPUQueue {
    return this.#queue;
  }
  get lost(): Promise<GPUDeviceLostInfo> {
    return this.#lost.promise;
  }
  get limits(): GPUSupportedLimits {
    return this.#limits;
  }
  /** Records a call, for the order and for calls after destroy(). */
  call(name: string): void {
    if (this.destroyed) this.callsAfterDestroy++;
    this.gpu.log.push(`${this.generation}:${name}`);
    const sets = new Set(this.scopes.map((s) => s.set));
    for (const s of this.scopes) s.calls.push(name);
    for (const set of sets) set.calls.push(name);
    if (name !== 'pushErrorScope') this.#lastPush = undefined;
  }
  #lastPush: FakeSet | undefined;
  /** The next call of `name` makes this error in its scope. */
  failNext(name: string, error: FakeError): void {
    const list = this.#fails.get(name) ?? [];
    list.push(error);
    this.#fails.set(name, list);
  }
  /** The next call of `name` throws this. */
  throwNext(name: string, value: unknown): void {
    const list = this.#throws.get(name) ?? [];
    list.push(value);
    this.#throws.set(name, list);
  }
  takeThrow(name: string): unknown {
    return this.#throws.get(name)?.shift();
  }
  takeFail(name: string): boolean {
    const e = this.#fails.get(name)?.shift() ?? this.gpu.failAll(name);
    if (!e) return false;
    this.error(e);
    return true;
  }
  /** An error in the innermost pushed scope of its kind, or uncaptured. */
  error(e: FakeError): void {
    const err = new ERROR_CLASS[e.kind](e.message);
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const s = this.scopes[i]!;
      if (s.kind === e.kind) {
        s.error ??= err;
        return;
      }
    }
    this.uncaptured.push(err);
    this.gpu.uncaptured.push(err);
  }
  pushErrorScope(kind: (typeof KINDS)[number]): void {
    const prev = this.#lastPush;
    this.call('pushErrorScope');
    const set =
      prev && this.scopes.filter((s) => s.set === prev).length < 3
        ? prev
        : new FakeSet();
    this.#lastPush = set;
    if (set !== prev) this.gpu.sets.push(set);
    this.scopes.push({ kind, error: null, calls: [], set });
    this.gpu.maxScopes = Math.max(this.gpu.maxScopes, this.scopes.length);
  }
  popErrorScope(): Promise<GPUError | null> {
    this.call('popErrorScope');
    const scope = this.scopes.pop();
    if (!scope) {
      return Promise.reject(
        new DOMException('no error scope', 'OperationError')
      );
    }
    const pop = new FakePop(this, scope);
    scope.set.pops.push(pop);
    this.pops.push(pop);
    this.gpu.pops.push(pop);
    if (!this.hold(pop) && !this.gpu.hold(pop)) {
      queueMicrotask(() => {
        if (!this.destroyed) return pop.resolve();
        // As in Chromium: a destroyed device's pops resolve with null once
        // lost has resolved, after lost's reactions.
        void this.#lost.promise.then(() =>
          queueMicrotask(() => pop.resolve(null))
        );
      });
    }
    return pop.promise;
  }
  createShaderModule(descriptor: unknown): GPUShaderModule {
    const desc = IDL.shaderModule(descriptor) as { code: string };
    this.call('createShaderModule');
    const gpu = this.gpu;
    gpu.modules.push(desc.code);
    const errors = gpu.compileErrors;
    if (errors.length) {
      this.error({ kind: 'validation', message: 'Invalid ShaderModule' });
    }
    return new GPUShaderModule(this, desc.code, [
      ...gpu.compileMessages,
      ...errors,
    ]);
  }
  createBindGroupLayout(descriptor: unknown): GPUBindGroupLayout {
    const desc = IDL.bindGroupLayout(descriptor) as { entries: unknown[] };
    this.call('createBindGroupLayout');
    this.gpu.layouts.push(desc);
    return new GPUBindGroupLayout(desc.entries);
  }
  createPipelineLayout(descriptor: unknown): GPUPipelineLayout {
    const desc = IDL.pipelineLayout(descriptor);
    this.call('createPipelineLayout');
    this.gpu.pipelineLayouts.push(desc);
    return new GPUPipelineLayout();
  }
  createRenderPipelineAsync(descriptor: unknown): Promise<GPURenderPipeline> {
    const desc = IDL.renderPipeline(descriptor);
    this.call('createRenderPipelineAsync');
    const gpu = this.gpu;
    gpu.pipelines.push(desc);
    const made = () => {
      const p = new GPURenderPipeline();
      gpu.pipelineRefs.push(new WeakRef(p));
      return p;
    };
    if (gpu.holdPipeline) {
      const d = deferred<GPURenderPipeline>();
      gpu.heldPipelines.push({
        release: () => d.resolve(made()),
        reject: d.reject,
      });
      return d.promise;
    }
    if (gpu.pipelineError) return Promise.reject(gpu.pipelineError);
    return Promise.resolve(made());
  }
  createBuffer(descriptor: unknown): FakeBuffer {
    const desc = IDL.buffer(descriptor) as { size: number; usage: number };
    this.call('createBuffer');
    this.takeFail('createBuffer');
    const b = new GPUBuffer(desc.size, desc.usage);
    this.buffers.push(b);
    return b;
  }
  createSampler(descriptor?: unknown): GPUSampler {
    const desc = IDL.sampler(descriptor);
    this.call('createSampler');
    this.gpu.samplers.push(desc);
    return new GPUSampler();
  }
  createTexture(descriptor: unknown): FakeTexture {
    const raw = IDL.texture(descriptor) as {
      size: unknown;
      format: string;
      usage: number;
    };
    const desc = { ...raw, size: pair(raw.size) };
    this.call('createTexture');
    const t = this.takeThrow('createTexture');
    if (t) throw t;
    const tex = new GPUTexture(this, desc.size[0], desc.size[1], desc.usage);
    this.gpu.textureDescs.push(desc);
    if (this.takeFail('createTexture')) tex.invalid = true;
    this.textures.push(tex);
    return tex;
  }
  createBindGroup(descriptor: unknown): GPUBindGroup {
    const desc = IDL.bindGroup(descriptor) as {
      entries: { binding: number; resource: unknown }[];
    };
    this.call('createBindGroup');
    this.takeFail('createBindGroup');
    this.gpu.bindGroups++;
    return new GPUBindGroup(desc.entries);
  }
  createCommandEncoder(desc?: unknown): FakeEncoder {
    IDL.encoder(desc);
    this.call('createCommandEncoder');
    return new GPUCommandEncoder(this);
  }
  destroy(): void {
    this.call('destroy');
    if (this.destroyed) return;
    this.destroyed = true;
    // A task after destroy() in Chromium; a microtask here.
    queueMicrotask(() =>
      this.#lost.resolve(new GPUDeviceLostInfo('destroyed'))
    );
  }
  /** A loss the test causes (other code's destroy()). */
  lose(): void {
    this.destroy();
  }
  /** Resolves lost now, without destroy(): a device lost by the browser. */
  loseAtOnce(): void {
    this.destroyed = true;
    this.#lost.resolve(new GPUDeviceLostInfo('unknown'));
  }
}
bare(GPUDevice);
export type FakeDevice = GPUDevice;

export class GPUAdapter {
  readonly gpu: FakeGpu;
  consumed = false;
  constructor(gpu: FakeGpu) {
    this.gpu = gpu;
  }
  requestDevice(descriptor?: unknown): Promise<FakeDevice> {
    const desc = IDL.device(descriptor);
    const gpu = this.gpu;
    gpu.log.push('requestDevice');
    gpu.deviceRequests.push(desc);
    if (gpu.refuseDevice !== undefined) return Promise.reject(gpu.refuseDevice);
    const device = new GPUDevice(gpu, ++gpu.generations);
    gpu.devices.push(device);
    // A consumed adapter gives a device already lost (WebGPU).
    if (this.consumed || gpu.lostDevices > 0) {
      if (!this.consumed) gpu.lostDevices--;
      device.loseAtOnce();
    }
    this.consumed = true;
    if (gpu.holdDevice) {
      const d = deferred<FakeDevice>();
      gpu.heldDevices.push({
        release: () => d.resolve(device),
        reject: d.reject,
        device,
      });
      return d.promise;
    }
    return Promise.resolve(device);
  }
}
bare(GPUAdapter);

export class GPU {
  readonly #fake: FakeGpu;
  constructor(fake: FakeGpu) {
    this.#fake = fake;
  }
  requestAdapter(options?: unknown): Promise<GPUAdapter | null> {
    IDL.adapterOptions(options);
    const gpu = this.#fake;
    gpu.log.push('requestAdapter');
    gpu.adapterRequests++;
    if (gpu.holdAdapter) {
      const d = deferred<GPUAdapter | null>();
      gpu.heldAdapters.push({
        release: (none = false) => d.resolve(none ? null : new GPUAdapter(gpu)),
        reject: d.reject,
      });
      return d.promise;
    }
    if (gpu.noAdapter) return Promise.resolve(null);
    return Promise.resolve(new GPUAdapter(gpu));
  }
  getPreferredCanvasFormat(): string {
    return 'bgra8unorm';
  }
}
bare(GPU);

export class GPUCanvasContext {
  readonly gpu: FakeGpu;
  readonly canvas: HTMLCanvasElement;
  configuration: { device: FakeDevice; format: string } | null = null;
  /** What the canvas shows: the last frame drawn, or null (cleared, unconfigured). */
  shown: FakeFrame | null = null;
  #current: FakeTexture | undefined;
  constructor(gpu: FakeGpu, canvas: HTMLCanvasElement) {
    this.gpu = gpu;
    this.canvas = canvas;
  }
  configure(configuration: unknown): void {
    const desc = IDL.configuration(configuration) as {
      device: FakeDevice;
      format: string;
    };
    const d = desc.device;
    d.call('configure');
    this.gpu.configures.push(desc);
    const t = d.takeThrow('configure');
    if (t) throw t;
    if (d.takeFail('configure')) return;
    this.configuration = desc;
    this.#current = undefined;
  }
  unconfigure(): void {
    this.gpu.log.push('unconfigure');
    this.configuration = null;
    this.shown = null;
    this.#current = undefined;
  }
  getConfiguration(): { device: FakeDevice; format: string } | null {
    return this.configuration;
  }
  getCurrentTexture(): FakeTexture {
    const c = this.configuration;
    if (!c) throw new DOMException('not configured', 'InvalidStateError');
    c.device.call('getCurrentTexture');
    if (!this.#current) {
      this.#current = new GPUTexture(c.device, 1, 1, 16);
      this.#current.canvas = this;
    }
    return this.#current;
  }
}
bare(GPUCanvasContext);
export type FakeCanvasContext = GPUCanvasContext;

/**
 * A 2D context class, installed as `CanvasRenderingContext2D`: the
 * backend's captured `drawImage` is its prototype's, which copies the
 * source's tag. Every other method is a no-op, every property kept.
 */
export class Fake2d {
  readonly canvas: HTMLCanvasElement;
  lang = 'inherit';
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    // eslint-disable-next-line no-constructor-return
    return new Proxy(this, {
      get: (t, k) => {
        if (k in t) return (t as unknown as Record<PropertyKey, unknown>)[k];
        return () => {};
      },
    });
  }
  drawImage(src: unknown): void {
    const tag = FakeGpu.current?.tagOf(src);
    (this.canvas as unknown as { source?: string }).source = tag;
    FakeGpu.current?.drawImages.push(tag ?? '?');
  }
  getImageData(_x: number, _y: number, w: number, h: number): ImageData {
    return new FakeImageData(
      new Uint8ClampedArray(4 * w * h),
      w,
      h
    ) as unknown as ImageData;
  }
  createImageData(w: number, h: number): ImageData {
    return new FakeImageData(
      new Uint8ClampedArray(4 * w * h),
      w,
      h
    ) as unknown as ImageData;
  }
}

/**
 * An `ImageData` with brand-checking getters (private fields), as the
 * browser's: a getter called on a Proxy or on another object throws, and
 * runs no trap.
 */
export class FakeImageData {
  readonly #data: Uint8ClampedArray | Float16;
  readonly #width: number;
  readonly #height: number;
  readonly #colorSpace: string;
  readonly #pixelFormat: string;
  constructor(
    data: Uint8ClampedArray | Float16 | number,
    width: number,
    height?: number,
    imageSettings?: unknown
  ) {
    const settings = IDL.imageData(imageSettings) as {
      colorSpace?: string;
      pixelFormat?: string;
    };
    if (typeof data === 'number') {
      this.#width = data;
      this.#height = width;
      this.#data = new Uint8ClampedArray(4 * data * width);
    } else {
      this.#data = data;
      this.#width = width;
      this.#height = height ?? data.length / 4 / width;
    }
    this.#colorSpace = settings.colorSpace ?? 'srgb';
    this.#pixelFormat =
      settings.pixelFormat ??
      (this.#data instanceof Uint8ClampedArray
        ? 'rgba-unorm8'
        : 'rgba-float16');
  }
  get data(): Uint8ClampedArray | Float16 {
    return this.#data;
  }
  get width(): number {
    return this.#width;
  }
  get height(): number {
    return this.#height;
  }
  get colorSpace(): string {
    return this.#colorSpace;
  }
  get pixelFormat(): string {
    return this.#pixelFormat;
  }
}

/**
 * A float16 array (`Float16Array`, which every lib this repo checks with
 * does not name yet).
 */
type Float16 = ArrayBufferView & {
  readonly length: number;
  [i: number]: number;
};
const F16 = (
  globalThis as unknown as { Float16Array: new (n: number) => Float16 }
).Float16Array;

/** An ImageData whose first bytes carry a tag the fake's copy reads back. */
export function taggedImage(
  tag: string,
  width = 4,
  height = 4,
  float = false
): FakeImageData {
  const n = 4 * width * height;
  const data = float ? new F16(n) : new Uint8ClampedArray(n);
  for (let i = 0; i < tag.length && i < n - 1; i++) data[i] = tag.charCodeAt(i);
  return new FakeImageData(data, width, height);
}

/**
 * An `OffscreenCanvas` with brand-checking size getters, as the browser's
 * (happy-dom's keeps its size in plain fields), and the fake's one
 * context per canvas. Installed as the global of its name.
 */
export class FakeOffscreenCanvas {
  #width: number;
  #height: number;
  /** The tag the fake's copy reads back. */
  source: string | undefined;
  constructor(width: number, height: number) {
    this.#width = width;
    this.#height = height;
  }
  get width(): number {
    return this.#width;
  }
  set width(v: number) {
    this.#width = v;
  }
  get height(): number {
    return this.#height;
  }
  set height(v: number) {
    this.#height = v;
  }
  getContext(kind: string, settings?: unknown): unknown {
    return contextFor(FakeGpu.current!, this, kind, settings);
  }
}

/** A canvas's one context, of the kind first asked for (null for another kind). */
function contextFor(
  fake: FakeGpu,
  canvas: object,
  kind: string,
  settings?: unknown
): unknown {
  if (kind === '2d') IDL.context2d(settings);
  const had = fake.contexts.get(canvas);
  if (had) return had.kind === kind ? had.context : null;
  let context: unknown;
  if (kind === '2d') context = new Fake2d(canvas as HTMLCanvasElement);
  else if (kind === 'webgpu') {
    context = new GPUCanvasContext(fake, canvas as HTMLCanvasElement);
  } else if (
    kind === 'bitmaprenderer' ||
    kind === 'webgl2' ||
    kind === 'webgl'
  ) {
    context = { kind };
  } else return null;
  fake.contexts.set(canvas, { kind, context });
  return context;
}

/** An OffscreenCanvas carrying a tag, with a context of the given kind or none. */
export function taggedOffscreen(
  tag: string,
  kind: '2d' | 'webgl2' | 'none' = '2d',
  width = 4,
  height = 4
): FakeOffscreenCanvas {
  const c = new FakeOffscreenCanvas(width, height);
  c.source = tag;
  if (kind !== 'none') c.getContext(kind);
  return c;
}

/** A canvas carrying a tag, with a 2D context of the given kind or none. */
export function taggedCanvas(
  tag: string,
  kind: '2d' | 'bitmaprenderer' | 'webgl2' | 'webgpu' | 'none' = '2d',
  width = 4,
  height = 4
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  (c as unknown as { source: string }).source = tag;
  if (kind !== 'none') c.getContext(kind);
  return c;
}

/** The held release of a browser promise. */
interface Held {
  release(): void;
  reject(e: unknown): void;
}

/**
 * The fake's controls and records. One per test, made by `installFakeGpu()`,
 * which installs the globals; `uninstall()` takes them away.
 */
export class FakeGpu {
  static current: FakeGpu | undefined;
  readonly gpu: InstanceType<typeof GPU> = new GPU(this);
  /** Every call, as `generation:method`, and the adapter and device requests. */
  readonly log: string[] = [];
  readonly devices: FakeDevice[] = [];
  readonly pops: FakePop[] = [];
  /** Every set of three scopes pushed, in order. */
  readonly sets: FakeSet[] = [];
  readonly frames: FakeFrame[] = [];
  readonly uploads: string[] = [];
  readonly writes: Uint8Array[] = [];
  readonly drawImages: string[] = [];
  readonly copies: {
    source: unknown;
    dest: unknown;
    size: [number, number];
    flipY?: boolean;
  }[] = [];
  readonly modules: string[] = [];
  readonly layouts: unknown[] = [];
  readonly pipelineLayouts: unknown[] = [];
  readonly pipelines: unknown[] = [];
  readonly samplers: unknown[] = [];
  readonly configures: unknown[] = [];
  readonly textureDescs: unknown[] = [];
  /**
   * What the backend passed that WebIDL reads through a prototype: a
   * dictionary with one, a sequence read through an inherited iterator.
   */
  readonly inherits: string[] = [];
  readonly deviceRequests: unknown[] = [];
  readonly uncaptured: GPUError[] = [];
  readonly contexts = new WeakMap<object, { kind: string; context: unknown }>();
  readonly tainted = new WeakSet<object>();
  bindGroups = 0;
  adapterRequests = 0;
  generations = 0;
  maxScopes = 0;
  // Controls.
  noAdapter = false;
  holdAdapter = false;
  readonly heldAdapters: (Held & { release(none?: boolean): void })[] = [];
  holdDevice = false;
  readonly heldDevices: (Held & { device: FakeDevice })[] = [];
  /** requestDevice() rejects with this, while set. */
  refuseDevice: unknown = undefined;
  /** This many next devices come already lost. */
  lostDevices = 0;
  holdPipeline = false;
  readonly heldPipelines: Held[] = [];
  /** Every pipeline made, held weakly: what the backend still reaches. */
  readonly pipelineRefs: WeakRef<object>[] = [];
  pipelineError: unknown = undefined;
  holdCompilation = false;
  readonly heldCompilations: Held[] = [];
  compilationRejects: unknown = undefined;
  /** Messages every module gets; an 'error' also makes a validation error. */
  compileMessages: {
    type: string;
    lineNum: number;
    linePos: number;
    message: string;
  }[] = [];
  compileErrors: {
    type: string;
    lineNum: number;
    linePos: number;
    message: string;
  }[] = [];
  /** Which pops stay pending, on every device. */
  hold: (pop: FakePop) => boolean = () => false;
  /** Errors every call of a name makes, while set. */
  readonly failing = new Map<string, FakeError>();

  failAll(name: string): FakeError | undefined {
    return this.failing.get(name);
  }

  /** The last device given. */
  get device(): FakeDevice {
    return this.devices.at(-1)!;
  }

  isCanvas(v: unknown): boolean {
    return v instanceof HTMLCanvasElement || v instanceof FakeOffscreenCanvas;
  }

  /** The tag of a source: a canvas's `source`, or an ImageData's first bytes. */
  tagOf(src: unknown): string | undefined {
    if (src instanceof FakeImageData) {
      let s = '';
      const data = src.data;
      for (let i = 0; i < data.length && data[i]; i++) {
        s += String.fromCharCode(data[i]!);
      }
      return s;
    }
    return (src as { source?: string } | null)?.source;
  }

  /** The sets of pops not all settled yet, of a label when given. */
  pending(label?: FakePop['label']): FakeSet[] {
    return this.sets.filter(
      (s) => s.pops.length > 0 && !s.settled && (!label || s.label === label)
    );
  }

  /** Settles every pending pop with its own error. */
  releaseAll(): void {
    for (const p of this.pending()) p.resolve();
  }
}

/** A controllable clock for the deadlines: performance.now and the timers. */
export class FakeTimers {
  t = 1000;
  #timers: { at: number; fn: () => void; id: number }[] = [];
  #id = 0;
  readonly performance = { now: () => this.t };
  readonly setTimeout = (fn: () => void, ms = 0): number => {
    const id = ++this.#id;
    this.#timers.push({ at: this.t + Math.max(0, ms), fn, id });
    return id;
  };
  readonly clearTimeout = (id: number): void => {
    this.#timers = this.#timers.filter((x) => x.id !== id);
  };
  /** Timers set and not run. */
  get count(): number {
    return this.#timers.length;
  }
  /** The time the next timer is due, or undefined. */
  get next(): number | undefined {
    return this.#timers.length
      ? Math.min(...this.#timers.map((x) => x.at))
      : undefined;
  }
  /** Moves the clock on, running no timer (a frozen page). */
  move(ms: number): void {
    this.t += ms;
  }
  /** Runs every timer due now, in order (the timer's task first at a thaw). */
  runDue(): void {
    for (;;) {
      const due = this.#timers
        .filter((x) => x.at <= this.t)
        .sort((a, b) => a.at - b.at || a.id - b.id);
      const first = due[0];
      if (!first) return;
      this.#timers = this.#timers.filter((x) => x !== first);
      first.fn();
    }
  }
  /** Moves on `ms`, running each timer when its time comes, each `late` ms late. */
  advance(ms: number, late = 0): void {
    const end = this.t + ms;
    for (;;) {
      const next = this.next;
      if (next === undefined || next + late > end) break;
      this.t = Math.max(this.t, next + late);
      this.runDue();
    }
    this.t = end;
  }
}

const GLOBALS = {
  GPU,
  GPUAdapter,
  GPUDevice,
  GPUQueue,
  GPUTexture,
  GPUTextureView,
  GPUBuffer,
  GPUCommandEncoder,
  GPUCommandBuffer,
  GPURenderPassEncoder,
  GPUCanvasContext,
  GPUShaderModule,
  GPUCompilationInfo,
  GPUCompilationMessage,
  GPUError,
  GPUValidationError,
  GPUOutOfMemoryError,
  GPUInternalError,
  GPUPipelineError,
  GPUDeviceLostInfo,
  GPUSupportedLimits,
  GPUBindGroup,
  GPUBindGroupLayout,
  GPUPipelineLayout,
  GPURenderPipeline,
  GPUSampler,
  CanvasRenderingContext2D: Fake2d,
  ImageData: FakeImageData,
  OffscreenCanvas: FakeOffscreenCanvas,
};

/**
 * Installs the fake: the interfaces and usage namespaces as globals,
 * `navigator.gpu`, a `getContext` that keeps one context per canvas, and
 * the fake timers. Run before the factory, which takes its platform
 * functions then; vi.unstubAllGlobals() and vi.restoreAllMocks() take it
 * away.
 */
export function installFakeGpu(
  opts: { secure?: boolean; gpu?: boolean; timers?: boolean } = {}
): {
  fake: FakeGpu;
  timers: FakeTimers;
} {
  const fake = new FakeGpu();
  FakeGpu.current = fake;
  const timers = new FakeTimers();
  for (const [k, v] of Object.entries(GLOBALS)) vi.stubGlobal(k, v);
  vi.stubGlobal(
    'GPUTextureUsage',
    Object.freeze({
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    })
  );
  vi.stubGlobal(
    'GPUBufferUsage',
    Object.freeze({
      MAP_READ: 1,
      MAP_WRITE: 2,
      COPY_SRC: 4,
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      QUERY_RESOLVE: 512,
    })
  );
  vi.stubGlobal('isSecureContext', opts.secure ?? true);
  // A window function refuses another receiver (Illegal invocation).
  const queue = globalThis.queueMicrotask;
  vi.stubGlobal('queueMicrotask', function (this: unknown, cb: () => void) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Illegal invocation');
    }
    queue(cb);
  });
  if (opts.timers !== false) {
    vi.stubGlobal('performance', timers.performance);
    vi.stubGlobal('setTimeout', timers.setTimeout);
    vi.stubGlobal('clearTimeout', timers.clearTimeout);
  }
  if (opts.gpu !== false) {
    Object.defineProperty(navigator, 'gpu', {
      value: fake.gpu,
      configurable: true,
      enumerable: true,
    });
  }
  // A plain function, not a spy: a spy's call record keeps every canvas
  // it was called on, and the garbage-collection tests need them let go.
  realGetContext ??= Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    'getContext'
  );
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value: function getContext(
      this: HTMLCanvasElement,
      kind: string,
      settings?: unknown
    ) {
      return contextFor(fake, this, kind, settings);
    },
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return { fake, timers };
}

/** The page's own getContext, put back by uninstallFakeGpu(). */
let realGetContext: PropertyDescriptor | undefined;

/** Removes navigator.gpu and the fake getContext, which installFakeGpu() defines. */
export function uninstallFakeGpu(): void {
  delete (navigator as unknown as { gpu?: unknown }).gpu;
  if (realGetContext) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      'getContext',
      realGetContext
    );
  }
  FakeGpu.current = undefined;
}

/** The canvas context the fake made for a canvas. */
export function contextOf(
  fake: FakeGpu,
  canvas: HTMLCanvasElement
): FakeCanvasContext {
  return fake.contexts.get(canvas)!.context as FakeCanvasContext;
}

/** A float32 field of a frame's bytes. */
export function f32(frame: FakeFrame, offset: number): number {
  return new DataView(frame.bytes!.buffer).getFloat32(offset, true);
}
/** An i32 field. */
export function i32(frame: FakeFrame, offset: number): number {
  return new DataView(frame.bytes!.buffer).getInt32(offset, true);
}
/** A u32 field. */
export function u32(frame: FakeFrame, offset: number): number {
  return new DataView(frame.bytes!.buffer).getUint32(offset, true);
}
