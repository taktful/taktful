/**
 * What Chromium reads when WebIDL converts each dictionary the WGSL
 * backend could pass, measured in Chromium 158's headless shell: every
 * dictionary given a logging Proxy as its prototype, with the members it
 * requires (and the nested dictionaries, tagged too) given as its own.
 * Each tag's list is what the conversion read through the prototype, in
 * order: the members not given, and a union's `Symbol.iterator`, read
 * once. The fake's conversion (`fake-gpu.ts`) is held to it on the fake,
 * and Chromium to it in `e2e/shader-wgsl.spec.ts`.
 */
export const CHROMIUM_READS: Record<string, readonly string[]> = {
  adapterOptions: ['featureLevel', 'forceFallbackAdapter', 'powerPreference'],
  device: ['label', 'requiredFeatures', 'requiredLimits'],
  queueDescriptor: ['label'],
  texture: [
    'label',
    'dimension',
    'mipLevelCount',
    'sampleCount',
    'textureBindingViewDimension',
    'viewFormats',
  ],
  extentDict: [
    'Symbol(Symbol.iterator)',
    'depth',
    'depthOrArrayLayers',
    'height',
  ],
  view: [
    'label',
    'arrayLayerCount',
    'aspect',
    'baseArrayLayer',
    'baseMipLevel',
    'dimension',
    'format',
    'mipLevelCount',
    'swizzle',
    'usage',
  ],
  buffer: ['label', 'mappedAtCreation'],
  sampler: [
    'label',
    'addressModeU',
    'addressModeV',
    'addressModeW',
    'compare',
    'lodMaxClamp',
    'lodMinClamp',
    'magFilter',
    'maxAnisotropy',
    'minFilter',
    'mipmapFilter',
  ],
  bindGroupLayout: ['label'],
  bglEntry: ['bindingArraySize'],
  bglBuffer: ['hasDynamicOffset', 'minBindingSize', 'type'],
  bglSampler: ['type'],
  bglTexture: ['multisampled', 'sampleType', 'viewDimension'],
  bglStorage: ['access', 'viewDimension'],
  bglExternal: [],
  pipelineLayout: ['label', 'immediateSize', 'usesResourceTable'],
  bindGroup: ['label'],
  bgEntry: [],
  bufferBinding: ['offset', 'size'],
  shaderModule: ['label'],
  hint: ['layout'],
  renderPipeline: ['label'],
  vertex: ['constants', 'entryPoint'],
  vertexBuffer: ['stepMode'],
  vertexAttribute: [],
  fragment: ['constants', 'entryPoint'],
  target: ['writeMask'],
  blend: [],
  blendColor: ['dstFactor', 'operation', 'srcFactor'],
  blendAlpha: ['dstFactor', 'operation', 'srcFactor'],
  primitive: [
    'cullMode',
    'frontFace',
    'stripIndexFormat',
    'topology',
    'unclippedDepth',
  ],
  multisample: ['alphaToCoverageEnabled', 'count', 'mask'],
  depthStencil: [
    'depthBias',
    'depthBiasClamp',
    'depthBiasSlopeScale',
    'depthCompare',
    'depthWriteEnabled',
    'stencilReadMask',
    'stencilWriteMask',
  ],
  stencilBack: ['compare', 'depthFailOp', 'failOp', 'passOp'],
  stencilFront: ['compare', 'depthFailOp', 'failOp', 'passOp'],
  configuration: ['alphaMode', 'colorSpace', 'usage', 'viewFormats'],
  toneMapping: ['mode'],
  encoder: ['label'],
  renderPass: ['label', 'maxDrawCount', 'occlusionQuerySet', 'resourceTable'],
  colorAttachment: ['depthSlice', 'resolveTarget'],
  colorDict: ['Symbol(Symbol.iterator)'],
  depthStencilAttachment: [
    'depthClearValue',
    'depthLoadOp',
    'depthReadOnly',
    'depthStoreOp',
    'stencilClearValue',
    'stencilLoadOp',
    'stencilReadOnly',
    'stencilStoreOp',
  ],
  timestampWrites: ['beginningOfPassWriteIndex', 'endOfPassWriteIndex'],
  commandBuffer: ['label'],
  context2d: [
    'alpha',
    'antialias',
    'colorSpace',
    'colorType',
    'depth',
    'desynchronized',
    'failIfMajorPerformanceCaveat',
    'powerPreference',
    'premultipliedAlpha',
    'preserveDrawingBuffer',
    'stencil',
    'willReadFrequently',
    'xrCompatible',
  ],
  copySource: ['flipY'],
  origin2dDict: ['Symbol(Symbol.iterator)', 'x', 'y'],
  copyDest: ['aspect', 'mipLevel', 'colorSpace', 'premultipliedAlpha'],
  origin3dDict: ['Symbol(Symbol.iterator)', 'x', 'y', 'z'],
  copyExtent: [
    'Symbol(Symbol.iterator)',
    'depth',
    'depthOrArrayLayers',
    'height',
  ],
  imageData: ['colorSpace', 'pixelFormat'],
};

/** A tagger: `T(tag, own)` gives `own` on a prototype that logs each read under `tag`. */
export type Tagger = (tag: string, own?: object) => object;

/**
 * The tagged dictionaries, given the objects they name (a device's
 * module, layout, view, buffer, texture and canvas, or the fake's
 * stand-ins). Written once here, so the fake and Chromium are given the
 * same: the e2e test sends this function's source to the page. It uses
 * nothing from outside itself.
 */
export function shapes(
  T: Tagger,
  refs: {
    module: unknown;
    bgl: unknown;
    view: unknown;
    buffer: unknown;
    texture: unknown;
    canvas: unknown;
    device: unknown;
    querySet: unknown;
  }
): Record<string, object> {
  return {
    adapterOptions: T('adapterOptions'),
    device: T('device', { defaultQueue: T('queueDescriptor') }),
    texture: T('texture', {
      size: T('extentDict', { width: 1 }),
      format: 'rgba8unorm',
      usage: 4,
    }),
    view: T('view'),
    buffer: T('buffer', { size: 16, usage: 64 }),
    sampler: T('sampler'),
    bindGroupLayout: T('bindGroupLayout', {
      entries: [
        T('bglEntry', {
          binding: 0,
          visibility: 2,
          buffer: T('bglBuffer'),
          sampler: T('bglSampler'),
          texture: T('bglTexture'),
          storageTexture: T('bglStorage', { format: 'rgba8unorm' }),
          externalTexture: T('bglExternal'),
        }),
      ],
    }),
    pipelineLayout: T('pipelineLayout', { bindGroupLayouts: [refs.bgl] }),
    bindGroup: T('bindGroup', {
      layout: refs.bgl,
      entries: [
        T('bgEntry', {
          binding: 0,
          resource: T('bufferBinding', { buffer: refs.buffer }),
        }),
      ],
    }),
    shaderModule: T('shaderModule', {
      code: '@vertex fn v() -> @builtin(position) vec4f { return vec4f(0.0); } @fragment fn f() -> @location(0) vec4f { return vec4f(1.0); }',
      compilationHints: [T('hint', { entryPoint: 'v' })],
    }),
    renderPipeline: T('renderPipeline', {
      layout: 'auto',
      vertex: T('vertex', {
        module: refs.module,
        buffers: [
          T('vertexBuffer', {
            arrayStride: 4,
            attributes: [
              T('vertexAttribute', {
                format: 'float32',
                offset: 0,
                shaderLocation: 0,
              }),
            ],
          }),
        ],
      }),
      fragment: T('fragment', {
        module: refs.module,
        targets: [
          T('target', {
            format: 'rgba8unorm',
            blend: T('blend', {
              color: T('blendColor'),
              alpha: T('blendAlpha'),
            }),
          }),
        ],
      }),
      primitive: T('primitive'),
      multisample: T('multisample'),
      depthStencil: T('depthStencil', {
        format: 'depth24plus',
        stencilFront: T('stencilFront'),
        stencilBack: T('stencilBack'),
      }),
    }),
    configuration: T('configuration', {
      device: refs.device,
      format: 'rgba8unorm',
      toneMapping: T('toneMapping'),
    }),
    encoder: T('encoder'),
    renderPass: T('renderPass', {
      colorAttachments: [
        T('colorAttachment', {
          view: refs.view,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: T('colorDict', { r: 0, g: 0, b: 0, a: 0 }),
        }),
      ],
      depthStencilAttachment: T('depthStencilAttachment', { view: refs.view }),
      timestampWrites: T('timestampWrites', { querySet: refs.querySet }),
    }),
    commandBuffer: T('commandBuffer'),
    context2d: T('context2d'),
    copySource: T('copySource', {
      source: refs.canvas,
      origin: T('origin2dDict'),
    }),
    copyDest: T('copyDest', {
      texture: refs.texture,
      origin: T('origin3dDict'),
    }),
    copyExtent: T('copyExtent', { width: 1 }),
    imageData: T('imageData'),
  };
}

/** A tagger whose reads go to `log`, by tag; sent to the page as source too. */
export function tagger(log: Record<string, string[]>): Tagger {
  return (tag, own = {}) => {
    const reads = (log[tag] ??= []);
    const proto = new Proxy(Object.create(null) as object, {
      get(_t, k) {
        reads.push(String(k));
        return undefined;
      },
    });
    return Object.assign(Object.create(proto) as object, own);
  };
}
