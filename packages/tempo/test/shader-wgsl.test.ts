import { setImmediate as nextTask } from 'node:timers';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createProgram,
  drawTarget,
  fromTo,
  set,
  TempoError,
  to,
} from '../src/index.ts';
import { WgslBackend } from '../src/shader-wgsl.ts';
import {
  createWgslShader,
  imageTexture,
  pathTexture,
  svgTexture,
  textTexture,
} from '../src/shader.ts';
import { KINDS_OF } from '../src/shader-textures.ts';
import {
  contextOf,
  DICTIONARY_MEMBERS,
  f32,
  Fake2d,
  GPUAdapter,
  GPUCompilationInfo,
  GPUCompilationMessage,
  GPUError,
  GPUPipelineError,
  GPUQueue,
  GPUValidationError,
  i32,
  IDL,
  taggedCanvas,
  taggedImage,
  taggedOffscreen,
} from './support/fake-gpu.ts';
import { CHROMIUM_READS, shapes, tagger } from './support/webidl-reads.ts';
import {
  backends,
  flush,
  FRAGMENT,
  gpuTexture,
  make,
  OFFSETS,
  ready,
  setUp,
  tearDown,
  thrown,
  verdictOf,
  type Env,
  type GpuTexture,
  type Made,
} from './support/wgsl-harness.ts';

// §6.21, the WGSL backend with a fake WebGPU (§5.11.3). The pixels
// themselves are checked in Chromium's headless shell
// (e2e/shader-wgsl.spec.ts).

let env: Env;
beforeEach(() => {
  env = setUp();
});
afterEach(() => tearDown());

describe('creation and load() (§5.11.3)', () => {
  test('the factory takes no device and draws nothing; load() gets one and draws once', async () => {
    const { shader, canvas, tex } = make();
    expect(env.fake.adapterRequests).toBe(0);
    expect(env.fake.frames).toEqual([]);
    expect(shader.failure?.message).toBe(
      'shader: waiting for load(), which gets the WebGPU device'
    );
    await ready(shader);
    expect(env.fake.adapterRequests).toBe(1);
    expect(env.fake.frames.length).toBe(1);
    expect(shader.failure).toBeUndefined();
    // Rasterised ahead by load() and dropped (a custom canvas is never
    // kept), then by the first draw.
    expect(tex.calls).toEqual(['A', 'A']);
    const frame = env.fake.frames[0]!;
    expect(frame.textures).toEqual(['A']);
    expect(f32(frame, OFFSETS.glow)).toBe(0.5);
    expect(i32(frame, OFFSETS.k)).toBe(1);
    expect(contextOf(env.fake, canvas).shown).toBe(frame);
    expect(await verdictOf(shader)).toBeUndefined();
  });
});

// ---- helpers for this file ----------------------------------------------

const FRAGMENT2 = `struct Uniforms { glow: f32 }
@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return (textureSampleLevel(a, smp, uv, 0.0) + textureSampleLevel(b, smp, uv, 0.0)) * u.glow;
}`;

/** A shader with two textures, a and b. */
function make2(
  opts: {
    a?: GpuTexture;
    b?: GpuTexture;
    sources?: [string, string];
    onError?: (e: TempoError) => void;
  } = {}
) {
  const a = opts.a ?? gpuTexture();
  const b = opts.b ?? gpuTexture();
  const errors: TempoError[] = [];
  const canvas = document.createElement('canvas');
  const shader = createWgslShader({
    canvas,
    width: 8,
    height: 8,
    fragment: FRAGMENT2,
    uniforms: { glow: 1 },
    textures: {
      a: { texture: a, source: opts.sources?.[0] ?? 'A' },
      b: { texture: b, source: opts.sources?.[1] ?? 'B' },
    },
    onError: opts.onError ?? ((e) => void errors.push(e)),
  });
  return { shader, canvas, a, b, errors };
}

const fail = (message = 'boom') => ({ kind: 'validation' as const, message });

/** Settles the pending pops of a label, oldest first, each with its own error. */
function release(label?: Parameters<Env['fake']['pending']>[0]): void {
  for (const p of env.fake.pending(label)) p.resolve();
}

describe('the factory, load() and the first draw (§5.11.3, §5.11.1 Loading)', () => {
  test('a set() before load() gives onError the waiting failure itself and assigns', () => {
    const { shader, errors } = make();
    const waiting = shader.failure;
    shader.set({ glow: 0.25 });
    expect(shader.glow).toBe(0.25);
    expect(errors).toEqual([waiting]);
    expect(shader.failure).toBe(waiting);
    expect(env.fake.adapterRequests).toBe(0);
  });

  test('a write before load() throws a draw error with the waiting failure as cause', () => {
    const { shader } = make();
    const program = createProgram();
    program.place(to(shader, { glow: 1, duration: 100 }), { at: 0 });
    const e = thrown(() => program.write(50)) as TempoError;
    expect(e.code).toBe('draw');
    expect(e.cause).toBe(shader.failure);
  });

  test('two load() calls made together ask for one adapter and one device and draw once', async () => {
    const { shader } = make();
    const p = Promise.all([shader.load(), shader.load()]);
    await flush();
    await p;
    expect(env.fake.adapterRequests).toBe(1);
    expect(env.fake.devices.length).toBe(1);
    expect(env.fake.frames.filter((f) => !f.clear).length).toBe(1);
  });

  test('a load() after the first draw that succeeded draws nothing', async () => {
    const { shader } = make();
    await ready(shader);
    const frames = env.fake.frames.length;
    await ready(shader);
    expect(env.fake.frames.length).toBe(frames);
  });

  test('the callers that wait on the first draw: a first draw that fails late rejects both, with the same failure, and onError is not called', async () => {
    const { shader, errors } = make();
    env.fake.hold = (p) => p.label === 'draw';
    const both = Promise.allSettled([shader.load(), shader.load()]);
    await flush();
    const pop = env.fake.pending('draw')[0]!;
    pop.resolve(new GPUValidationError('late'));
    const [r1, r2] = (await both) as PromiseRejectedResult[];
    expect(r1!.status).toBe('rejected');
    expect(r1!.reason).toBe(r2!.reason);
    expect((r1!.reason as TempoError).message).toBe(
      'shader: GPU validation error: late'
    );
    expect(errors).toEqual([]);
  });

  test("a call with a source error of its own rejects with it, the other with the draw's failure, and onError is not called", async () => {
    const tex = gpuTexture();
    const own = new Error('no such image');
    // Read once, when the shader is made.
    tex.load = (s) => (s === 'bad' ? Promise.reject(own) : Promise.resolve());
    const { shader, errors } = make({ tex });
    env.fake.hold = (p) => p.label === 'draw';
    const both = Promise.allSettled([
      shader.load({ tex: 'bad' }),
      shader.load(),
    ]);
    await flush();
    env.fake.pending('draw')[0]!.resolve(new GPUValidationError('late'));
    const [r1, r2] = (await both) as PromiseRejectedResult[];
    expect(r1!.reason).toBe(own);
    expect((r2!.reason as TempoError).message).toBe(
      'shader: GPU validation error: late'
    );
    expect(errors).toEqual([]);
  });

  for (const order of ['a first', 'b first'] as const) {
    test(`two waiting sources, load({ a }) and load({ b }), ${order}: the first resolves before the draw and draws nothing; the second draws, and rejects when it fails late; a later load() draws again`, async () => {
      const a = gpuTexture({ waiting: ['A'] });
      const b = gpuTexture({ waiting: ['B'] });
      const { shader, errors } = make2({ a, b });
      expect(shader.failure?.message).toMatch(
        /texture a is waiting for its source: A is not loaded/
      );
      expect(shader.failure?.cause).toBeInstanceOf(Error);
      const la = shader.load({ a: 'A' });
      const lb = shader.load({ b: 'B' });
      await flush();
      env.fake.hold = (p) => p.label === 'draw';
      const [first, second, firstP, secondP] =
        order === 'a first' ? [a, b, la, lb] : [b, a, lb, la];
      first.finish(order === 'a first' ? 'A' : 'B');
      await flush();
      await expect(firstP).resolves.toBeUndefined();
      expect(env.fake.frames.length).toBe(0);
      second.finish(order === 'a first' ? 'B' : 'A');
      await flush();
      expect(env.fake.pending('draw').length).toBe(1);
      env.fake.pending('draw')[0]!.resolve(new GPUValidationError('late'));
      await expect(secondP).rejects.toMatchObject({
        message: 'shader: GPU validation error: late',
      });
      expect(errors).toEqual([]);
      // The waiting failure stands: a later load() draws again.
      env.fake.hold = () => false;
      const draws = env.fake.frames.length;
      await ready(shader);
      expect(env.fake.frames.length).toBe(draws + 1);
      expect(shader.failure).toBeUndefined();
    });
  }

  test("a first draw A that succeeds late after a draw B has thrown ends the waiting failure and keeps B's; a later load() draws nothing", async () => {
    const tex = gpuTexture();
    const { shader, errors } = make({ tex });
    env.fake.hold = (p) => p.label === 'draw';
    const l = shader.load();
    await flush();
    const popA = env.fake.pending('draw')[0]!;
    tex.hook = (s) => {
      if (s === 'B') throw new Error('B throws');
    };
    shader.set({ tex: 'B' });
    const bFailure = shader.failure;
    expect(bFailure?.message).toBe('shader: B throws');
    popA.resolve(null);
    await flush();
    await l;
    expect(shader.failure).toBe(bFailure);
    expect(errors).toEqual([bFailure]);
    const frames = env.fake.frames.length;
    await ready(shader);
    expect(env.fake.frames.length).toBe(frames);
  });

  test("the header follows a newline, so a source ending in a line comment keeps it; the vertex entryPoint is tempo_vertex; the fragment has the module, one target of the canvas's format, no entryPoint", async () => {
    const shader = createWgslShader({
      width: 4,
      height: 4,
      fragment:
        '@fragment fn f() -> @location(0) vec4f { return vec4f(1.0); } // end',
    });
    await ready(shader);
    const code = env.fake.modules[0]!;
    expect(code).toMatch(/\/\/ end\nconst resolution = vec2f\(4\.0, 4\.0\);/);
    const desc = env.fake.pipelines[0] as {
      vertex: { entryPoint: string; module: unknown };
      fragment: {
        module: unknown;
        targets: { format: string }[];
        entryPoint?: string;
      };
    };
    expect(desc.vertex.entryPoint).toBe('tempo_vertex');
    expect(desc.fragment.targets).toEqual([{ format: 'bgra8unorm' }]);
    expect('entryPoint' in desc.fragment).toBe(false);
    expect(desc.fragment.module).toBe(desc.vertex.module);
  });
});

describe('build errors (§5.11.3, Making one, load())', () => {
  const base = () => ({
    width: 4,
    height: 4,
    fragment: FRAGMENT,
    uniforms: { glow: 0, time: 0, tint: '#fff', k: 0 },
    textures: { tex: { texture: gpuTexture(), source: '' } },
  });
  const buildOf = (o: Record<string, unknown>) => {
    const e = thrown(() => createWgslShader(o as never)) as TempoError;
    expect(e).toBeInstanceOf(TempoError);
    expect(e.code).toBe('build');
    return e.message;
  };

  test('no navigator.gpu: build, saying when the page is not a secure context', () => {
    tearDown();
    env = setUp({ gpu: false, secure: false });
    expect(buildOf(base())).toMatch(/needs a secure context/);
    tearDown();
    env = setUp({ gpu: false, secure: true });
    expect(buildOf(base())).toMatch(/this browser has no WebGPU/);
    expect(env.fake.adapterRequests).toBe(0);
  });

  const sources: [string, string, RegExp][] = [
    [
      'a bool',
      'struct Uniforms { on: bool }',
      /field on: a uniform buffer cannot hold a bool/,
    ],
    ['an f16', 'struct Uniforms { h: f16 }', /f16 needs the shader-f16/],
    ['a vec2i', 'struct Uniforms { v: vec2i }', /integer vectors/],
    ['a mat2x2f', 'struct Uniforms { m: mat2x2f }', /matrices/],
    ['an array', 'struct Uniforms { a: array<f32, 2> }', /arrays/],
    ['an @align', 'struct Uniforms { @align(16) a: f32 }', /cannot read/],
    ['an empty struct Uniforms {}', 'struct Uniforms {}', /is empty/],
    [
      'a second struct Uniforms',
      'struct Uniforms { a: f32 } struct Uniforms { b: f32 }',
      /second declaration named Uniforms/,
    ],
    ['@binding', '@binding(0) var<private> x: f32;', /binding attribute/],
    ['@ group(0)', '@ group(0) var<private> x: f32;', /group attribute/],
    [
      '@ /* c */ binding',
      '@ /* c */ binding(1) var<private> x: f32;',
      /binding attribute/,
    ],
    ['alias i32 = f32;', 'alias i32 = f32;', /declares alias i32/],
    ['const vec2f = 1;', 'const vec2f = 1;', /declares const vec2f/],
    ['alias sampler = f32;', 'alias sampler = f32;', /declares alias sampler/],
    ['const uniform = 1;', 'const uniform = 1;', /declares const uniform/],
    [
      'a module-scope resolution',
      'const resolution = 1;',
      /declares const resolution/,
    ],
    ['a module-scope u', 'var<private> u: f32;', /declares var u/],
    ['a module-scope tempo_x', 'fn tempo_x() {}', /declares fn tempo_x/],
  ];
  for (const [what, source, message] of sources) {
    test(`${what} in the source`, () => {
      expect(
        buildOf({
          width: 4,
          height: 4,
          fragment: `${source}\n@fragment fn f() -> @location(0) vec4f { return vec4f(); }`,
        })
      ).toMatch(message);
    });
  }

  for (const name of [
    'u',
    'smp',
    'tempo_x',
    '__x',
    'é',
    'i32',
    'sampler',
    'texture_2d',
    'uniform',
  ]) {
    test(`a texture named ${name}, the error naming the option`, () => {
      expect(
        buildOf({
          width: 4,
          height: 4,
          fragment:
            '@fragment fn f() -> @location(0) vec4f { return vec4f(); }',
          textures: { [name]: { texture: gpuTexture(), source: '' } },
        })
      ).toContain(`textures.${name}`);
    });
  }

  test('a module-scope declaration named after a texture, naming the declaration', () => {
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment:
          'const title = 1.0;\n@fragment fn f() -> @location(0) vec4f { return vec4f(); }',
        textures: { title: { texture: gpuTexture(), source: '' } },
      })
    ).toMatch(/declares title at module scope, the name of textures\.title/);
  });

  test('17 textures, a struct over 65536 bytes, a width of 8193, a built-in texture over 8192', () => {
    const textures = Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [
        `t${i}`,
        { texture: gpuTexture(), source: '' },
      ])
    );
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: '@fragment fn f() -> @location(0) vec4f { return vec4f(); }',
        textures,
      })
    ).toMatch(
      /17 textures, over WebGPU's maxSampledTexturesPerShaderStage of 16/
    );
    const fields = Array.from({ length: 4097 }, (_, i) => `f${i}: vec4f`).join(
      ', '
    );
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: `struct Uniforms { ${fields} }`,
      })
    ).toMatch(/over WebGPU's maxUniformBufferBindingSize of 65536/);
    expect(buildOf({ ...base(), width: 8193 })).toMatch(
      /width 8193 is over WebGPU's maxTextureDimension2D of 8192/
    );
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: '@fragment fn f() -> @location(0) vec4f { return vec4f(); }',
        textures: {
          big: {
            texture: pathTexture({ width: 9000, height: 10 }),
            source: '',
          },
        },
      })
    ).toMatch(
      /texture big: 9000×10 is over WebGPU's maxTextureDimension2D of 8192/
    );
  });

  test("a canvas with a configured WebGPU context, one with a 2D context, and another shader's are refused; a factory that throws makes no context", () => {
    const configured = document.createElement('canvas');
    const ctx = configured.getContext('webgpu' as never) as unknown as {
      configuration: unknown;
    };
    ctx.configuration = { device: {}, format: 'bgra8unorm' };
    expect(buildOf({ ...base(), canvas: configured })).toMatch(/is configured/);
    const flat = document.createElement('canvas');
    flat.getContext('2d');
    expect(buildOf({ ...base(), canvas: flat })).toMatch(
      /gives no WebGPU context/
    );
    const { canvas } = make();
    expect(buildOf({ ...base(), canvas })).toMatch(/belongs to another shader/);
    const fresh = document.createElement('canvas');
    buildOf({ ...base(), canvas: fresh, uniforms: { glow: 0 } });
    expect(env.fake.contexts.has(fresh)).toBe(false);
  });

  test("§5.11.1's list: refused names, a uniform not given or not declared, one name under both, a translucent vec3, a NaN, a u32 out of range", () => {
    const f =
      'struct Uniforms { glow: f32, tint: vec3f, n: u32 }\n@fragment fn f() -> @location(0) vec4f { return vec4f(); }';
    const ok = { glow: 0, tint: '#fff', n: 0 };
    for (const name of [
      'then',
      'duration',
      'constructor',
      'canvas',
      'resolution',
    ]) {
      expect(
        buildOf({
          width: 4,
          height: 4,
          fragment: `struct Uniforms { ${name}: f32 }`,
          uniforms: { [name]: 0 },
        })
      ).toMatch(/the name is refused/);
    }
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: f,
        uniforms: { glow: 0, tint: '#fff' },
      })
    ).toMatch(/uniform n is declared and not given/);
    expect(
      buildOf({ width: 4, height: 4, fragment: f, uniforms: { ...ok, x: 1 } })
    ).toMatch(/declares no uniform x/);
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: f,
        uniforms: { ...ok, tint: '#fff8' },
      })
    ).toMatch(/translucent/);
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: f,
        uniforms: { ...ok, glow: NaN },
      })
    ).toMatch(/not finite/);
    expect(
      buildOf({ width: 4, height: 4, fragment: f, uniforms: { ...ok, n: -1 } })
    ).toMatch(/outside 0 to 2³² − 1/);
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: f,
        uniforms: { ...ok, glow: {} },
      })
    ).toMatch(/takes a number, not an object/);
    expect(
      buildOf({
        width: 4,
        height: 4,
        fragment: f,
        uniforms: ok,
        textures: { glow: { texture: gpuTexture(), source: '' } },
      })
    ).toMatch(/glow/);
  });

  test('a compile message, a pipeline that fails, no adapter and a device refused each reject every load() with one build error; the waiting failure stays', async () => {
    const cases: [string, () => void, RegExp][] = [
      [
        'compile',
        () =>
          (env.fake.compileErrors = [
            {
              type: 'error',
              lineNum: 4,
              linePos: 21,
              message: "unresolved value 'nope'",
            },
          ]),
        /4:21 unresolved value 'nope'/,
      ],
      [
        'pipeline',
        () => (env.fake.pipelineError = new GPUPipelineError('bad pipeline')),
        /the render pipeline was refused: bad pipeline/,
      ],
      ['adapter', () => (env.fake.noAdapter = true), /no WebGPU adapter/],
      [
        'device',
        () => (env.fake.refuseDevice = new Error('no device')),
        /gave no WebGPU device: no device/,
      ],
    ];
    for (const [, arrange, message] of cases) {
      tearDown();
      env = setUp();
      arrange();
      const { shader } = make();
      const waiting = shader.failure;
      const all = Promise.allSettled([shader.load(), shader.load()]);
      await flush();
      const [r1, r2] = (await all) as PromiseRejectedResult[];
      expect(r1!.reason).toBe(r2!.reason);
      expect((r1!.reason as TempoError).code).toBe('build');
      expect((r1!.reason as TempoError).message).toMatch(message);
      await expect(shader.load()).rejects.toBe(r1!.reason);
      expect(shader.failure).toBe(waiting);
    }
  });

  test("a compile message's line is the author's when the fragment ends its lines with each of WGSL's line breaks (lone CR, VT, NEL…), and the header's past them", async () => {
    for (const br of [
      '\n',
      '\r',
      '\r\n',
      '\v',
      '\f',
      '\u0085',
      '\u2028',
      '\u2029',
    ]) {
      tearDown();
      env = setUp();
      // Four lines of the author's: line 3 has the error, line 6 is the
      // header's second line.
      env.fake.compileErrors = [
        { type: 'error', lineNum: 3, linePos: 5, message: 'here' },
        { type: 'error', lineNum: 6, linePos: 1, message: 'there' },
      ];
      const shader = createWgslShader({
        width: 4,
        height: 4,
        fragment: [
          '// a',
          '// b',
          '@fragment fn main() -> @location(0) vec4f { return nope; }',
          '// d',
        ].join(br),
      });
      const e = (await shader.load().catch((x: unknown) => x)) as TempoError;
      expect(e.message).toBe(
        "shader: the WGSL module does not compile:\n3:5 here\n6:1 there (in the shader's header, its line 2)"
      );
    }
  });

  test("a fragment that ends with a line break: a lone CR and the header's newline are one CR LF, so the header's first line follows the author's last; any other break ends an empty line of the author's", async () => {
    for (const br of [
      '\r',
      '\n',
      '\r\n',
      '\v',
      '\f',
      '\u0085',
      '\u2028',
      '\u2029',
    ]) {
      tearDown();
      env = setUp();
      // Line 5 is the header's first after a lone CR, the author's own
      // empty line after any other break.
      env.fake.compileErrors = [
        { type: 'error', lineNum: 5, linePos: 1, message: 'here' },
        { type: 'error', lineNum: 6, linePos: 1, message: 'there' },
      ];
      const shader = createWgslShader({
        width: 4,
        height: 4,
        fragment:
          [
            '// a',
            '// b',
            '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
            '// d',
          ].join(br) + br,
      });
      const e = (await shader.load().catch((x: unknown) => x)) as TempoError;
      expect(e.message).toBe(
        br === '\r'
          ? "shader: the WGSL module does not compile:\n5:1 here (in the shader's header, its line 1)\n6:1 there (in the shader's header, its line 2)"
          : "shader: the WGSL module does not compile:\n5:1 here\n6:1 there (in the shader's header, its line 1)"
      );
    }
  });

  test('a load() given no source while requestAdapter() is pending waits, and rejects with the build error when it gives null', async () => {
    env.fake.holdAdapter = true;
    const { shader } = make();
    let settled = false;
    const p = shader.load().finally(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    env.fake.heldAdapters[0]!.release(true);
    await flush();
    await expect(p).rejects.toMatchObject({
      code: 'build',
      message: expect.stringMatching(/no WebGPU adapter/),
    });
  });

  test("the setup's order: the module inside the setup's scopes, the layouts before the pipeline that is given them; an invalid module's error, given both as a message and in the scope, rejects with the message's line:column; nothing reaches uncapturederror", async () => {
    env.fake.compileErrors = [
      {
        type: 'error',
        lineNum: 3,
        linePos: 9,
        message: "unresolved value 'x'",
      },
    ];
    const { shader } = make();
    const p = shader.load();
    await flush();
    await expect(p).rejects.toMatchObject({
      message: expect.stringMatching(
        /^shader: the WGSL module does not compile:\n3:9 unresolved value 'x'$/
      ),
    });
    const log = env.fake.log.filter((x) => x.startsWith('1:'));
    expect(log.slice(0, 11)).toEqual([
      '1:pushErrorScope',
      '1:pushErrorScope',
      '1:pushErrorScope',
      '1:createShaderModule',
      '1:createBindGroupLayout',
      '1:createPipelineLayout',
      '1:createRenderPipelineAsync',
      '1:configure',
      '1:createBuffer',
      '1:createSampler',
      '1:popErrorScope',
    ]);
    expect(env.fake.uncaptured).toEqual([]);
  });
});

describe('GPU errors after the draw (§5.11.3, Drawing; §5.11.1, Late errors)', () => {
  test("a scope's error after a draw: failure stays undefined until it settles, then is the failed-draw failure with the error as cause; the verdict is that failure; the canvas is cleared", async () => {
    const { shader, canvas, errors } = make();
    await ready(shader);
    env.fake.device.failNext('writeBuffer', fail('bad write'));
    shader.set({ glow: 0.9 });
    const v = verdictOf(shader);
    expect(shader.failure).toBeUndefined();
    expect(contextOf(env.fake, canvas).shown).not.toBeNull();
    await flush();
    const f = shader.failure!;
    expect(f.message).toBe('shader: GPU validation error: bad write');
    expect(f.code).toBe('draw');
    expect(f.cause).toBeInstanceOf(GPUValidationError);
    expect(await v).toBe(f);
    expect(contextOf(env.fake, canvas).shown).toBeNull();
    expect(errors).toEqual([f]);
  });

  test("an upload whose own scope gave the error is uploaded again by the next draw; one confirmed before the draw's own scope failed is not", async () => {
    const { shader } = make();
    await ready(shader);
    env.fake.device.failNext('copy', fail('bad copy'));
    shader.set({ tex: 'B' });
    await flush();
    expect(shader.failure?.message).toBe(
      'shader: GPU validation error: bad copy'
    );
    const uploads = env.fake.uploads.length;
    shader.set({ tex: 'B' });
    await flush();
    expect(env.fake.uploads.length).toBe(uploads + 1);
    expect(shader.failure).toBeUndefined();
    // Confirmed, then a writeBuffer() that fails: not copied again.
    shader.set({ tex: 'C' });
    await flush();
    env.fake.device.failNext('writeBuffer', fail());
    shader.set({ glow: 0.1 });
    await flush();
    expect(shader.failure).toBeDefined();
    const after = env.fake.uploads.length;
    shader.set({ glow: 0.2 });
    await flush();
    expect(env.fake.uploads.length).toBe(after);
    expect(shader.failure).toBeUndefined();
  });

  test('onError once for an error repeated at every frame, again after a draw that succeeded in between, twice for two messages; a draw that settles clean ends the failure; the buffer is written in full at every draw', async () => {
    const { shader, errors } = make();
    await ready(shader);
    const program = createProgram();
    program.place(
      fromTo(shader, { time: 0 }, { time: 10, duration: 1000, ease: 'linear' }),
      { at: 0 }
    );
    env.fake.failing.set('writeBuffer', fail('same'));
    for (let t = 0; t <= 100; t += 20) program.write(t);
    await flush();
    expect(errors.length).toBe(1);
    env.fake.failing.delete('writeBuffer');
    program.write(120);
    await flush();
    expect(shader.failure).toBeUndefined();
    env.fake.failing.set('writeBuffer', fail('same'));
    program.write(140);
    await flush();
    expect(errors.length).toBe(2);
    env.fake.failing.set('writeBuffer', fail('other'));
    program.write(160);
    await flush();
    expect(errors.length).toBe(3);
    expect(errors.map((e) => e.message)).toEqual([
      'shader: GPU validation error: same',
      'shader: GPU validation error: same',
      'shader: GPU validation error: other',
    ]);
    env.fake.failing.delete('writeBuffer');
    const before = env.fake.writes.length;
    program.write(180);
    program.write(200);
    await flush();
    expect(env.fake.writes.length).toBe(before + 2);
    for (const w of env.fake.writes) expect(w.length).toBe(48);
  });
});

describe('order (§5.11.1, Late errors)', () => {
  test("draw N's pops resolved after N+1's, N failing and N+1 clean: no failure is left, N's goes to onError only, N's verdict is its failure and N+1's undefined", async () => {
    const { shader, errors } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'draw';
    env.fake.device.failNext('writeBuffer', fail('N'));
    shader.set({ glow: 0.1 });
    const vN = verdictOf(shader);
    shader.set({ glow: 0.2 });
    const vN1 = verdictOf(shader);
    const [setN, setN1] = env.fake.pending('draw');
    setN1!.resolve();
    await flush();
    setN!.resolve();
    await flush();
    expect(shader.failure).toBeUndefined();
    const fN = await vN;
    expect(fN?.message).toBe('shader: GPU validation error: N');
    expect(await vN1).toBeUndefined();
    expect(errors).toEqual([fN]);
  });

  test("a draw that throws in step 3 is applied in order, its own pops drained with no deadline entry; an earlier draw's late success does not end a later draw's thrown failure", async () => {
    const backend = backends();
    const { shader, errors } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'draw';
    shader.set({ glow: 0.1 });
    const vN = verdictOf(shader);
    env.fake.device.throwNext('writeBuffer', new Error('writes throw'));
    shader.set({ glow: 0.2 });
    const thrownF = shader.failure!;
    expect(thrownF.message).toBe('shader: writes throw');
    expect(errors).toEqual([thrownF]);
    // N's own entry only; the thrown draw's pops are drained.
    expect(backend().deadlinesForTest).toBe(1);
    expect(env.fake.device.scopes.length).toBe(0);
    release('draw');
    await flush();
    expect(await vN).toBeUndefined();
    expect(shader.failure).toBe(thrownF);
  });
});

describe('uploads (§5.11.3, Uploads)', () => {
  test("draw A's upload fails late and draw B, made before it settles, reuses it: B's verdict is A's failure, the canvas is cleared, and draw C uploads again", async () => {
    const { shader, canvas } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'upload';
    env.fake.device.failNext('copy', fail('bad copy'));
    shader.set({ tex: 'X' });
    const vA = verdictOf(shader);
    shader.set({ glow: 0.3 });
    const vB = verdictOf(shader);
    const uploads = env.fake.uploads.length;
    env.fake.hold = () => false;
    release('upload');
    await flush();
    const f = await vA;
    expect(f?.message).toBe('shader: GPU validation error: bad copy');
    expect(await vB).toBe(f);
    expect(contextOf(env.fake, canvas).shown).toBeNull();
    shader.set({ glow: 0.4 });
    await flush();
    expect(env.fake.uploads.length).toBe(uploads + 1);
    expect(await verdictOf(shader)).toBeUndefined();
  });

  test("A's late outcome after the texture holds another upload changes nothing", async () => {
    const { shader } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'upload';
    env.fake.device.failNext('copy', fail('bad copy'));
    shader.set({ tex: 'X' });
    const xSet = env.fake.pending('upload')[0]!;
    shader.set({ tex: 'Y' });
    const ySet = env.fake.pending('upload')[1]!;
    ySet.resolve();
    xSet.resolve();
    await flush();
    env.fake.hold = () => false;
    const uploads = env.fake.uploads.length;
    shader.set({ glow: 0.7 });
    await flush();
    // Y's upload stands: not copied again.
    expect(env.fake.uploads.length).toBe(uploads);
    expect(await verdictOf(shader)).toBeUndefined();
  });

  test('a source A at 2×2, then B at 4×2 whose copy throws after its new texture is made, then A: the third draw copies A into a new texture, and its verdict is undefined', async () => {
    const tex = gpuTexture({ size: (s) => (s === 'B' ? [4, 2] : [2, 2]) });
    const { shader } = make({ tex });
    await ready(shader);
    env.fake.device.throwNext(
      'copy',
      new DOMException('tainted', 'SecurityError')
    );
    shader.set({ tex: 'B' });
    expect(shader.failure?.message).toBe('shader: tainted');
    const copies = env.fake.copies.length;
    shader.set({ tex: 'A' });
    await flush();
    expect(env.fake.copies.length).toBe(copies + 1);
    expect(await verdictOf(shader)).toBeUndefined();
    expect(env.fake.frames.at(-1)!.textures).toEqual(['A']);
  });

  test('A uploaded and confirmed, then B at the same size whose copy throws, then A: the third draw copies A again', async () => {
    const { shader } = make();
    await ready(shader);
    env.fake.device.throwNext(
      'copy',
      new DOMException('tainted', 'SecurityError')
    );
    shader.set({ tex: 'B' });
    const uploads = env.fake.uploads.length;
    shader.set({ tex: 'A' });
    await flush();
    expect(env.fake.uploads.length).toBe(uploads + 1);
    expect(await verdictOf(shader)).toBeUndefined();
  });

  test("A confirmed at 2×2, then B at 4×2 whose createView() throws with the new texture's pops held, then A: A is copied again into A's texture, settles without waiting on B's allocation, past the deadline too; B's texture is destroyed and has no deadline entry", async () => {
    const backend = backends();
    const tex = gpuTexture({ size: (s) => (s === 'B' ? [4, 2] : [2, 2]) });
    const { shader } = make({ tex });
    await ready(shader);
    const aTexture = env.fake.device.textures.at(-1)!;
    env.fake.hold = (p) => p.label === 'alloc';
    env.fake.device.throwNext('createView', new TypeError('bad view'));
    shader.set({ tex: 'B' });
    expect(shader.failure?.message).toBe('shader: bad view');
    const bTexture = env.fake.device.textures.at(-1)!;
    expect(bTexture).not.toBe(aTexture);
    expect(bTexture.destroyed).toBe(true);
    expect(backend().deadlinesForTest).toBe(0);
    const copies = env.fake.copies.length;
    shader.set({ tex: 'A' });
    const v = verdictOf(shader);
    expect(env.fake.copies.length).toBe(copies + 1);
    expect((env.fake.copies.at(-1)!.dest as { texture: unknown }).texture).toBe(
      aTexture
    );
    await flush();
    expect(await v).toBeUndefined();
    env.timers.advance(12_000);
    await flush();
    expect(await verdictOf(shader)).toBe(undefined);
    expect(shader.failure).toBeUndefined();
    expect(backend().deadlinesForTest).toBe(0);
  });
});

describe('scopes (§5.11.3, Drawing)', () => {
  test("a createTexture() or createView() that throws in an allocation leaves no scope pushed, and a later call's error reaches its own scope", async () => {
    for (const call of ['createTexture', 'createView'] as const) {
      tearDown();
      env = setUp();
      const tex = gpuTexture({ size: (s) => (s === 'B' ? [8, 8] : [4, 4]) });
      const { shader } = make({ tex });
      await ready(shader);
      env.fake.device.throwNext(call, new TypeError('refused'));
      shader.set({ tex: 'B' });
      expect(env.fake.device.scopes.length).toBe(0);
      expect(shader.failure?.message).toBe('shader: refused');
      env.fake.device.failNext('copy', fail('later'));
      shader.set({ tex: 'B' });
      await flush();
      expect(shader.failure?.message).toBe(
        'shader: GPU validation error: later'
      );
      expect(env.fake.uncaptured).toEqual([]);
    }
  });

  test('a configure() that throws in the setup leaves no scope pushed, and rejects every load() with build', async () => {
    env.fake.holdDevice = true;
    const { shader } = make();
    const p = shader.load();
    await flush();
    const held = env.fake.heldDevices[0]!;
    held.device.throwNext('configure', new TypeError('bad configuration'));
    held.release();
    await flush();
    await expect(p).rejects.toMatchObject({
      code: 'build',
      message: 'shader: bad configuration',
    });
    expect(held.device.scopes.length).toBe(0);
    expect(held.device.destroyed).toBe(true);
  });

  test('the best-effort clear leaves no scope pushed, and its scopes set no deadline; a pop that rejects fails its draw with the rejection as cause; a clear that throws still gives a failed verdict', async () => {
    const backend = backends();
    const { shader } = make();
    await ready(shader);
    env.fake.device.failNext('writeBuffer', fail());
    shader.set({ glow: 0.5 });
    // The draw has submitted: the next submit is the clear's.
    env.fake.device.throwNext('submit', new Error('the clear throws'));
    const v = verdictOf(shader);
    await flush();
    expect((await v)?.message).toBe('shader: GPU validation error: boom');
    expect(env.fake.device.scopes.length).toBe(0);
    expect(backend().deadlinesForTest).toBe(0);
    expect(env.timers.count).toBe(0);
    // A rejected pop.
    env.fake.hold = (p) => p.label === 'draw';
    shader.set({ glow: 0.6 });
    const v2 = verdictOf(shader);
    const rejection = new DOMException('no scope left', 'OperationError');
    env.fake.pending('draw')[0]!.reject(rejection);
    await flush();
    const f = await v2;
    expect(f?.message).toBe('shader: popErrorScope() rejected: no scope left');
    expect(f?.cause).toBe(rejection);
  });

  test.each([Object.create(null), undefined])(
    'a rejected draw pop keeps the rejection as its own cause (case %#)',
    async (cause) => {
      const { shader } = make();
      await ready(shader);
      env.fake.hold = (p) => p.label === 'draw';
      shader.set({ glow: 0.6 });
      const verdict = verdictOf(shader);
      env.fake.pending('draw')[0]!.reject(cause);
      await flush();
      const failure = await verdict;
      expect(failure?.code).toBe('draw');
      expect(failure?.message).toMatch(/^shader: popErrorScope\(\) rejected: /);
      expect(Object.hasOwn(failure!, 'cause')).toBe(true);
      expect(failure?.cause).toBe(cause);
    }
  );
});

describe("the registered brand, Symbol.for('tempo.shader') (issue 1, item 223)", () => {
  test('reads true before the load and after it, and false after dispose()', async () => {
    const brand = Symbol.for('tempo.shader');
    const { shader } = make();
    const read = () => (shader as unknown as Record<symbol, unknown>)[brand];
    expect(read()).toBe(true);
    await ready(shader);
    expect(read()).toBe(true);
    shader.dispose();
    expect(read()).toBe(false);
  });
});

describe('reports and verdicts (§5.11.3, Verdicts)', () => {
  test('a stalled draw that releases two failures in one step, whose first onError disposes the shader, gets no second onError call', async () => {
    const calls: TempoError[] = [];
    let shader!: Made['shader'];
    ({ shader } = make({
      onError: (e) => {
        calls.push(e);
        shader.dispose();
      },
    }));
    await ready(shader);
    env.fake.hold = (p) => p.label === 'draw';
    shader.set({ glow: 0.1 }); // stalls
    env.fake.device.failNext('writeBuffer', fail('N+1'));
    shader.set({ glow: 0.2 });
    env.fake.pending('draw')[1]!.resolve();
    await flush();
    env.timers.advance(10_000);
    env.timers.advance(1_000);
    await flush();
    expect(calls.length).toBe(1);
    expect(calls[0]!.message).toBe(
      'shader: the GPU gave no outcome for a draw within 10 s'
    );
  });

  test('two calls for one draw give one promise, a draw between them another; before the first draw, one promise resolved with the waiting failure; after dispose(), one promise resolved with undefined; none goes to onError', async () => {
    const { shader, canvas, errors } = make();
    const before = verdictOf(shader);
    expect(verdictOf(canvas)).toBe(before);
    expect(await before).toBe(shader.failure);
    await ready(shader);
    const a = verdictOf(shader);
    expect(verdictOf(shader)).toBe(a);
    expect(verdictOf(canvas)).toBe(a);
    shader.set({ glow: 0.3 });
    expect(verdictOf(shader)).not.toBe(a);
    shader.dispose();
    const d = verdictOf(shader);
    expect(verdictOf(canvas)).toBe(d);
    expect(await d).toBeUndefined();
    expect(Object.isFrozen(d)).toBe(true);
    expect(errors).toEqual([]);
  });

  test("a verdict captured before dispose() and still pending resolves with a state failure, or with the draw's own failure when one of its outcomes gave one while another is still pending", async () => {
    const { shader, errors } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'draw';
    shader.set({ glow: 0.3 });
    const v = verdictOf(shader);
    shader.dispose();
    const f = await v;
    expect(f).toMatchObject({
      code: 'state',
      message: 'shader: disposed before the draw settled',
    });
    tearDown();
    env = setUp();
    const m = make();
    await ready(m.shader);
    env.fake.hold = (p) => p.label === 'draw';
    env.fake.device.failNext('copy', fail('upload failed'));
    m.shader.set({ tex: 'Z' });
    const v2 = verdictOf(m.shader);
    await flush();
    m.shader.dispose();
    expect((await v2)?.message).toBe(
      'shader: GPU validation error: upload failed'
    );
    expect(errors).toEqual([]);
    expect(m.errors).toEqual([]);
  });
});

describe('a throw in step 2 (§5.11.3, Drawing)', () => {
  test("the second texture's rasteriser throws once the first has uploaded: the verdict is the thrown failure, onError is called once, the upload's pop confirms it; with that pop held, a later draw is applied once its own outcomes are in", async () => {
    const b = gpuTexture();
    const { shader, errors } = make2({ b });
    await ready(shader);
    env.fake.hold = (p) => p.label === 'upload';
    b.hook = (s) => {
      if (s === 'B2') throw new Error('b throws');
    };
    shader.set({ a: 'A2', b: 'B2' });
    const f = shader.failure!;
    expect(f.message).toBe('shader: b throws');
    expect(await verdictOf(shader)).toBe(f);
    expect(errors).toEqual([f]);
    const held = env.fake.pending('upload')[0]!;
    env.fake.hold = () => false;
    shader.set({ a: 'A3', b: 'B' });
    await flush();
    expect(await verdictOf(shader)).toBeUndefined();
    expect(held.settled).toBe(false);
    held.resolve();
    await flush();
    expect(shader.failure).toBeUndefined();
  });

  test('a copy that throws still pops its scopes, drained with no deadline entry, and records no upload', async () => {
    const backend = backends();
    const { shader } = make();
    await ready(shader);
    env.fake.device.throwNext('copy', new Error('copy throws'));
    shader.set({ tex: 'Q' });
    expect(env.fake.device.scopes.length).toBe(0);
    expect(backend().deadlinesForTest).toBe(0);
    const copies = env.fake.copies.length;
    shader.set({ tex: 'Q' });
    expect(env.fake.copies.length).toBe(copies + 1);
  });
});

describe('allocations (§5.11.3, Uploads)', () => {
  test('a texture whose allocation fails (invalid: every copy into it fails), then a draw of the same source at the same size: a new texture, view and bind group are made, and that draw succeeds', async () => {
    const tex = gpuTexture({ size: (s) => (s === 'big' ? [8, 8] : [4, 4]) });
    const { shader } = make({ tex });
    await ready(shader);
    env.fake.device.failNext('createTexture', fail('bad texture'));
    shader.set({ tex: 'big' });
    await flush();
    expect(shader.failure?.message).toBe(
      'shader: GPU validation error: bad texture'
    );
    const invalid = env.fake.device.textures.at(-1)!;
    expect(invalid.invalid).toBe(true);
    const made = env.fake.textureDescs.length;
    const groups = env.fake.bindGroups;
    shader.set({ tex: 'big' });
    await flush();
    expect(env.fake.textureDescs.length).toBe(made + 1);
    expect(env.fake.bindGroups).toBe(groups + 1);
    expect(invalid.destroyed).toBe(true);
    expect(await verdictOf(shader)).toBeUndefined();
    expect(env.fake.frames.at(-1)!.textures).toEqual(['big']);
  });

  test("draw A's allocation fails and draw B, made before A's scopes settle, uploads another source of the same size into that texture: both verdicts are the allocation's failure, B's upload is forgotten, and the next draw at that size makes a new texture and succeeds", async () => {
    const tex = gpuTexture({
      size: (s) => (s.startsWith('big') ? [8, 8] : [4, 4]),
    });
    const { shader } = make({ tex });
    await ready(shader);
    env.fake.hold = (p) => p.label === 'alloc' || p.label === 'upload';
    env.fake.device.failNext('createTexture', fail('bad texture'));
    shader.set({ tex: 'big1' });
    const vA = verdictOf(shader);
    shader.set({ tex: 'big2' });
    const vB = verdictOf(shader);
    env.fake.hold = () => false;
    release();
    await flush();
    const f = await vA;
    expect(f?.message).toBe('shader: GPU validation error: bad texture');
    expect(await vB).toBe(f);
    const made = env.fake.textureDescs.length;
    shader.set({ tex: 'big2' });
    await flush();
    expect(env.fake.textureDescs.length).toBe(made + 1);
    expect(await verdictOf(shader)).toBeUndefined();
    expect(env.fake.frames.at(-1)!.textures).toEqual(['big2']);
  });

  test("an allocation's late failure after the slot holds another texture changes nothing; an upload's failure keeps the texture; an error in a draw's own scopes makes the next draw make the bind group again", async () => {
    const tex = gpuTexture({
      size: (s) => (s.startsWith('big') ? [8, 8] : [4, 4]),
    });
    const { shader } = make({ tex });
    await ready(shader);
    env.fake.hold = (p) => p.label === 'alloc';
    env.fake.device.failNext('createTexture', fail('bad texture'));
    shader.set({ tex: 'big1' });
    const bigSet = env.fake.pending('alloc')[0]!;
    shader.set({ tex: 'A' }); // back to 4×4: a new texture again
    const aSet = env.fake.pending('alloc')[1]!;
    aSet.resolve();
    bigSet.resolve();
    env.fake.hold = () => false;
    await flush();
    const made = env.fake.textureDescs.length;
    shader.set({ glow: 0.2 });
    await flush();
    expect(env.fake.textureDescs.length).toBe(made);
    expect(await verdictOf(shader)).toBeUndefined();
    // An upload's failure: the texture stays.
    env.fake.device.failNext('copy', fail());
    shader.set({ tex: 'C' });
    await flush();
    shader.set({ tex: 'C' });
    await flush();
    expect(env.fake.textureDescs.length).toBe(made);
    expect(await verdictOf(shader)).toBeUndefined();
    // A draw's own error: the bind group is made again.
    env.fake.device.failNext('writeBuffer', fail());
    shader.set({ glow: 0.3 });
    await flush();
    const groups = env.fake.bindGroups;
    shader.set({ glow: 0.4 });
    expect(env.fake.bindGroups).toBe(groups + 1);
  });
});

describe('the setup (§5.11.3, load(); An attempt that is not current)', () => {
  for (const [what, call, error] of [
    ['configure()', 'configure', fail('bad configuration')],
    [
      "the buffer's allocation",
      'createBuffer',
      { kind: 'out-of-memory' as const, message: 'no memory' },
    ],
  ] as const) {
    test(`an error in the scopes of ${what} rejects every load() with build`, async () => {
      env.fake.holdDevice = true;
      const { shader } = make();
      const p = shader.load();
      await flush();
      env.fake.heldDevices[0]!.device.failNext(call, error);
      env.fake.heldDevices[0]!.release();
      await flush();
      await expect(p).rejects.toMatchObject({
        code: 'build',
        message: `shader: GPU ${error.kind} error: ${error.message}`,
      });
      await expect(shader.load()).rejects.toMatchObject({ code: 'build' });
      expect(env.fake.uncaptured).toEqual([]);
    });

    test(`on a restore, an error in the scopes of ${what} on the new device leaves the shader lost, with one onLost and one restore-failed onError`, async () => {
      let lost = 0;
      let restored = 0;
      const { shader, errors } = make({
        onLost: () => void lost++,
        onRestored: () => void restored++,
      });
      await ready(shader);
      env.fake.holdDevice = true;
      env.fake.device.lose();
      await flush();
      const lostFailure = shader.failure!;
      expect(lostFailure.message).toBe('shader: the WebGPU device is lost');
      env.fake.heldDevices[0]!.device.failNext(call, error);
      env.fake.heldDevices[0]!.release();
      await flush();
      expect(lost).toBe(1);
      expect(restored).toBe(0);
      expect(errors.length).toBe(1);
      expect(errors[0]!.code).toBe('draw');
      expect(errors[0]!.message).toMatch(/could not be restored: GPU/);
      expect(shader.failure).toBe(lostFailure);
      expect(env.fake.adapterRequests).toBe(2);
      expect(() => shader[drawTarget]()).toThrow(lostFailure);
    });
  }

  test("on fake timers, a setup pop left pending fails at its deadline's second timer run, also with the pipeline pending, for load(); the pipeline's later result changes nothing", async () => {
    env.fake.hold = (p) => p.label === 'setup';
    env.fake.holdPipeline = true;
    const { shader } = make();
    const p = shader.load();
    let settled = false;
    void p.catch(() => (settled = true));
    await flush();
    env.timers.advance(10_000);
    await flush();
    expect(settled).toBe(false);
    env.timers.advance(1_000);
    await flush();
    await expect(p).rejects.toMatchObject({
      code: 'build',
      message: 'shader: the GPU gave no outcome for the setup within 10 s',
    });
    expect(env.fake.device.destroyed).toBe(true);
    env.fake.heldPipelines[0]!.release();
    release('setup');
    await flush();
    expect(env.fake.frames).toEqual([]);
    expect(env.timers.count).toBe(0);
  });

  test('a setup pop left pending on a restore leaves the shader lost at the deadline', async () => {
    const { shader, errors } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'setup';
    env.fake.device.lose();
    await flush();
    env.timers.advance(11_000);
    await flush();
    expect(errors.map((e) => e.message)).toEqual([
      'shader: the WebGPU device could not be restored: the GPU gave no outcome for the setup within 10 s',
    ]);
    expect(shader.failure?.message).toBe('shader: the WebGPU device is lost');
  });

  test("with the compilation's error messages in and a setup pop pending, the build error at the deadline is the messages", async () => {
    env.fake.hold = (p) => p.label === 'setup';
    env.fake.compileErrors = [
      { type: 'error', lineNum: 2, linePos: 5, message: 'bad' },
    ];
    const { shader } = make();
    const p = shader.load();
    await flush();
    env.timers.advance(11_000);
    await flush();
    await expect(p).rejects.toMatchObject({
      message: 'shader: the WGSL module does not compile:\n2:5 bad',
    });
  });

  test('a device that arrives after dispose(), or after another attempt started, is destroyed', async () => {
    env.fake.holdDevice = true;
    const m = make();
    const p = m.shader.load();
    void p.catch(() => {});
    await flush();
    m.shader.dispose();
    env.fake.heldDevices[0]!.release();
    await flush();
    expect(env.fake.heldDevices[0]!.device.destroyed).toBe(true);
    await expect(p).rejects.toMatchObject({ code: 'state' });

    const backend = backends();
    const n = make();
    const q = n.shader.load();
    void q.catch(() => {});
    await flush();
    backend().startForTest();
    env.fake.heldDevices[1]!.release();
    await flush();
    expect(env.fake.heldDevices[1]!.device.destroyed).toBe(true);
    env.fake.heldDevices[2]!.release();
    await flush();
    await q;
    expect(n.shader.failure).toBeUndefined();
    expect(env.fake.heldDevices[2]!.device.destroyed).toBe(false);
  });

  test('a requestDevice() that rejects, and a getCompilationInfo() that rejects with clean pops and a resolved pipeline, reject every load() with build', async () => {
    env.fake.refuseDevice = new DOMException(
      'no device for you',
      'OperationError'
    );
    const a = make();
    await expect(a.shader.load()).rejects.toMatchObject({ code: 'build' });
    tearDown();
    env = setUp();
    const rejection = new Error('info lost');
    env.fake.compilationRejects = rejection;
    const b = make();
    const p = b.shader.load();
    await flush();
    await expect(p).rejects.toMatchObject({
      code: 'build',
      message: 'shader: getCompilationInfo() rejected: info lost',
      cause: rejection,
    });
  });

  test.each([
    ['pipeline', 'the render pipeline was refused'],
    ['setup pop', 'popErrorScope() rejected'],
  ])(
    'a %s that rejects with undefined keeps it as the cause',
    async (which, message) => {
      if (which === 'pipeline') env.fake.holdPipeline = true;
      else env.fake.hold = (p) => p.label === 'setup';
      const { shader } = make();
      const load = shader.load();
      await flush();
      if (which === 'pipeline') env.fake.heldPipelines[0]!.reject(undefined);
      else {
        env.fake.pending('setup')[0]!.reject(undefined);
        release('setup');
      }
      const error = (await load.catch((e: unknown) => e)) as TempoError;
      expect(error).toBeInstanceOf(TempoError);
      expect(error.code).toBe('build');
      expect(error.message).toBe(`shader: ${message}: undefined`);
      expect(Object.hasOwn(error, 'cause')).toBe(true);
      expect(error.cause).toBe(undefined);
    }
  );

  test.each([Object.create(null), undefined])(
    'a requestDevice() that rejects with a value that has no message keeps it as the cause (case %#)',
    async (cause) => {
      vi.spyOn(GPUAdapter.prototype, 'requestDevice').mockImplementation(() =>
        Promise.reject(cause)
      );
      const { shader } = make();
      const error = (await shader
        .load()
        .catch((e: unknown) => e)) as TempoError;
      expect(error.code).toBe('build');
      expect(Object.hasOwn(error, 'cause')).toBe(true);
      expect(error.cause).toBe(cause);
    }
  );

  test.each([Object.create(null), undefined])(
    'a path syntax check that throws (case %#)',
    (cause) => {
      const texture = pathTexture({ width: 4, height: 4 });
      texture.check = () => {
        throw cause;
      };
      const error = thrown(() =>
        make({ tex: texture as unknown as GpuTexture })
      ) as TempoError;
      expect(error.code).toBe('build');
      expect(Object.hasOwn(error, 'cause')).toBe(true);
      expect(error.cause).toBe(cause);
      expect(error.message).toBe(
        cause === undefined
          ? 'shader: texture tex: undefined'
          : 'shader: texture tex: a thrown object whose message cannot be read'
      );
    }
  );

  test('with clean pops, a getCompilationInfo() that rejects and the pipeline held, load() stays pending until the pipeline settles, then rejects', async () => {
    env.fake.compilationRejects = new Error('info lost');
    env.fake.holdPipeline = true;
    const { shader } = make();
    let settled = false;
    const p = shader.load();
    void p.catch(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    env.fake.heldPipelines[0]!.release();
    await flush();
    await expect(p).rejects.toMatchObject({
      message: 'shader: getCompilationInfo() rejected: info lost',
    });
  });

  test("a loss while the pipeline is made, the old device's pops held: the new attempt's load() resolves, the old attempt has no deadline entry left, and its pipeline and pops released later change nothing", async () => {
    const backend = backends();
    env.fake.holdPipeline = true;
    env.fake.hold = (p) => p.device.generation === 1 && p.label === 'setup';
    const { shader } = make();
    const p = shader.load();
    await flush();
    const first = env.fake.device;
    first.loseAtOnce();
    await flush();
    expect(env.fake.devices.length).toBe(2);
    env.fake.heldPipelines[1]!.release();
    await flush();
    await p;
    expect(shader.failure).toBeUndefined();
    expect(backend().deadlinesForTest).toBe(0);
    const frames = env.fake.frames.length;
    env.fake.heldPipelines[0]!.release();
    release();
    await flush();
    expect(env.fake.frames.length).toBe(frames);
    expect(env.fake.frames.every((f) => f.device === env.fake.devices[1])).toBe(
      true
    );
  });

  test('the same with the old pops clean: the shader is ready on the new device only', async () => {
    env.fake.holdPipeline = true;
    const { shader, canvas } = make();
    const p = shader.load();
    await flush();
    env.fake.devices[0]!.loseAtOnce();
    await flush();
    env.fake.heldPipelines[0]!.release();
    await flush();
    expect(env.fake.frames).toEqual([]);
    env.fake.heldPipelines[1]!.release();
    await flush();
    await p;
    expect(env.fake.frames.length).toBe(1);
    expect(env.fake.frames[0]!.device).toBe(env.fake.devices[1]);
    expect(contextOf(env.fake, canvas).configuration?.device).toBe(
      env.fake.devices[1]
    );
  });

  test("with clean pops and the pipeline held, dispose() ends the attempt's run(), and so does a loss that starts it over; the ended attempt holds no device", async () => {
    const spy = vi.spyOn(WgslBackend.prototype, 'run');
    env.fake.holdPipeline = true;
    const a = make();
    void a.shader.load().catch(() => {});
    await flush();
    a.shader.dispose();
    await flush();
    let done = false;
    void (spy.mock.results[0]!.value as Promise<void>).then(
      () => (done = true)
    );
    await flush();
    expect(done).toBe(true);
    const b = make();
    void b.shader.load();
    await flush();
    const backend = spy.mock.contexts.at(-1) as WgslBackend;
    const firstRun = spy.mock.results.at(-1)!.value as Promise<void>;
    env.fake.device.loseAtOnce();
    let ended = false;
    void firstRun.then(() => (ended = true));
    await flush();
    expect(ended).toBe(true);
    expect(backend.attemptForTest?.ended).toBe(false);
    env.fake.compilationRejects = undefined;
    env.fake.holdCompilation = true;
    const c = make();
    void c.shader.load().catch(() => {});
    await flush();
    const cb = spy.mock.contexts.at(-1) as WgslBackend;
    const att = cb.attemptForTest!;
    c.shader.dispose();
    expect(att.ended).toBe(true);
    // Every GPU reference, and the compilation's result once it comes.
    const refs = () => ({
      device: att.device,
      queue: att.queue,
      pipeline: att.pipeline,
      bgl: att.bgl,
      buffer: att.buffer,
      sampler: att.sampler,
      info: att.info,
    });
    const none = {
      device: undefined,
      queue: undefined,
      pipeline: undefined,
      bgl: undefined,
      buffer: undefined,
      sampler: undefined,
      info: undefined,
    };
    expect(refs()).toEqual(none);
    env.fake.heldCompilations[0]!.release();
    env.fake.heldPipelines.at(-1)?.release();
    await flush();
    expect(refs()).toEqual(none);
  });

  test("dispose() of a ready shader, and a loss, leave the ended attempt and the backend's own copies holding nothing of the device", async () => {
    const at = backends();
    const { shader } = make();
    await ready(shader);
    const b = at();
    const held = b.heldForTest;
    expect(Object.values(held).every((x) => x !== undefined)).toBe(true);
    const att = b.attemptForTest!;
    env.fake.holdAdapter = true;
    env.fake.device.lose();
    await flush();
    expect(att.ended).toBe(true);
    expect([
      att.device,
      att.queue,
      att.pipeline,
      att.bgl,
      att.buffer,
      att.sampler,
    ]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(Object.values(b.heldForTest).every((x) => x === undefined)).toBe(
      true
    );
    env.fake.holdAdapter = false;
    const m = make();
    await ready(m.shader);
    const b2 = at();
    m.shader.dispose();
    expect(Object.values(b2.heldForTest).every((x) => x === undefined)).toBe(
      true
    );
    expect(b2.attemptForTest!.queue).toBeUndefined();
  });
});

/** A full collection, then a task: a WeakRef's target kept for the job is let go. */
async function collect(): Promise<void> {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => nextTask(r));
    gc();
  }
}

describe('resources after the end (§5.11.3, An ended attempt holds nothing)', () => {
  test('a textured shader whose device is lost, with the restore held or failed: each slot forgets its texture, view and upload of the lost device at once, the canvas is unconfigured before onLost, and a later dispose() calls nothing on that device', async () => {
    for (const fails of [false, true]) {
      const at = backends();
      let inLost: unknown = 'not called';
      let canvas!: HTMLCanvasElement;
      const made = make({
        onLost: () => {
          inLost = contextOf(env.fake, canvas).getConfiguration();
        },
      });
      const { shader } = made;
      canvas = made.canvas;
      await ready(shader);
      const b = at();
      expect(b.slotsForTest[0]!.alloc).toBeDefined();
      const dev = env.fake.device;
      expect(contextOf(env.fake, canvas).getConfiguration()?.device).toBe(dev);
      if (fails) env.fake.noAdapter = true;
      else env.fake.holdAdapter = true;
      dev.lose();
      await flush();
      if (fails)
        expect(shader.failure?.message).toBe(
          'shader: the WebGPU device is lost'
        );
      else expect(env.fake.heldAdapters.length).toBe(1);
      expect(inLost).toBeNull();
      // While the restore's adapter request is held, or after it failed.
      expect(contextOf(env.fake, canvas).getConfiguration()).toBeNull();
      expect(b.slotsForTest).toEqual([{ alloc: undefined, upload: undefined }]);
      const calls = dev.callsAfterDestroy;
      shader.dispose();
      expect(dev.callsAfterDestroy).toBe(calls);
      env.fake.noAdapter = false;
      env.fake.holdAdapter = false;
    }
  });

  test("load()'s device lost during its setup: the canvas is unconfigured while the attempt that starts over waits for its adapter", async () => {
    env.fake.holdPipeline = true;
    const { shader, canvas } = make();
    void shader.load().catch(() => {});
    await flush();
    const ctx = contextOf(env.fake, canvas);
    expect(ctx.getConfiguration()?.device).toBe(env.fake.devices[0]);
    env.fake.holdAdapter = true;
    env.fake.devices[0]!.loseAtOnce();
    await flush();
    expect(env.fake.heldAdapters.length).toBe(1);
    expect(ctx.getConfiguration()).toBeNull();
    shader.dispose();
  });

  test("compilation held, the pipeline resolved, then dispose(): load() rejects with 'state', and nothing reaches the pipeline, the setup's join included, before the compilation is released", async () => {
    env.fake.holdCompilation = true;
    const { shader } = make();
    let error: unknown;
    shader.load().catch((e: unknown) => (error = e));
    await flush();
    expect(env.fake.pipelineRefs.length).toBe(1);
    shader.dispose();
    await flush();
    expect((error as TempoError).code).toBe('state');
    await collect();
    expect(env.fake.pipelineRefs[0]!.deref()).toBeUndefined();
    env.fake.heldCompilations[0]!.release();
    await flush();
  });

  /**
   * A shader on a fresh canvas whose load() waits on a held browser call,
   * disposed: only a WeakRef to the canvas and load()'s error code leave
   * here. Not the error: until its stack is formatted, V8 keeps the
   * receivers of its frames, the shader among them.
   */
  async function heldThenDisposed(): Promise<{
    canvas: WeakRef<HTMLCanvasElement>;
    code: () => string | undefined;
  }> {
    const { shader, canvas } = make();
    let code: string | undefined;
    void shader.load().catch((e: unknown) => (code = (e as TempoError).code));
    await flush();
    shader.dispose();
    await flush();
    return { canvas: new WeakRef(canvas), code: () => code };
  }

  const HELD = {
    'requestAdapter()': {
      hold: () => (env.fake.holdAdapter = true),
      held: () => env.fake.heldAdapters,
    },
    'requestDevice()': {
      hold: () => (env.fake.holdDevice = true),
      held: () => env.fake.heldDevices,
    },
    'getCompilationInfo()': {
      hold: () => (env.fake.holdCompilation = true),
      held: () => env.fake.heldCompilations,
    },
    'popErrorScope()': {
      hold: () => (env.fake.hold = (pop) => pop.label === 'setup'),
      held: () => [
        {
          release: () => {
            for (const p of env.fake.pending('setup')) p.resolve();
          },
        },
      ],
    },
  } as const;

  test.each(Object.keys(HELD) as (keyof typeof HELD)[])(
    "%s held, then dispose(): load() rejects with 'state', and nothing reaches the caller's canvas before the call settles",
    async (name) => {
      const h = HELD[name];
      h.hold();
      const { canvas, code } = await heldThenDisposed();
      expect(code()).toBe('state');
      expect(h.held().length).toBeGreaterThan(0);
      await collect();
      expect(canvas.deref()).toBeUndefined();
      for (const x of h.held()) x.release();
      await flush();
      expect(env.reported).toEqual([]);
      if (name === 'requestDevice()') {
        // A device that arrives after the end is destroyed, unused.
        const d = env.fake.heldDevices[0]!.device;
        expect(d.destroyed).toBe(true);
        expect(env.fake.log.filter((x) => x.startsWith('1:'))).toEqual([
          '1:destroy',
        ]);
      }
    }
  );

  // The pipeline's outcome mappers are module-level: inline ones in run()
  // would hold its scope, and the backend with it, while the pipeline is held.
  test("the pipeline held at dispose(): load() rejects with 'state', and nothing reaches the caller's canvas before it settles", async () => {
    env.fake.holdPipeline = true;
    const { canvas, code } = await heldThenDisposed();
    expect(code()).toBe('state');
    expect(env.fake.heldPipelines.length).toBe(1);
    await collect();
    expect(canvas.deref()).toBeUndefined();
    env.fake.heldPipelines[0]!.release();
    await flush();
    expect(env.reported).toEqual([]);
  });

  // The fake's own records (frames, textures, the canvas's current
  // texture, contexts, the log) keep no canvas: a drawn shader's canvas,
  // disposed, is let go when the backend holds nothing. The texture holds
  // the caller's canvas, as in the next tests, and its new source is drawn
  // too, so an allocation and an upload are recorded.
  test("drawn with no pops held, then dispose(): nothing in the fake reaches the caller's canvas", async () => {
    const { canvas, frames } = await (async () => {
      const canvas = document.createElement('canvas');
      const tex = gpuTexture({ size: (s) => (s === 'B' ? [8, 8] : [4, 4]) });
      (tex as unknown as { owner: HTMLCanvasElement }).owner = canvas;
      const { shader } = make({ tex, canvas });
      await ready(shader);
      shader.set({ tex: 'B' });
      await flush();
      shader.dispose();
      await flush();
      return { canvas: new WeakRef(canvas), frames: env.fake.frames.length };
    })();
    expect(frames).toBe(2);
    await collect();
    expect(canvas.deref()).toBeUndefined();
  });

  // A deadline entry names its texture, never its slot: a pending pop's
  // reaction keeps the entry, and the slot reaches the texture and what it
  // holds (here the caller's canvas) after the attempt has ended.
  const HELD_POPS = {
    alloc: ['alloc'],
    upload: ['upload'],
    draw: ['draw'],
    'alloc, upload and draw': ['alloc', 'upload', 'draw'],
  } as const;
  test.each(Object.keys(HELD_POPS) as (keyof typeof HELD_POPS)[])(
    "a texture's new size drawn with its %s pops held, then dispose(): nothing reaches the caller's canvas before they settle",
    async (name) => {
      const labels: readonly string[] = HELD_POPS[name];
      const { canvas, held } = await (async () => {
        const canvas = document.createElement('canvas');
        const tex = gpuTexture({
          size: (s) => (s === 'B' ? [8, 8] : [4, 4]),
        });
        // The texture holds the caller's canvas, as a rasteriser may.
        (tex as unknown as { owner: HTMLCanvasElement }).owner = canvas;
        const { shader } = make({ tex, canvas });
        await ready(shader);
        env.fake.hold = (pop) => labels.includes(pop.label);
        shader.set({ tex: 'B' });
        await flush();
        const held = env.fake.pending().length;
        shader.dispose();
        await flush();
        return { canvas: new WeakRef(canvas), held };
      })();
      expect(held).toBe(labels.length);
      await collect();
      expect(canvas.deref()).toBeUndefined();
      env.fake.hold = () => false;
      release();
      await flush();
      expect(env.reported).toEqual([]);
    }
  );

  // The reactions on a texture's pending load() reach a record dispose()
  // clears, never the shared shader or the backend: the texture outlives the
  // shader (shared across graphics, or kept by the page), and its promise
  // with it.
  test.each(['fulfils', 'rejects'] as const)(
    "a texture's load() pending at dispose(), then it %s: load() rejects with 'state', nothing reaches the caller's canvas before it settles, and its settling changes nothing",
    async (outcome) => {
      const tex = gpuTexture({ waiting: ['A'] });
      let settle!: () => void;
      const load = tex.load!.bind(tex);
      if (outcome === 'rejects') {
        tex.load = () =>
          new Promise<void>((_, reject) => {
            settle = () => reject(new Error('A failed'));
          });
      } else {
        tex.load = (s) => {
          settle = () => tex.finish('A');
          return load(s);
        };
      }
      const { canvas, code } = await (async () => {
        const canvas = document.createElement('canvas');
        const { shader } = make({ tex, canvas });
        let code: string | undefined;
        void shader
          .load()
          .catch((e: unknown) => (code = (e as TempoError).code));
        await flush();
        shader.dispose();
        await flush();
        return { canvas: new WeakRef(canvas), code: () => code };
      })();
      expect(code()).toBe('state');
      await collect();
      expect(canvas.deref()).toBeUndefined();
      const frames = env.fake.frames.length;
      settle();
      await flush();
      expect(tex.calls).toEqual([]);
      expect(env.fake.frames.length).toBe(frames);
      expect(env.reported).toEqual([]);
    }
  );

  test.each(['fulfils', 'rejects'] as const)(
    "a texture's load() that disposes the shader and returns a promise that later %s: nothing reaches the caller's canvas before it settles",
    async (outcome) => {
      const tex = gpuTexture();
      let settle!: () => void;
      const { canvas, code } = await (async () => {
        const canvas = document.createElement('canvas');
        // Only the load() call reaches the shader, and lets it go once it
        // has disposed it: the texture outlives the shader.
        let shader: ReturnType<typeof make>['shader'] | undefined;
        tex.load = () =>
          new Promise<void>((resolve, reject) => {
            settle = () =>
              outcome === 'fulfils' ? resolve() : reject(new Error('A failed'));
            shader?.dispose();
            shader = undefined;
          });
        const made = make({ tex, canvas }).shader;
        shader = made;
        let code: string | undefined;
        void made.load().catch((e: unknown) => (code = (e as TempoError).code));
        await flush();
        return { canvas: new WeakRef(canvas), code: () => code };
      })();
      expect(code()).toBe('state');
      await collect();
      expect(canvas.deref()).toBeUndefined();
      settle();
      await flush();
      expect(env.reported).toEqual([]);
    }
  );

  test("one texture's load() throws while another's is pending, then dispose(): the join of the sources keeps nothing, so nothing reaches the caller's canvas before the pending one settles", async () => {
    const a = gpuTexture({ waiting: ['A'] });
    const b = gpuTexture();
    b.load = () => {
      throw new Error('B failed');
    };
    const { canvas, code } = await (async () => {
      const made = make2({ a, b });
      let code: string | undefined;
      void made.shader
        .load()
        .catch((e: unknown) => (code = (e as TempoError).code));
      await flush();
      made.shader.dispose();
      await flush();
      return { canvas: new WeakRef(made.canvas), code: () => code };
    })();
    expect(code()).toBe('state');
    await collect();
    expect(canvas.deref()).toBeUndefined();
    a.finish('A');
    await flush();
    expect(env.reported).toEqual([]);
  });

  test("a completed load() leaves nothing reachable through the live shader: what its texture's load() threw is let go while the shader lives", async () => {
    const tex = gpuTexture();
    // The texture's fields are read once, at creation: its load() rejects
    // for B with what the box holds then.
    const box: { held: HTMLCanvasElement | undefined } = { held: undefined };
    tex.load = (s) =>
      s === 'B' ? Promise.reject({ canvas: box.held }) : Promise.resolve();
    const { shader } = make({ tex });
    await ready(shader);
    const thrown = await (async () => {
      box.held = document.createElement('canvas');
      const ref = new WeakRef(box.held);
      await shader.load({ tex: 'B' }).catch(() => {});
      box.held = undefined;
      return ref;
    })();
    await collect();
    expect(thrown.deref()).toBeUndefined();
    shader.dispose();
  });
});

describe('loss and restore (§5.11.3, Loss and restore)', () => {
  test('a loss: failure is the lost failure once lost settles; a draw throws it; the restore asks for a new adapter and device, configures the same canvas, ends the loss, counts it, uploads every texture again and calls onRestored after its draw', async () => {
    const order: string[] = [];
    const { shader, canvas, tex } = make({
      onLost: () => void order.push('lost'),
      onRestored: () => void order.push('restored'),
    });
    await ready(shader);
    env.fake.holdDevice = true;
    env.fake.device.lose();
    expect(shader.failure).toBeUndefined();
    await flush();
    const lost = shader.failure!;
    expect(lost.message).toBe('shader: the WebGPU device is lost');
    expect(lost.cause).toBeUndefined();
    expect(shader.failure).toBe(lost);
    const e = thrown(() => shader[drawTarget]()) as TempoError;
    expect(e).toBe(lost);
    expect(order).toEqual(['lost']);
    expect(env.fake.adapterRequests).toBe(2);
    const calls = tex.calls.length;
    env.fake.heldDevices[0]!.release();
    await flush();
    expect(order).toEqual(['lost', 'restored']);
    expect(shader.failure).toBeUndefined();
    expect(shader.stats.restored).toBe(1);
    expect(tex.calls.length).toBe(calls + 1);
    expect(contextOf(env.fake, canvas).configuration?.device).toBe(
      env.fake.devices[1]
    );
    expect(env.fake.frames.at(-1)!.device).toBe(env.fake.devices[1]);
    expect(await verdictOf(shader)).toBeUndefined();
    // The restore makes the same calls in the same order as load().
    const calls1 = env.fake.log.filter((x) => x.startsWith('1:')).slice(0, 11);
    const calls2 = env.fake.log.filter((x) => x.startsWith('2:')).slice(0, 11);
    expect(calls2.map((x) => x.slice(2))).toEqual(
      calls1.map((x) => x.slice(2))
    );
  });

  test("a custom rasteriser that throws in the restore's draw: failure is that draw's failure, which goes to onError before onRestored", async () => {
    const order: string[] = [];
    const tex = gpuTexture();
    const { shader } = make({
      tex,
      onError: (e) => void order.push(`error: ${e.message}`),
      onRestored: () => void order.push('restored'),
      onLost: () => void order.push('lost'),
    });
    await ready(shader);
    tex.hook = () => {
      throw new Error('raster fails');
    };
    env.fake.device.lose();
    await flush();
    expect(order).toEqual(['lost', 'error: shader: raster fails', 'restored']);
    expect(shader.failure?.message).toBe('shader: raster fails');
  });

  test("a rasteriser that disposes the shader in the restore's draw, and an onError that disposes it there, get no onRestored", async () => {
    for (const where of ['rasterize', 'onError'] as const) {
      tearDown();
      env = setUp();
      let restored = 0;
      const tex = gpuTexture();
      let shader!: Made['shader'];
      ({ shader } = make({
        tex,
        onError: () => {
          if (where === 'onError') shader.dispose();
        },
        onRestored: () => void restored++,
      }));
      await ready(shader);
      tex.hook = () => {
        if (where === 'rasterize') shader.dispose();
        else throw new Error('throws');
      };
      env.fake.device.lose();
      await flush();
      expect(restored).toBe(0);
    }
  });

  test('an onLost that disposes the shader starts no restore; dispose() destroys the device and reports nothing', async () => {
    let shader!: Made['shader'];
    ({ shader } = make({ onLost: () => shader.dispose() }));
    await ready(shader);
    env.fake.device.lose();
    await flush();
    expect(env.fake.adapterRequests).toBe(1);
    const m = make();
    await ready(m.shader);
    const d = env.fake.device;
    m.shader.dispose();
    await flush();
    expect(d.destroyed).toBe(true);
    expect(m.errors).toEqual([]);
    expect(env.reported).toEqual([]);
  });

  test("a loss with a draw's pop left pending: its verdict is the loss's failure, the same object after the restore; the restore's draw's verdict resolves; a late error of a later draw reaches onError; the held pop changes nothing; an allocation's and an upload's pending outcomes resolve with the loss's failure", async () => {
    const backend = backends();
    const tex = gpuTexture({ size: (s) => (s === 'big' ? [8, 8] : [4, 4]) });
    const { shader, errors } = make({ tex });
    await ready(shader);
    env.fake.hold = (p) => p.device.generation === 1;
    shader.set({ tex: 'big' });
    const v = verdictOf(shader);
    // The draw's, the allocation's and the upload's outcomes pending.
    expect(backend().deadlinesForTest).toBe(3);
    env.fake.holdDevice = true;
    env.fake.devices[0]!.lose();
    await flush();
    const lost = shader.failure!;
    expect(lost.message).toBe('shader: the WebGPU device is lost');
    expect(await v).toBe(lost);
    // Every pending outcome of the generation resolved with the loss's.
    expect(backend().deadlinesForTest).toBe(0);
    env.fake.heldDevices[0]!.release();
    await flush();
    expect(shader.failure).toBeUndefined();
    expect(await v).toBe(lost);
    expect(await verdictOf(shader)).toBeUndefined();
    env.fake.device.failNext('writeBuffer', fail('after'));
    shader.set({ glow: 0.4 });
    await flush();
    expect(errors.map((e) => e.message)).toEqual([
      'shader: GPU validation error: after',
    ]);
    for (const set of env.fake.pending())
      set.resolve(new GPUValidationError('old'));
    await flush();
    expect(errors.length).toBe(1);
  });

  test("a callback of the old device's generation changes nothing", async () => {
    const { shader, errors } = make();
    await ready(shader);
    env.fake.hold = (p) => p.device.generation === 1 && p.label === 'draw';
    shader.set({ glow: 0.2 });
    env.fake.devices[0]!.lose();
    await flush();
    expect(shader.failure).toBeUndefined();
    env.fake.pending('draw')[0]!.resolve(new GPUValidationError('stale'));
    await flush();
    expect(shader.failure).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('a loss while load() is getting ready starts it over without onLost, and a second rejects every load() with build; so does a requestDevice() that gives a lost device twice', async () => {
    let lost = 0;
    env.fake.holdPipeline = true;
    const { shader } = make({ onLost: () => void lost++ });
    const p = shader.load();
    await flush();
    env.fake.device.loseAtOnce();
    await flush();
    expect(lost).toBe(0);
    expect(env.fake.adapterRequests).toBe(2);
    env.fake.device.loseAtOnce();
    await flush();
    await expect(p).rejects.toMatchObject({
      code: 'build',
      message: 'shader: the WebGPU device was lost twice while getting ready',
    });
    expect(lost).toBe(0);
    tearDown();
    env = setUp();
    env.fake.lostDevices = 2;
    const b = make();
    const q = b.shader.load();
    await flush();
    await expect(q).rejects.toMatchObject({
      message: 'shader: the WebGPU device was lost twice while getting ready',
    });
  });

  test('a restore whose new device is lost before its draw settles, or that gets no adapter, leaves the shader lost and reports to onError, with two onLost calls at most', async () => {
    let lost = 0;
    const { shader, errors } = make({ onLost: () => void lost++ });
    await ready(shader);
    env.fake.hold = (p) => p.device.generation === 2 && p.label === 'draw';
    env.fake.device.lose();
    await flush();
    expect(env.fake.devices.length).toBe(2);
    env.fake.devices[1]!.lose();
    await flush();
    expect(lost).toBe(2);
    expect(errors.length).toBe(1);
    expect(errors[0]!.message).toMatch(/could not be restored/);
    expect(shader.failure?.message).toBe('shader: the WebGPU device is lost');
    expect(env.fake.adapterRequests).toBe(2);
    tearDown();
    env = setUp();
    let lost2 = 0;
    const b = make({ onLost: () => void lost2++ });
    await ready(b.shader);
    env.fake.noAdapter = true;
    env.fake.device.lose();
    await flush();
    expect(lost2).toBe(1);
    expect(b.errors.map((e) => e.message)).toEqual([
      'shader: the WebGPU device could not be restored: the page has no WebGPU adapter: requestAdapter() gave null',
    ]);
  });

  test("a restore whose new device is lost while its pipeline is held: two onLost calls, one restore-failed onError, no third adapter request, the first loss's failure still failure", async () => {
    let lost = 0;
    const { shader, errors } = make({ onLost: () => void lost++ });
    await ready(shader);
    env.fake.holdPipeline = true;
    env.fake.device.lose();
    await flush();
    const first = shader.failure!;
    expect(env.fake.devices.length).toBe(2);
    expect(env.fake.heldPipelines.length).toBe(1);
    env.fake.devices[1]!.loseAtOnce();
    await flush();
    expect(lost).toBe(2);
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatchObject({ code: 'draw' });
    expect(errors[0]!.message).toMatch(/could not be restored/);
    expect(env.fake.adapterRequests).toBe(2);
    expect(shader.failure).toBe(first);
    env.fake.heldPipelines[0]!.release();
    await flush();
    expect(shader.failure).toBe(first);
  });
});

describe('deadlines, on fake timers (§5.11.3, Deadlines)', () => {
  const STALL = 'shader: the GPU gave no outcome for a draw within 10 s';

  test("a draw's own pop left pending fails it at the second timer run, 11 s after the draw; onError once for repeated stalls; the draws behind it are applied as they come; a later success ends the failure; the pop's late result changes nothing", async () => {
    const { shader, errors } = make();
    await ready(shader);
    let holding = true;
    env.fake.hold = (p) => holding && p.label === 'draw';
    shader.set({ glow: 0.1 });
    const v1 = verdictOf(shader);
    const stuck = env.fake.pending('draw')[0]!;
    holding = false;
    shader.set({ glow: 0.2 });
    const v2 = verdictOf(shader);
    await flush();
    env.timers.advance(10_000);
    await flush();
    expect(shader.failure).toBeUndefined();
    env.timers.advance(999);
    await flush();
    expect(shader.failure).toBeUndefined();
    env.timers.advance(1);
    await flush();
    expect((await v1)?.message).toBe(STALL);
    expect(await v2).toBeUndefined();
    expect(shader.failure).toBeUndefined();
    expect(errors.map((e) => e.message)).toEqual([STALL]);
    // Repeated stalls, with no clean draw between: one report.
    holding = true;
    shader.set({ glow: 0.3 });
    shader.set({ glow: 0.4 });
    env.timers.advance(11_000);
    await flush();
    expect(shader.failure?.message).toBe(STALL);
    expect(errors.length).toBe(2);
    holding = false;
    shader.set({ glow: 0.5 });
    await flush();
    expect(shader.failure).toBeUndefined();
    stuck.resolve(new GPUValidationError('late'));
    await flush();
    expect(shader.failure).toBeUndefined();
    expect(errors.length).toBe(2);
  });

  test("an upload's pop left pending fails it 10 s after it was made and the grace; every draw that reused it fails with that failure; the next draw uploads again and succeeds", async () => {
    const { shader } = make();
    await ready(shader);
    let holding = true;
    env.fake.hold = (p) => holding && p.label === 'upload';
    shader.set({ tex: 'U' });
    const v1 = verdictOf(shader);
    holding = false;
    shader.set({ glow: 0.2 });
    const v2 = verdictOf(shader);
    env.timers.advance(11_000);
    await flush();
    const f = await v1;
    expect(f?.message).toBe(
      'shader: the GPU gave no outcome for texture "tex" within 10 s'
    );
    expect(await v2).toBe(f);
    const uploads = env.fake.uploads.length;
    shader.set({ glow: 0.3 });
    await flush();
    expect(env.fake.uploads.length).toBe(uploads + 1);
    expect(await verdictOf(shader)).toBeUndefined();
  });

  test("after dispose() with a pop pending, no timer is left, and no stall failure or onError comes; a loss with a pop pending leaves the timer set only for the restore's setup", async () => {
    const a = make();
    await ready(a.shader);
    env.fake.hold = (p) => p.label === 'draw';
    a.shader.set({ glow: 0.2 });
    expect(env.timers.count).toBe(1);
    a.shader.dispose();
    expect(env.timers.count).toBe(0);
    env.timers.advance(30_000);
    await flush();
    expect(a.errors).toEqual([]);
    tearDown();
    env = setUp();
    const backend = backends();
    const b = make();
    await ready(b.shader);
    env.fake.hold = (p) => p.label === 'draw' || p.label === 'setup';
    b.shader.set({ glow: 0.2 });
    env.fake.device.lose();
    await flush();
    // The restore's setup alone.
    expect(backend().deadlinesForTest).toBe(1);
    expect(env.timers.count).toBe(1);
  });

  test('a thaw: the clock moved on 10.1 s, and 30 s, with no timer run; the timer runs first, then the pop resolves: the draw is clean', async () => {
    for (const frozen of [10_100, 30_000]) {
      tearDown();
      env = setUp();
      const { shader, errors } = make();
      await ready(shader);
      env.fake.hold = (p) => p.label === 'draw';
      shader.set({ glow: 0.2 });
      const v = verdictOf(shader);
      env.timers.move(frozen);
      env.timers.runDue();
      release('draw');
      await flush();
      expect(await v).toBeUndefined();
      expect(errors).toEqual([]);
    }
  });

  test('a freeze that starts during the grace: the first run on time at 10 s, the clock then moved on to 20 s with no run, the timer first, then the pop: the draw fails with the stall, the limit Deadlines states', async () => {
    const { shader } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'draw';
    shader.set({ glow: 0.2 });
    const v = verdictOf(shader);
    env.timers.advance(10_000);
    env.timers.move(10_000);
    env.timers.runDue();
    release('draw');
    await flush();
    expect((await v)?.message).toBe(STALL);
  });

  test('a stuck pop with every timer run 2 s late, and 60 s late, fails at the second run, not later', async () => {
    for (const late of [2_000, 60_000]) {
      tearDown();
      env = setUp();
      const { shader } = make();
      await ready(shader);
      env.fake.hold = (p) => p.label === 'draw';
      const start = env.timers.t;
      shader.set({ glow: 0.2 });
      const v = verdictOf(shader);
      let settledAt: number | undefined;
      void v.then(() => (settledAt = env.timers.t));
      // First run at 10 s + late (grace to +1 s), second at 11 s + 2 × late.
      for (let i = 0; i < 4 && settledAt === undefined; i++) {
        env.timers.advance(10_000 + 3 * late, late);
        await flush();
      }
      expect((await v)?.message).toBe(STALL);
      expect(settledAt! - start).toBeLessThanOrEqual(
        11_000 + 2 * late + 10_000 + 3 * late
      );
    }
  });

  test("two stalls with no clean draw between, title's upload and then logo's: two onError calls, each naming its texture; a draw's own stall then a texture's: two; the same texture's upload stalling twice: one", async () => {
    const f = `struct Uniforms { glow: f32 }
@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return (textureSampleLevel(title, smp, uv, 0.0) + textureSampleLevel(logo, smp, uv, 0.0)) * u.glow;
}`;
    const run = async (steps: ('title' | 'logo' | 'draw')[]) => {
      tearDown();
      env = setUp();
      const errors: TempoError[] = [];
      const shader = createWgslShader({
        width: 4,
        height: 4,
        fragment: f,
        uniforms: { glow: 1 },
        textures: {
          title: { texture: gpuTexture(), source: 'T' },
          logo: { texture: gpuTexture(), source: 'L' },
        },
        onError: (e) => void errors.push(e),
      });
      await ready(shader);
      let n = 0;
      for (const step of steps) {
        n++;
        // Only this step's own outcome stalls: a texture's upload is told by
        // the copy just made (its pops follow it at once).
        env.fake.hold = (p) =>
          step === 'draw'
            ? p.label === 'draw'
            : p.label === 'upload' &&
              !!env.fake
                .tagOf(env.fake.copies.at(-1)!.source)
                ?.startsWith(step);
        if (step === 'draw') shader.set({ glow: n / 10 });
        else shader.set({ [step]: `${step}${n}` } as never);
        env.fake.hold = () => false;
        // The clean pops arrive in this task's microtasks, before any timer.
        await flush();
        env.timers.advance(11_000);
        await flush();
      }
      return errors;
    };
    const two = await run(['title', 'logo']);
    expect(two.map((e) => e.message)).toEqual([
      'shader: the GPU gave no outcome for texture "title" within 10 s',
      'shader: the GPU gave no outcome for texture "logo" within 10 s',
    ]);
    expect(two[0]).not.toBe(two[1]);
    expect((await run(['draw', 'title'])).length).toBe(2);
    expect((await run(['title', 'title'])).length).toBe(1);
  });
});

describe('author code (§5.11.3, Author code)', () => {
  test("a custom rasteriser that throws in load()'s first draw, and a writeBuffer() that throws there, reject every waiting load() with that failure and give onError nothing", async () => {
    for (const where of ['rasterize', 'writeBuffer'] as const) {
      tearDown();
      env = setUp();
      const tex = gpuTexture();
      let first = true;
      tex.hook = () => {
        if (where === 'rasterize' && !first) throw new Error('raster throws');
        first = false;
      };
      env.fake.holdDevice = where === 'writeBuffer';
      const { shader, errors } = make({ tex });
      const all = Promise.allSettled([shader.load(), shader.load()]);
      await flush();
      if (where === 'writeBuffer') {
        env.fake.heldDevices[0]!.device.throwNext(
          'writeBuffer',
          new Error('write throws')
        );
        env.fake.heldDevices[0]!.release();
        await flush();
      }
      const [r1, r2] = (await all) as PromiseRejectedResult[];
      expect(r1!.reason).toBe(r2!.reason);
      expect((r1!.reason as TempoError).message).toBe(
        where === 'rasterize' ? 'shader: raster throws' : 'shader: write throws'
      );
      expect(errors).toEqual([]);
    }
  });

  test('a rasteriser that calls dispose() and returns pixels leaves no GPU call after dispose(), no deadline entry and no timer; one that does so and then throws records nothing', async () => {
    for (const thenThrow of [false, true]) {
      tearDown();
      env = setUp();
      const backend = backends();
      const tex = gpuTexture();
      const { shader, errors } = make({ tex });
      await ready(shader);
      tex.hook = () => {
        shader.dispose();
        if (thenThrow) throw new Error('after dispose');
      };
      shader.set({ tex: 'D' });
      expect(env.fake.device.callsAfterDestroy).toBe(0);
      expect(backend().deadlinesForTest).toBe(0);
      expect(env.timers.count).toBe(0);
      expect(shader.failure).toBeUndefined();
      expect(errors).toEqual([]);
      await flush();
      expect(env.fake.device.callsAfterDestroy).toBe(0);
    }
  });

  test("a rasteriser that calls set() once with another source for its texture: the outer draw makes no more GPU calls, the last submit is the inner draw's, and the slot records the inner draw's source", async () => {
    const tex = gpuTexture();
    const { shader } = make({ tex });
    await ready(shader);
    let once = true;
    tex.hook = (s) => {
      if (s === 'outer' && once) {
        once = false;
        shader.set({ tex: 'inner' });
      }
    };
    const copies = env.fake.copies.length;
    shader.set({ tex: 'outer' });
    expect(env.fake.copies.length).toBe(copies + 1);
    expect(env.fake.frames.at(-1)!.textures).toEqual(['inner']);
    await flush();
    expect(shader.failure).toBeUndefined();
    const before = env.fake.copies.length;
    shader.set({ glow: 0.9 });
    expect(env.fake.copies.length).toBe(before);
  });

  test("a rasteriser that calls set() once, the inner draw submitting, and then throws: the canvas keeps the inner frame, failure stays undefined, the verdict is the inner draw's; the outer set() gives onError the throw's failure once, a write throws it, and in load()'s first draw the waiting load() calls reject with it", async () => {
    const tex = gpuTexture();
    const { shader, canvas, errors } = make({ tex });
    await ready(shader);
    let once = true;
    tex.hook = (s) => {
      if (s === 'outer' && once) {
        once = false;
        shader.set({ tex: 'inner' });
        throw new Error('outer throws');
      }
    };
    shader.set({ tex: 'outer' });
    const shown = contextOf(env.fake, canvas).shown;
    expect(shown?.textures).toEqual(['inner']);
    await flush();
    expect(contextOf(env.fake, canvas).shown).toBe(shown);
    expect(shader.failure).toBeUndefined();
    expect(await verdictOf(shader)).toBeUndefined();
    expect(errors.map((e) => e.message)).toEqual(['shader: outer throws']);
    // A write throws it.
    once = true;
    const program = createProgram();
    program.place(set(shader, { tex: 'outer' }), { at: 0 });
    const e = thrown(() => program.write(0)) as TempoError;
    expect(e.code).toBe('draw');
    expect((e.cause as TempoError).message).toBe('shader: outer throws');
    // In load()'s first draw.
    tearDown();
    env = setUp();
    const t2 = gpuTexture();
    let n = 0;
    const m = make({ tex: t2, source: 'outer' });
    t2.hook = (s) => {
      if (s === 'outer' && ++n === 2) {
        m.shader.set({ tex: 'inner' });
        throw new Error('outer throws');
      }
    };
    const all = Promise.allSettled([m.shader.load(), m.shader.load()]);
    await flush();
    const [r1, r2] = (await all) as PromiseRejectedResult[];
    expect((r1!.reason as TempoError).message).toBe('shader: outer throws');
    expect(r2!.reason).toBe(r1!.reason);
  });

  test("in load()'s first draw, a rasteriser that calls set() whose inner draw throws: onError gets that failure once, the waiting load() calls resolve by the outer draw's own outcome, the waiting failure stands, and a later load() draws again", async () => {
    const tex = gpuTexture();
    let n = 0;
    const { shader, errors } = make({ tex, source: 'outer' });
    tex.hook = (s) => {
      n++;
      if (s === 'outer' && n === 2) shader.set({ tex: 'inner' });
      if (s === 'inner') throw new Error('inner throws');
    };
    const waiting = shader.failure;
    const all = Promise.allSettled([shader.load(), shader.load()]);
    await flush();
    const [r1, r2] = await all;
    expect(r1!.status).toBe('fulfilled');
    expect(r2!.status).toBe('fulfilled');
    expect(errors.map((e) => e.message)).toEqual(['shader: inner throws']);
    expect(shader.failure?.message).toBe('shader: inner throws');
    void waiting;
    // The waiting failure stands under the inner draw's: a later load()
    // draws again.
    tex.hook = undefined;
    const frames = env.fake.frames.length;
    await ready(shader);
    expect(env.fake.frames.length).toBe(frames + 1);
    expect(shader.failure).toBeUndefined();
  });

  test("on a restore, a rasteriser that calls set() with the inner draw's pops held, then a loss after the restore's draw settled: a third adapter request and a second restore, not the restore-failed onError", async () => {
    const tex = gpuTexture();
    let restored = 0;
    const { shader, errors } = make({ tex, onRestored: () => void restored++ });
    await ready(shader);
    let once = true;
    tex.hook = () => {
      if (once && env.fake.devices.length === 2) {
        once = false;
        env.fake.hold = (p) => p.device.generation === 2 && p.label === 'draw';
        shader.set({ glow: 0.7 });
      }
    };
    env.fake.device.lose();
    await flush();
    expect(restored).toBe(1);
    env.fake.hold = () => false;
    env.fake.devices[1]!.lose();
    await flush();
    expect(env.fake.adapterRequests).toBe(3);
    expect(restored).toBe(2);
    expect(
      errors.filter((e) => /could not be restored/.test(e.message))
    ).toEqual([]);
  });

  test('a rasteriser that throws Object.create(null): onError gets the safe message with the value as cause, and the next draw settles', async () => {
    const tex = gpuTexture();
    const { shader, errors } = make({ tex });
    await ready(shader);
    const odd = Object.create(null) as object;
    tex.hook = (s) => {
      if (s === 'odd') throw odd;
    };
    shader.set({ tex: 'odd' });
    expect(errors[0]!.message).toBe(
      'shader: a thrown object whose message cannot be read'
    );
    expect(errors[0]!.cause).toBe(odd);
    shader.set({ tex: 'fine' });
    await flush();
    expect(await verdictOf(shader)).toBeUndefined();
  });

  test("a check() that disposes the shader inside set(), and inside load()'s test of every source, leaves no value assigned and no draw entered", async () => {
    let dispose: (() => void) | undefined;
    const tex: GpuTexture = gpuTexture();
    const check = tex.check!;
    tex.check = (s) => {
      dispose?.();
      check(s);
    };
    const { shader } = make({ tex });
    await ready(shader);
    dispose = () => shader.dispose();
    const frames = env.fake.frames.length;
    shader.set({ tex: 'new', glow: 0.9 });
    expect(shader.tex).toBe('A');
    expect(shader.glow).toBe(0.5);
    expect(env.fake.frames.length).toBe(frames);
    // In the test of every source.
    tearDown();
    env = setUp();
    let disposeIt = false;
    const t2 = gpuTexture({ waiting: ['W'] });
    const c2 = t2.check!;
    let m!: Made;
    t2.check = (s) => {
      if (disposeIt) m.shader.dispose();
      c2(s);
    };
    m = make({ tex: t2, source: 'W' });
    const p = m.shader.load();
    void p.catch(() => {});
    disposeIt = true;
    t2.finish('W');
    await flush();
    await expect(p).rejects.toMatchObject({ code: 'state' });
    expect(env.fake.frames).toEqual([]);
  });

  test("a rasteriser called ahead by load(A) that calls load(B) leaves only B's pixels kept", async () => {
    const tex = gpuTexture({ image: true });
    const { shader } = make({ tex });
    await ready(shader);
    let once = true;
    tex.hook = (s) => {
      if (s === 'A2' && once) {
        once = false;
        void shader.load({ tex: 'B2' });
      }
    };
    await shader.load({ tex: 'A2' });
    await flush();
    const calls = tex.calls.length;
    shader.set({ tex: 'B2' });
    expect(tex.calls.length).toBe(calls);
    shader.set({ tex: 'A2' });
    expect(tex.calls.length).toBe(calls + 1);
  });

  test('an onError, onLost and onRestored each written async and rejecting after an await send the rejection to reportError, with no unhandled rejection, and the callbacks keep their order', async () => {
    const order: string[] = [];
    const tex = gpuTexture();
    const { shader } = make({
      tex,
      onError: async () => {
        order.push('error');
        await null;
        throw new Error('async onError');
      },
      onLost: async () => {
        order.push('lost');
        await null;
        throw new Error('async onLost');
      },
      onRestored: async () => {
        order.push('restored');
        await null;
        throw new Error('async onRestored');
      },
    });
    await ready(shader);
    tex.hook = () => {
      throw new Error('restore draw fails');
    };
    env.fake.device.lose();
    await flush();
    expect(order).toEqual(['lost', 'error', 'restored']);
    expect((env.reported as Error[]).map((e) => e.message).sort()).toEqual([
      'async onError',
      'async onLost',
      'async onRestored',
    ]);
  });

  test('a second onLost that disposes the shader and then configures the canvas leaves that configuration', async () => {
    let n = 0;
    let shader!: Made['shader'];
    let canvas!: HTMLCanvasElement;
    ({ shader, canvas } = make({
      onLost: () => {
        if (++n === 2) {
          shader.dispose();
          contextOf(env.fake, canvas).configure({
            device: env.fake.devices[1]!,
            format: 'rgba8unorm',
          });
        }
      },
    }));
    await ready(shader);
    env.fake.holdPipeline = true;
    env.fake.device.lose();
    await flush();
    env.fake.devices[1]!.loseAtOnce();
    await flush();
    expect(n).toBe(2);
    expect(contextOf(env.fake, canvas).configuration?.format).toBe(
      'rgba8unorm'
    );
  });

  test('a dispose() while requestDevice() is pending makes no error in run()', async () => {
    env.fake.holdDevice = true;
    const { shader } = make();
    void shader.load().catch(() => {});
    await flush();
    shader.dispose();
    env.fake.heldDevices[0]!.release();
    await flush();
    expect(env.reported).toEqual([]);
  });
});

describe('author values read once (§5.11.3, A read is a call)', () => {
  for (const key of ['message', 'name'] as const) {
    test(`a rasteriser that throws an Error whose ${key} getter calls set() once with another source: the canvas keeps the inner frame, failure stays undefined, and onError gets the throw's failure once`, async () => {
      const tex = gpuTexture();
      const { shader, canvas, errors } = make({ tex });
      await ready(shader);
      let once = true;
      tex.hook = (s) => {
        if (s !== 'outer') return;
        const e = new Error('outer');
        Object.defineProperty(e, key, {
          get() {
            if (once) {
              once = false;
              shader.set({ tex: 'inner' });
            }
            return key === 'message' ? 'outer' : 'Error';
          },
        });
        throw e;
      };
      shader.set({ tex: 'outer' });
      await flush();
      expect(contextOf(env.fake, canvas).shown?.textures).toEqual(['inner']);
      expect(shader.failure).toBeUndefined();
      expect(errors.map((e) => e.message)).toEqual(['shader: outer']);
    });
  }

  test('a thrown non-Error whose toString disposes the shader: no call on the destroyed device, nothing recorded', async () => {
    const tex = gpuTexture();
    const { shader, errors } = make({ tex });
    await ready(shader);
    tex.hook = () => {
      throw {
        toString() {
          shader.dispose();
          return 'odd';
        },
      };
    };
    shader.set({ tex: 'x' });
    await flush();
    expect(env.fake.device.callsAfterDestroy).toBe(0);
    expect(errors).toEqual([]);
    expect(shader.failure).toBeUndefined();
  });

  test("a rasteriser that returns an ImageData with an own width getter that calls set(): the getter is never called, and the draw copies the ImageData's real size", async () => {
    const tex = gpuTexture();
    const { shader } = make({ tex });
    await ready(shader);
    let called = false;
    tex.hook = (s) => {
      if (s !== 'own') return undefined;
      const img = taggedImage('own', 3, 2);
      Object.defineProperty(img, 'width', {
        get() {
          called = true;
          shader.set({ tex: 'B' });
          return 99;
        },
      });
      return img;
    };
    shader.set({ tex: 'own' });
    expect(called).toBe(false);
    expect(env.fake.copies.at(-1)!.size).toEqual([3, 2]);
  });

  test("a Proxy around an ImageData: the draw fails with §5.11.1's message; a trap that calls set() leaves the inner draw shown", async () => {
    const tex = gpuTexture();
    const { shader, canvas, errors } = make({ tex });
    await ready(shader);
    tex.hook = (s) =>
      s === 'proxy' ? new Proxy(taggedImage('p'), {}) : undefined;
    shader.set({ tex: 'proxy' });
    expect(errors.at(-1)!.message).toMatch(
      /rasterize\(\) must return a canvas, an OffscreenCanvas or an ImageData/
    );
    let once = true;
    tex.hook = (s) =>
      s === 'trap'
        ? new Proxy(taggedImage('t'), {
            get(t, k, r) {
              if (once) {
                once = false;
                shader.set({ tex: 'inner' });
              }
              return Reflect.get(t, k, r) as unknown;
            },
          })
        : undefined;
    shader.set({ tex: 'trap' });
    await flush();
    expect(contextOf(env.fake, canvas).shown?.textures ?? ['inner']).toEqual([
      'inner',
    ]);
  });

  test('the same own getter on pixels rasterised ahead, calling load(): never called, the pixels kept for the current call', async () => {
    const tex = gpuTexture();
    const { shader } = make({ tex });
    await ready(shader);
    let called = false;
    tex.hook = (s) => {
      if (s !== 'ahead') return undefined;
      const img = taggedImage('ahead');
      Object.defineProperty(img, 'width', {
        get() {
          called = true;
          void shader.load({ tex: 'other' });
          return 1;
        },
      });
      return img;
    };
    await shader.load({ tex: 'ahead' });
    expect(called).toBe(false);
    const calls = tex.calls.length;
    shader.set({ tex: 'ahead' });
    expect(tex.calls.length).toBe(calls);
  });

  test('a rasteriser that returns a promise that rejects: the draw fails, with no unhandled rejection', async () => {
    const tex = gpuTexture();
    const { shader, errors } = make({ tex });
    await ready(shader);
    tex.hook = (s) =>
      s === 'async' ? Promise.reject(new Error('later')) : undefined;
    shader.set({ tex: 'async' });
    await flush();
    expect(errors.at(-1)!.message).toMatch(/rasterize\(\) must return/);
  });

  test('a first load() given an object whose getter disposes the shader throws state; no adapter is asked for, the canvas is not configured', () => {
    const { shader, canvas } = make();
    const sources = {
      get tex() {
        shader.dispose();
        return 'A';
      },
    };
    expect(() => shader.load(sources)).toThrow(/disposed/);
    expect(env.fake.adapterRequests).toBe(0);
    expect(contextOf(env.fake, canvas).configuration).toBeNull();
  });

  test('set() given a getter that gives a valid value on its first read and not on its second: the first is checked and drawn', async () => {
    const { shader } = make();
    await ready(shader);
    let n = 0;
    shader.set({
      get glow() {
        return n++ === 0 ? 0.25 : ('bad' as never);
      },
    });
    expect(shader.glow).toBe(0.25);
    await flush();
    expect(f32(env.fake.frames.at(-1)!, OFFSETS.glow)).toBe(0.25);
  });

  test("a refused object value whose toString draws: 'not an object' (by its type), and no draw", async () => {
    const { shader } = make();
    await ready(shader);
    const frames = env.fake.frames.length;
    const e = thrown(() =>
      shader.set({
        glow: {
          toString() {
            shader.set({ tex: 'drawn' });
            return '1';
          },
        } as never,
      })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(e.message).toBe(
      'shader.set: glow: uniform glow (float) takes a number, not an object'
    );
    expect(env.fake.frames.length).toBe(frames);
  });

  test('a texture given as a Proxy whose traps count: no trap runs after the shader is made', async () => {
    let traps = 0;
    const tex = new Proxy(gpuTexture(), {
      get(t, k, r) {
        traps++;
        return Reflect.get(t, k, r) as unknown;
      },
    });
    const { shader } = make({ tex });
    const after = traps;
    await ready(shader);
    shader.set({ tex: 'B' });
    await shader.load({ tex: 'C' });
    expect(traps).toBe(after);
  });

  test("a value under the shader's own property replaced by a getter: the getter is not called, and the draw fails as for a value of the wrong type", async () => {
    const { shader, errors } = make();
    await ready(shader);
    let called = false;
    Object.defineProperty(shader, 'glow', {
      get() {
        called = true;
        return 0.5;
      },
      configurable: true,
    });
    shader.set({ tex: 'B' });
    expect(called).toBe(false);
    expect(errors.at(-1)!.message).toBe(
      'shader: uniform glow (float) takes a number, not undefined'
    );
  });
});

describe("check()'s returned value (§5.11.3, What check() returns)", () => {
  test("an async check() makes the factory throw build; one that becomes async after creation is refused by set() with bind, by core's binder through place() with bind, and in the test of every source as not loaded", async () => {
    const asyncTex = {
      rasterize: () => taggedCanvas('x'),
      check: async () => {},
    };
    expect(() =>
      createWgslShader({
        width: 4,
        height: 4,
        fragment: '@fragment fn f() -> @location(0) vec4f { return vec4f(); }',
        textures: { t: { texture: asyncTex, source: 'x' } },
      })
    ).toThrow(/check\(\) returned a value/);
    let later = false;
    const tex = gpuTexture();
    const check = tex.check!;
    tex.check = (s) =>
      (later ? Promise.reject(new Error('async')) : check(s)) as never;
    const { shader } = make({ tex });
    later = true;
    expect(() => shader.set({ tex: 'B' })).toThrow(
      /shader\.set: tex: texture tex: check\(\) returned a value/
    );
    const program = createProgram();
    const e = thrown(() =>
      program.place(set(shader, { tex: 'C' }), { at: 0 })
    ) as TempoError;
    expect(e.code).toBe('bind');
    // The test of every source: not loaded, so load() draws nothing.
    const p = shader.load();
    await flush();
    await p;
    expect(env.fake.frames).toEqual([]);
    expect(shader.failure?.message).toBe(
      'shader: waiting for load(), which gets the WebGPU device'
    );
  });

  test("a first texture's check() that disposes the shader, in set() and in the test of every source: the second texture's check() is not called", async () => {
    let disposeNow = false;
    let secondCalls = 0;
    const a = gpuTexture();
    const ca = a.check!;
    let m!: ReturnType<typeof make2>;
    a.check = (s) => {
      if (disposeNow) m.shader.dispose();
      ca(s);
    };
    const b = gpuTexture({ waiting: ['B'] });
    const cb = b.check!;
    b.check = (s) => {
      secondCalls++;
      cb(s);
    };
    m = make2({ a, b });
    const p = m.shader.load();
    void p.catch(() => {});
    await flush();
    disposeNow = true;
    secondCalls = 0;
    b.finish('B');
    await flush();
    expect(secondCalls).toBe(0);
    await expect(p).rejects.toMatchObject({ code: 'state' });
  });

  test("a check() that throws Object.create(null) through place(): a bind error whose cause is the backend's refusal and whose cause.cause is the thrown value; an Error whose message is 5 thrown by a rasteriser gives 'shader: 5'", async () => {
    const odd = Object.create(null) as object;
    const tex = gpuTexture();
    const check = tex.check!;
    tex.check = (s) => {
      if (s === 'odd') throw odd;
      check(s);
    };
    const { shader, errors } = make({ tex });
    const program = createProgram();
    const e = thrown(() =>
      program.place(set(shader, { tex: 'odd' }), { at: 0 })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(e.cause).toBeInstanceOf(Error);
    expect((e.cause as Error).message).toBe(
      'a thrown object whose message cannot be read'
    );
    expect((e.cause as Error).cause).toBe(odd);
    await ready(shader);
    tex.hook = (s) => {
      if (s === 'five') {
        const err = new Error('x');
        (err as unknown as { message: number }).message = 5;
        throw err;
      }
    };
    shader.set({ tex: 'five' });
    expect(errors.at(-1)!.message).toBe('shader: 5');
  });
});

describe('own failures, destinations and order (§5.11.3)', () => {
  test("a rasteriser that calls another shader's set() with a refused value, its bind error escaping: failure and onError get a draw failure of this shader with that error as cause", async () => {
    const other = make();
    const tex = gpuTexture();
    const { shader, errors } = make({ tex });
    await ready(shader);
    tex.hook = (s) => {
      if (s === 'x') other.shader.set({ glow: 'bad' as never });
    };
    shader.set({ tex: 'x' });
    const f = shader.failure!;
    expect(f.code).toBe('draw');
    expect((f.cause as TempoError).code).toBe('bind');
    expect(errors).toEqual([f]);
  });

  test('a thrown TempoError with a key getter, and an onError that puts a key getter calling set() on the failure it gets, then a second failing draw: neither getter is called', async () => {
    let called = 0;
    const tex = gpuTexture();
    let shader!: Made['shader'];
    ({ shader } = make({
      tex,
      onError: (f) => {
        Object.defineProperty(f, 'key', {
          get() {
            called++;
            shader.set({ glow: 0.1 });
            return 'k';
          },
        });
      },
    }));
    await ready(shader);
    tex.hook = (s) => {
      const e = new TempoError('draw', `x ${s}`);
      Object.defineProperty(e, 'key', {
        get() {
          called++;
          return 'k';
        },
      });
      throw e;
    };
    shader.set({ tex: 'one' });
    shader.set({ tex: 'two' });
    expect(called).toBe(0);
  });

  test("with source A drawn, gain made read-only, then set({ source: 'B', gain: 0.5 }): bind, the source still A, no new draw; the same for gain replaced by an accessor", async () => {
    for (const how of ['read-only', 'accessor'] as const) {
      tearDown();
      env = setUp();
      const { shader } = make();
      await ready(shader);
      if (how === 'read-only')
        Object.defineProperty(shader, 'glow', { writable: false });
      else
        Object.defineProperty(shader, 'glow', {
          get: () => 0.5,
          set: () => {},
        });
      const submits = env.fake.frames.length;
      const e = thrown(() => shader.set({ tex: 'B', glow: 0.5 })) as TempoError;
      expect(e.code).toBe('bind');
      expect(e.message).toBe(
        'shader.set: glow: the property cannot be written'
      );
      expect(shader.tex).toBe('A');
      expect(env.fake.frames.length).toBe(submits);
    }
  });

  test('on a disposed shader, load() and set() given an object whose getter throws: state, the getter not called', () => {
    const { shader } = make();
    shader.dispose();
    let called = false;
    const values = {
      get tex() {
        called = true;
        throw new Error('getter');
      },
    };
    expect(() => shader.load(values as never)).toThrow(
      expect.objectContaining({ code: 'state' })
    );
    expect(() => shader.set(values as never)).toThrow(
      expect.objectContaining({ code: 'state' })
    );
    expect(called).toBe(false);
  });

  test('a source replaced by a getter: load() with no argument and the test of every source do not call it', async () => {
    const { shader } = make();
    let called = false;
    Object.defineProperty(shader, 'tex', {
      get() {
        called = true;
        return 'A';
      },
      configurable: true,
    });
    const p = shader.load();
    await flush();
    await p;
    expect(called).toBe(false);
  });

  test('pixels kept ahead from an ImageData whose data has an own constructor with Symbol.species: not called', async () => {
    const tex = gpuTexture();
    const { shader } = make({ tex });
    await ready(shader);
    let called = false;
    tex.hook = (s) => {
      if (s !== 'species') return undefined;
      const img = taggedImage('species');
      const data = img.data;
      Object.defineProperty(data, 'constructor', {
        value: {
          get [Symbol.species]() {
            called = true;
            return Uint8ClampedArray;
          },
        },
      });
      return img;
    };
    await shader.load({ tex: 'species' });
    expect(called).toBe(false);
  });

  test("the setup's start reached on a disposed shader (a test hook): the waiting load() rejects with state", async () => {
    const backend = backends();
    env.fake.holdAdapter = true;
    const { shader } = make();
    const p = shader.load();
    void p.catch(() => {});
    await flush();
    const b = backend();
    shader.dispose();
    await expect(p).rejects.toMatchObject({ code: 'state' });
    // A start after the disposal settles every waiting load() with state.
    b.startForTest();
    expect(env.fake.adapterRequests).toBe(1);
  });
});

describe('thenables and destinations (§5.11.3, No failure is a thenable)', () => {
  test('a draw that fails at once in set(), whose onError assigns the failure a then, defines one, or gives it a prototype with one: each throws inside onError, and the verdict is the failure; the same for a draw during a loss', async () => {
    for (const how of ['assign', 'define', 'prototype'] as const) {
      tearDown();
      env = setUp();
      const tex = gpuTexture();
      const { shader } = make({
        tex,
        onError: (f) => {
          const then = (r: (v: unknown) => void) => r(undefined);
          if (how === 'assign') (f as unknown as { then: unknown }).then = then;
          else if (how === 'define')
            Object.defineProperty(f, 'then', { value: () => {} });
          else Object.setPrototypeOf(f, { then });
        },
      });
      await ready(shader);
      tex.hook = () => {
        throw new Error('fails');
      };
      shader.set({ tex: 'x' });
      const v = await verdictOf(shader);
      expect(v).toBe(shader.failure);
      // Recorded under the outstanding failure: the same object.
      shader.set({ tex: 'y' });
      expect(await verdictOf(shader)).toBe(v);
      expect(env.reported.length).toBe(how === 'prototype' ? 0 : 2);
    }
    // A draw during a loss: the lost failure, handed out by failure.
    tearDown();
    env = setUp();
    const { shader } = make({
      onError: (f) => {
        (f as unknown as { then: unknown }).then = (r: (v: unknown) => void) =>
          r(undefined);
      },
    });
    await ready(shader);
    env.fake.holdDevice = true;
    env.fake.device.lose();
    await flush();
    const lost = shader.failure!;
    shader.set({ glow: 0.2 });
    expect(await verdictOf(shader)).toBe(lost);
  });

  test('a verdict promise given an own then by a test: refused (frozen)', async () => {
    const { shader } = make();
    await ready(shader);
    const v = verdictOf(shader);
    expect(() => {
      (v as unknown as { then: unknown }).then = () => {};
    }).toThrow(TypeError);
  });

  test("after delete shader.gain, a setter for gain on the shader's prototype that sets source and throws, then set({ source: 'B', gain: 0.5 }): the setter is never called, gain is an own data property, writable, enumerable and configurable, and B is drawn; an existing property made non-enumerable keeps that", async () => {
    const { shader } = make();
    await ready(shader);
    delete (shader as Record<string, unknown>).glow;
    const proto = Object.getPrototypeOf(shader) as object;
    let called = false;
    Object.defineProperty(proto, 'glow', {
      set() {
        called = true;
        throw new Error('setter');
      },
      configurable: true,
    });
    try {
      Object.defineProperty(shader, 'time', { enumerable: false });
      shader.set({ tex: 'B', glow: 0.5, time: 1 });
      expect(called).toBe(false);
      expect(Object.getOwnPropertyDescriptor(shader, 'glow')).toEqual({
        value: 0.5,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      expect(Object.getOwnPropertyDescriptor(shader, 'time')!.enumerable).toBe(
        false
      );
      await flush();
      expect(env.fake.frames.at(-1)!.textures).toEqual(['B']);
    } finally {
      delete (proto as Record<string, unknown>).glow;
    }
  });

  test("dispose() while a draw's scopes are pending, after an earlier onError gave the failures' prototype a then, and with a reaction that assigns the cancel failure a then: the verdict is the cancel failure", async () => {
    const proto = TempoError.prototype as unknown as { then?: unknown };
    for (const then of [(r: (v: unknown) => void) => r(undefined), () => {}]) {
      tearDown();
      env = setUp();
      const { shader } = make();
      await ready(shader);
      env.fake.hold = (p) => p.label === 'draw';
      shader.set({ glow: 0.2 });
      const v = verdictOf(shader);
      proto.then = then;
      let f: TempoError | undefined;
      try {
        shader.dispose();
        // Read through a reaction of the frozen promise, before the then
        // on the prototype is taken away.
        void v.then((x) => (f = x));
        await flush(5);
      } finally {
        delete proto.then;
      }
      expect(f).toMatchObject({
        code: 'state',
        message: 'shader: disposed before the draw settled',
      });
    }
    // A reaction that assigns the cancel failure a then before a host awaits it.
    env.fake.hold = () => false;
    const { shader } = make();
    await ready(shader);
    env.fake.hold = (p) => p.label === 'draw';
    shader.set({ glow: 0.3 });
    const v = verdictOf(shader);
    let threw = false;
    void v.then((f) => {
      try {
        (f as unknown as { then: unknown }).then = (r: (x: unknown) => void) =>
          r(undefined);
      } catch {
        threw = true;
      }
    });
    shader.dispose();
    const f = await v;
    expect(threw).toBe(true);
    expect(f?.code).toBe('state');
  });

  test("dispose() while a draw's scopes are pending, after an onError put a getter-only name on TempoError.prototype, then on Error.prototype, and one with a counting setter: the verdict is the cancel failure, its name an own data property, the setter never called", async () => {
    for (const where of [TempoError.prototype, Error.prototype]) {
      for (const kind of ['getter', 'setter'] as const) {
        tearDown();
        env = setUp();
        const { shader } = make();
        await ready(shader);
        env.fake.hold = (p) => p.label === 'draw';
        shader.set({ glow: 0.2 });
        const v = verdictOf(shader);
        const before = Object.getOwnPropertyDescriptor(where, 'name');
        let setterCalls = 0;
        Object.defineProperty(where, 'name', {
          configurable: true,
          ...(kind === 'getter'
            ? { get: () => 'poisoned' }
            : {
                get: () => 'poisoned',
                set: () => {
                  setterCalls++;
                },
              }),
        });
        try {
          shader.dispose();
          const f = (await v)!;
          expect(f.code).toBe('state');
          expect(Object.getOwnPropertyDescriptor(f, 'name')).toMatchObject({
            value: 'TempoError',
            writable: true,
            enumerable: true,
            configurable: true,
          });
          expect(setterCalls).toBe(0);
        } finally {
          if (before) Object.defineProperty(where, 'name', before);
          else delete (where as unknown as Record<string, unknown>).name;
        }
      }
    }
  });

  test('a counting then getter on Object.prototype and on Array.prototype, through a load(), a draw that settles and a dispose() with a draw pending: never read', async () => {
    const { shader } = make();
    let reads = 0;
    const getter = {
      configurable: true,
      get() {
        reads++;
        return undefined;
      },
    };
    Object.defineProperty(Object.prototype, 'then', getter);
    Object.defineProperty(Array.prototype, 'then', getter);
    try {
      const p = shader.load();
      await flush();
      await p;
      shader.set({ glow: 0.2 });
      await flush();
      await verdictOf(shader);
      env.fake.hold = (pop) => pop.label === 'draw';
      shader.set({ glow: 0.3 });
      const v = verdictOf(shader);
      shader.dispose();
      await v;
    } finally {
      delete (Object.prototype as Record<string, unknown>).then;
      delete (Array.prototype as unknown as Record<string, unknown>).then;
    }
    expect(reads).toBe(0);
  });

  test('a get on Object.prototype through a dispose() with a draw pending: the verdict is the cancel failure, the getter never called; the same get, then set({ gain: 0.5 }): it draws, and gain keeps its attributes; writable: false on Object.prototype, then two set() calls: both draw', async () => {
    const { shader } = make();
    await ready(shader);
    let calls = 0;
    Object.defineProperty(Object.prototype, 'get', {
      configurable: true,
      get() {
        calls++;
        return undefined;
      },
    });
    // vitest's expect defines properties itself: the checks come after
    // the getter is taken away.
    let drew = 0;
    let attrs: PropertyDescriptor | undefined;
    let v: Promise<TempoError | undefined>;
    try {
      const frames = env.fake.frames.length;
      shader.set({ glow: 0.5 });
      drew = env.fake.frames.length - frames;
      attrs = Object.getOwnPropertyDescriptor(shader, 'glow');
      env.fake.hold = (p) => p.label === 'draw';
      shader.set({ glow: 0.6 });
      v = verdictOf(shader);
      shader.dispose();
    } finally {
      delete (Object.prototype as Record<string, unknown>).get;
    }
    expect(drew).toBe(1);
    expect(attrs).toMatchObject({
      writable: true,
      enumerable: true,
      configurable: true,
    });
    expect((await v)?.code).toBe('state');
    expect(calls).toBe(0);
    tearDown();
    env = setUp();
    const m = make();
    await ready(m.shader);
    Object.defineProperty(Object.prototype, 'writable', {
      configurable: true,
      value: false,
    });
    let drew2 = 0;
    try {
      const frames = env.fake.frames.length;
      m.shader.set({ glow: 0.1 });
      m.shader.set({ glow: 0.2 });
      drew2 = env.fake.frames.length - frames;
    } finally {
      delete (Object.prototype as Record<string, unknown>).writable;
    }
    expect(drew2).toBe(2);
    expect(m.shader.glow).toBe(0.2);
  });
});

describe('textures (§5.11.3, Rasterising ahead; Only a 2D canvas)', () => {
  test('a custom texture whose check() and load() read this.assets and set this.builtin: they see the texture, a source loaded through this passes check(), and the draw still makes the 2D check on the canvas it returns', async () => {
    const tex = {
      assets: new Set<string>(),
      builtin: false,
      async load(this: { assets: Set<string>; builtin: boolean }, s: string) {
        this.assets.add(s);
        this.builtin = true;
      },
      check(this: { assets: Set<string> }, s: string) {
        if (s && !this.assets.has(s)) throw new Error(`${s} not loaded`);
      },
      rasterize: (s: string) =>
        taggedCanvas(s, s === 'flat' ? 'bitmaprenderer' : '2d'),
    };
    const shader = createWgslShader({
      width: 4,
      height: 4,
      fragment:
        '@fragment fn f(@location(0) uv: vec2f) -> @location(0) vec4f { return textureSampleLevel(t, smp, uv, 0.0); }',
      textures: { t: { texture: tex, source: 'a' } },
      onError: () => {},
    });
    await ready(shader);
    expect(tex.assets.has('a')).toBe(true);
    expect(tex.builtin).toBe(true);
    expect(shader.failure).toBeUndefined();
    await shader.load({ t: 'flat' });
    shader.set({ t: 'flat' });
    expect(shader.failure?.message).toMatch(
      /rasterize\(\) returned a canvas whose context is not 2D/
    );
  });

  test('an imageTexture spread into a wrapper with its own rasterize, which draws every source into one canvas, in two slots: the wrapper is custom, nothing is kept for it, each slot uploads the canvas it returned, directly', async () => {
    const one = taggedCanvas('');
    const wrapper = {
      ...imageTexture({ width: 4, height: 4 }),
      load: async () => {},
      check: () => {},
      rasterize(s: string) {
        (one as unknown as { source: string }).source = s;
        return one;
      },
    };
    let calls = 0;
    const counted = {
      ...wrapper,
      rasterize(s: string) {
        calls++;
        return wrapper.rasterize(s);
      },
    };
    const m = make2({
      a: counted as never,
      b: counted as never,
      sources: ['', ''],
    });
    await ready(m.shader);
    calls = 0;
    await m.shader.load({ a: 'red', b: 'blue' });
    expect(env.fake.drawImages).toEqual([]);
    m.shader.set({ a: 'red', b: 'blue' });
    expect(calls).toBe(4);
    expect(env.fake.frames.at(-1)!.textures).toEqual(['red', 'blue']);
  });

  test("an imageTexture spread keeping the built-in's rasterize and replacing only check is kept by reference; a textTexture spread the same way keeps 'scratch' (copied)", () => {
    const img = imageTexture({ width: 4, height: 4 });
    const spread = { ...img, check: () => {} };
    expect(KINDS_OF.get(spread.rasterize)).toBe('kept');
    const txt = textTexture({
      family: 'Graphic Sans',
      size: 10,
      width: 4,
      height: 4,
    });
    expect(KINDS_OF.get({ ...txt, check: () => {} }.rasterize)).toBe('scratch');
    expect(KINDS_OF.get(pathTexture({ width: 4, height: 4 }).rasterize)).toBe(
      'scratch'
    );
    expect(KINDS_OF.get(svgTexture({ width: 4, height: 4 }).rasterize)).toBe(
      'kept'
    );
  });

  test('one textTexture-like scratch rasteriser in two slots, loaded ahead with two sources: each slot shows its own source; a scratch source loaded ahead, then a draw of another, then a set() of the first: the first is shown, not rasterised again', async () => {
    const one = taggedCanvas('');
    let calls = 0;
    const scratchTex = {
      rasterize(s: string) {
        calls++;
        (one as unknown as { source: string }).source = s;
        return one;
      },
    };
    KINDS_OF.set(scratchTex.rasterize, 'scratch');
    const m = make2({
      a: scratchTex as never,
      b: scratchTex as never,
      sources: ['', ''],
    });
    await ready(m.shader);
    await m.shader.load({ a: 'Ola', b: 'Kari' });
    calls = 0;
    m.shader.set({ a: 'Ola', b: 'Kari' });
    expect(calls).toBe(0);
    expect(env.fake.frames.at(-1)!.textures).toEqual(['Ola', 'Kari']);
    await m.shader.load({ a: 'Per' });
    m.shader.set({ a: 'Pål' });
    calls = 0;
    m.shader.set({ a: 'Per' });
    expect(calls).toBe(0);
    expect(env.fake.frames.at(-1)!.textures).toEqual(['Per', 'Kari']);
  });

  test("canvas sources: a rasteriser that returns a bitmaprenderer, webgl2 or webgpu canvas fails its draw with the not-2D message, and the next draw copies again; one with no context fails with the copy's throw and getContext() is never called on it", async () => {
    for (const kind of ['bitmaprenderer', 'webgl2', 'webgpu'] as const) {
      tearDown();
      env = setUp();
      const tex = gpuTexture();
      const { shader, errors } = make({ tex });
      await ready(shader);
      tex.hook = (s) => (s === 'odd' ? taggedCanvas('odd', kind) : undefined);
      shader.set({ tex: 'odd' });
      expect(errors.at(-1)!.message).toBe(
        'shader: texture tex: rasterize() returned a canvas whose context is not 2D; draw it into a 2D canvas inside rasterize(), right after rendering it (a WebGL canvas made with preserveDrawingBuffer false is blank in a later task)'
      );
      const copies = env.fake.copies.length;
      shader.set({ tex: 'odd' });
      expect(env.fake.copies.length).toBe(copies + 1);
    }
    tearDown();
    env = setUp();
    const tex = gpuTexture();
    const { shader, errors } = make({ tex });
    await ready(shader);
    const bare = taggedCanvas('bare', 'none');
    tex.hook = (s) => (s === 'bare' ? bare : undefined);
    shader.set({ tex: 'bare' });
    expect(errors.at(-1)!.message).toMatch(/fails extracting valid resource/);
    // Asked for any context, the fake would have made one for it.
    expect(env.fake.contexts.has(bare)).toBe(false);
  });

  test("an OffscreenCanvas from a custom rasteriser: a 2D one uploads and is shown; a webgl2 one fails with the not-2D message; one with no context fails with the copy's throw and gets no context", async () => {
    const tex = gpuTexture();
    const { shader, canvas, errors } = make({ tex });
    await ready(shader);
    const bare = taggedOffscreen('bare', 'none');
    tex.hook = (s) =>
      s === 'flat'
        ? taggedOffscreen('flat')
        : s === 'gl'
          ? taggedOffscreen('gl', 'webgl2')
          : s === 'bare'
            ? bare
            : undefined;
    shader.set({ tex: 'flat' });
    await flush();
    expect(await verdictOf(shader)).toBeUndefined();
    expect(contextOf(env.fake, canvas).shown!.textures).toEqual(['flat']);
    shader.set({ tex: 'gl' });
    expect(errors.at(-1)!.message).toMatch(
      /rasterize\(\) returned a canvas whose context is not 2D/
    );
    shader.set({ tex: 'bare' });
    expect(errors.at(-1)!.message).toMatch(/fails extracting valid resource/);
    expect(env.fake.contexts.has(bare)).toBe(false);
  });

  test('load() keeps no custom canvas, a 2D one included, and makes no GPU call for it: the first draw rasterises it again; a 2D canvas uploads; a custom ImageData is kept and not rasterised again', async () => {
    const tex = gpuTexture();
    const { shader } = make({ tex });
    await ready(shader);
    const log = env.fake.log.length;
    await shader.load({ tex: 'C1' });
    expect(env.fake.log.length).toBe(log);
    const calls = tex.calls.length;
    shader.set({ tex: 'C1' });
    expect(tex.calls.length).toBe(calls + 1);
    expect(env.fake.uploads.at(-1)).toBe('C1');
    const img = gpuTexture({ image: true });
    const m = make({ tex: img });
    await ready(m.shader);
    await m.shader.load({ tex: 'I1' });
    const icalls = img.calls.length;
    m.shader.set({ tex: 'I1' });
    expect(img.calls.length).toBe(icalls);
    expect(env.fake.uploads.at(-1)).toBe('I1');
  });

  test("captured platform functions: Reflect.apply, drawImage and the fake's copyExternalImageToTexture replaced after the factory ran, then a load() of a scratch source and a draw: none of them is called; the same for GPUError's message, GPUCompilationInfo's messages, GPUCompilationMessage's type and GPUTextureUsage", async () => {
    const one = taggedCanvas('');
    const scratchTex = {
      rasterize(s: string) {
        (one as unknown as { source: string }).source = s;
        return one;
      },
    };
    KINDS_OF.set(scratchTex.rasterize, 'scratch');
    env.fake.compileMessages = [];
    const shader = createWgslShader({
      width: 4,
      height: 4,
      fragment:
        'struct Uniforms { glow: f32 }\n@fragment fn f(@location(0) uv: vec2f) -> @location(0) vec4f { return textureSampleLevel(t, smp, uv, 0.0) * u.glow; }',
      uniforms: { glow: 1 },
      textures: { t: { texture: scratchTex, source: '' } },
      onError: () => {},
    });
    let calls = 0;
    const apply = Reflect.apply;
    const drawImage = Fake2d.prototype.drawImage;
    const copy = GPUQueue.prototype.copyExternalImageToTexture;
    const message = Object.getOwnPropertyDescriptor(
      GPUError.prototype,
      'message'
    )!;
    const messages = Object.getOwnPropertyDescriptor(
      GPUCompilationInfo.prototype,
      'messages'
    )!;
    const type = Object.getOwnPropertyDescriptor(
      GPUCompilationMessage.prototype,
      'type'
    )!;
    const usage = (globalThis as Record<string, unknown>).GPUTextureUsage;
    Reflect.apply = ((...a: Parameters<typeof apply>) => {
      calls++;
      return apply(...a);
    }) as typeof apply;
    Fake2d.prototype.drawImage = function (this: Fake2d, ...a: [unknown]) {
      calls++;
      return drawImage.apply(this, a);
    };
    GPUQueue.prototype.copyExternalImageToTexture = function (
      this: GPUQueue,
      ...a: Parameters<typeof copy>
    ) {
      calls++;
      return copy.apply(this, a);
    };
    Object.defineProperty(GPUError.prototype, 'message', {
      configurable: true,
      get: () => {
        calls++;
        throw new Error('no');
      },
    });
    Object.defineProperty(GPUCompilationInfo.prototype, 'messages', {
      configurable: true,
      get: () => {
        calls++;
        return [];
      },
    });
    Object.defineProperty(GPUCompilationMessage.prototype, 'type', {
      configurable: true,
      get: () => {
        calls++;
        return 'info';
      },
    });
    Object.defineProperty(globalThis, 'GPUTextureUsage', {
      configurable: true,
      get: () => {
        calls++;
        return usage;
      },
    });
    try {
      const p = shader.load({ t: 'Ola' });
      await flush();
      await p;
      shader.set({ t: 'Ola' });
      env.fake.device.failNext('writeBuffer', fail('own message'));
      shader.set({ glow: 0.5 });
      await flush();
      expect(shader.failure?.message).toBe(
        'shader: GPU validation error: own message'
      );
    } finally {
      Reflect.apply = apply;
      Fake2d.prototype.drawImage = drawImage;
      GPUQueue.prototype.copyExternalImageToTexture = copy;
      Object.defineProperty(GPUError.prototype, 'message', message);
      Object.defineProperty(GPUCompilationInfo.prototype, 'messages', messages);
      Object.defineProperty(GPUCompilationMessage.prototype, 'type', type);
      Object.defineProperty(globalThis, 'GPUTextureUsage', {
        configurable: true,
        writable: true,
        value: usage,
      });
    }
    expect(calls).toBe(0);
    expect(env.fake.drawImages).toEqual(['Ola']);
  });
});

describe('WebIDL dictionaries (§5.11.3, A read is a call)', () => {
  test('every dictionary and sequence passed to WebGPU and to a canvas has no prototype, nested ones included, through a load() keeping an ImageData and a scratch canvas ahead, draws, a late failure and its clear, a restore and dispose()', async () => {
    const scratch = taggedCanvas('');
    const scratchTex = {
      rasterize(s: string) {
        (scratch as unknown as { source: string }).source = s;
        return scratch;
      },
    };
    KINDS_OF.set(scratchTex.rasterize, 'scratch');
    const m = make2({ a: gpuTexture({ image: true }), b: scratchTex as never });
    await ready(m.shader);
    m.shader.set({ glow: 0.5, a: 'C' });
    await flush();
    env.fake.device.failNext('submit', fail());
    m.shader.set({ glow: 0.25 });
    await flush();
    expect(m.errors).toHaveLength(1);
    env.fake.device.lose();
    await flush();
    expect(m.shader.stats.restored).toBe(1);
    m.shader.dispose();
    expect(env.fake.inherits).toEqual([]);
    expect(env.fake.copies.length).toBeGreaterThan(3);
  });

  test('an origin getter on Object.prototype that calls set() with source B while source A uploads: never called, and the canvas shows B; the same for every member the fake reads, through a load(), a draw and dispose()', async () => {
    const { shader, canvas } = make();
    await ready(shader);
    let calls = 0;
    Object.defineProperty(Object.prototype, 'origin', {
      configurable: true,
      get() {
        calls++;
        if (calls === 1) shader.set({ tex: 'B' });
        return undefined;
      },
    });
    try {
      shader.set({ tex: 'A2' });
      shader.set({ tex: 'B' });
    } finally {
      delete (Object.prototype as Record<string, unknown>).origin;
    }
    await flush();
    expect(calls).toBe(0);
    expect(shader.tex).toBe('B');
    expect(contextOf(env.fake, canvas).shown!.textures).toEqual(['B']);
    expect(await verdictOf(shader)).toBeUndefined();

    tearDown();
    env = setUp();
    // The test's texture reads its own options, given in full.
    const m = make({ tex: gpuTexture({ size: [4, 4], waiting: [] }) });
    const names = [...DICTIONARY_MEMBERS];
    let reads = 0;
    for (const n of names) {
      // A setter that defines the property, as an assignment would.
      Object.defineProperty(Object.prototype, n, {
        configurable: true,
        get() {
          reads++;
          return undefined;
        },
        set(this: object, v: unknown) {
          Object.defineProperty(this, n, {
            value: v,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        },
      });
    }
    try {
      const p = m.shader.load();
      await flush();
      await p;
      m.shader.set({ glow: 0.2, tex: 'B' });
      await flush();
      m.shader.dispose();
    } finally {
      for (const n of names)
        delete (Object.prototype as Record<string, unknown>)[n];
    }
    expect(reads).toBe(0);
    expect(names).toContain('origin');
  });

  test("the fake's WebIDL conversion reads what Chromium 158's does: every dictionary's members through its prototype, in Chromium's order, nested dictionaries converted (a depthStencil's depthCompare), and a union's Symbol.iterator read once", () => {
    const log: Record<string, string[]> = {};
    const stand = {};
    const S = shapes(tagger(log), {
      module: stand,
      bgl: stand,
      view: stand,
      buffer: stand,
      texture: stand,
      canvas: stand,
      device: stand,
      querySet: stand,
    });
    IDL.adapterOptions(S.adapterOptions);
    IDL.device(S.device);
    IDL.texture(S.texture);
    IDL.view(S.view);
    IDL.buffer(S.buffer);
    IDL.sampler(S.sampler);
    IDL.bindGroupLayout(S.bindGroupLayout);
    IDL.pipelineLayout(S.pipelineLayout);
    IDL.bindGroup(S.bindGroup);
    IDL.shaderModule(S.shaderModule);
    IDL.renderPipeline(S.renderPipeline);
    IDL.configuration(S.configuration);
    IDL.encoder(S.encoder);
    IDL.renderPass(S.renderPass);
    IDL.commandBuffer(S.commandBuffer);
    IDL.context2d(S.context2d);
    IDL.copySource(S.copySource);
    IDL.copyDest(S.copyDest);
    IDL.extent(S.copyExtent);
    IDL.imageData(S.imageData);
    expect(log).toEqual(CHROMIUM_READS);
  });

  test("a GPUExtent3D sequence's Symbol.iterator getter runs once, as in Chromium", () => {
    let gets = 0;
    const size = {
      get [Symbol.iterator]() {
        gets++;
        return function* () {
          yield 4;
          yield 2;
        };
      },
    };
    expect(IDL.extent(size)).toEqual([4, 2]);
    expect(gets).toBe(1);
  });

  test('a getter-only flipY on Object.prototype: the upload is made with no getter call, and the verdict is clean, as in Chromium', async () => {
    const { shader, canvas } = make();
    await ready(shader);
    let calls = 0;
    Object.defineProperty(Object.prototype, 'flipY', {
      configurable: true,
      get() {
        calls++;
        return true;
      },
    });
    let verdict;
    try {
      shader.set({ tex: 'B' });
      verdict = await verdictOf(shader);
    } finally {
      delete (Object.prototype as Record<string, unknown>).flipY;
    }
    expect(calls).toBe(0);
    expect(verdict).toBeUndefined();
    expect(contextOf(env.fake, canvas).shown!.textures).toEqual(['B']);
  });
});

describe('load(), stats and the canvas under author code (§5.11.3, Author code)', () => {
  test("a texture's load() that disposes the shader synchronously: on a ready shader, and on the first load() with a load() promise that never settles, the outer load() rejects with state; a second texture's load() is not called", async () => {
    let shader!: { dispose(): void };
    const calls: string[] = [];
    const disposing = {
      load(source: string) {
        calls.push(`a:${source}`);
        if (source === 'A') return Promise.resolve();
        shader.dispose();
        return new Promise<void>(() => {});
      },
      check() {},
      rasterize: () => taggedCanvas('a'),
    };
    const quiet = {
      load(source: string) {
        calls.push(`b:${source}`);
        return Promise.resolve();
      },
      check() {},
      rasterize: () => taggedCanvas('b'),
    };
    // On a ready shader.
    const m = make2({ a: disposing as never, b: quiet as never });
    shader = m.shader;
    await ready(m.shader);
    calls.length = 0;
    const e1 = await m.shader.load({ a: 'Z', b: 'B' }).catch((x: unknown) => x);
    expect((e1 as TempoError).code).toBe('state');
    expect(calls).toEqual(['a:Z']);
    // On the first load().
    calls.length = 0;
    const fresh = make2({
      a: disposing as never,
      b: quiet as never,
      sources: ['Z', 'B'],
    });
    shader = fresh.shader;
    let settled: unknown;
    fresh.shader.load().then(
      () => (settled = 'resolved'),
      (x: unknown) => (settled = x)
    );
    await flush();
    expect((settled as TempoError).code).toBe('state');
    expect(calls).toEqual(['a:Z']);
    // No attempt was started for it.
    expect(env.fake.adapterRequests).toBe(1);
  });

  test('Object.freeze(shader.stats) then set({}): no throw, the verdict settles, and stats is a fresh frozen copy each read, per-texture counts included; dispose() settles a pending verdict', async () => {
    const { shader } = make();
    await ready(shader);
    const before = shader.stats;
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.rasterized)).toBe(true);
    Object.freeze(shader.stats);
    expect(() => shader.set({})).not.toThrow();
    expect(await verdictOf(shader)).toBeUndefined();
    expect(shader.stats.draws).toBe(before.draws + 1);
    expect(shader.stats).not.toBe(shader.stats);
    expect(before.draws).toBe(1);
    shader.set({ tex: 'B' });
    await flush();
    expect(shader.stats.rasterized).toEqual({
      tex: before.rasterized.tex! + 1,
    });
    env.fake.hold = (pop) => pop.label === 'draw';
    shader.set({ glow: 0.1 });
    const v = verdictOf(shader);
    shader.dispose();
    expect((await v)?.code).toBe('state');
  });

  test("a canvas with a non-configurable drawVerdict, and one not extensible, are refused with build before a context is taken: getContext('2d') still gives one, and neither hook is installed", () => {
    for (const arrange of [
      (c: HTMLCanvasElement) =>
        Object.defineProperty(c, Symbol.for('tempo.drawVerdict'), {
          value: () => {},
        }),
      (c: HTMLCanvasElement) => Object.preventExtensions(c),
    ]) {
      const canvas = document.createElement('canvas');
      arrange(canvas);
      const e = thrown(() => make({ canvas })) as TempoError;
      expect(e).toBeInstanceOf(TempoError);
      expect(e.code).toBe('build');
      expect(e.message).toMatch(
        /cannot take the shader's drawFailure and drawVerdict/
      );
      expect(env.fake.contexts.has(canvas)).toBe(false);
      expect(Symbol.for('tempo.drawFailure') in canvas).toBe(false);
      expect(canvas.getContext('2d')).not.toBeNull();
    }
  });

  test("a waiting error whose message getter makes the canvas non-extensible (Sol), or gives it a non-configurable drawVerdict (Astra): the getter runs before the canvas's checks, so the factory refuses it with build before a context is taken", () => {
    for (const arrange of [
      (c: HTMLCanvasElement) => Object.preventExtensions(c),
      (c: HTMLCanvasElement) =>
        Object.defineProperty(c, Symbol.for('tempo.drawVerdict'), {
          value: () => {},
        }),
    ]) {
      const canvas = document.createElement('canvas');
      const tex = gpuTexture();
      let reads = 0;
      tex.check = () => {
        const err = new Error();
        Object.defineProperty(err, 'message', {
          get() {
            reads++;
            arrange(canvas);
            return 'not yet';
          },
        });
        throw err;
      };
      const e = thrown(() => make({ canvas, tex })) as TempoError;
      expect(reads).toBe(1);
      expect(e).toBeInstanceOf(TempoError);
      expect(e.code).toBe('build');
      expect(e.message).toMatch(
        /cannot take the shader's drawFailure and drawVerdict/
      );
      expect(env.fake.contexts.has(canvas)).toBe(false);
      expect(Symbol.for('tempo.drawFailure') in canvas).toBe(false);
      expect(canvas.width).toBe(300);
      expect(canvas.getContext('2d')).not.toBeNull();
    }
  });

  test("a getter on a pathTexture's size record that makes the canvas non-extensible, or gives it a non-configurable drawVerdict (Sol): read once with the texture's fields, before the canvas's checks, so the factory refuses the canvas with build before a context is taken; one giving no number is refused", () => {
    const sizeKey = (t: object) =>
      Object.getOwnPropertySymbols(t).find(
        (k) => k.description === 'tempo.shader.textureSize'
      )!;
    for (const arrange of [
      (c: HTMLCanvasElement) => Object.preventExtensions(c),
      (c: HTMLCanvasElement) =>
        Object.defineProperty(c, Symbol.for('tempo.drawVerdict'), {
          value: () => {},
        }),
    ]) {
      const canvas = document.createElement('canvas');
      const path = pathTexture({ width: 16, height: 8 });
      let reads = 0;
      Object.defineProperty(
        (path as unknown as Record<symbol, object>)[sizeKey(path)],
        'width',
        {
          get() {
            reads++;
            arrange(canvas);
            return 16;
          },
        }
      );
      const e = thrown(() =>
        createWgslShader({
          canvas,
          width: 64,
          height: 32,
          fragment: FRAGMENT,
          uniforms: { glow: 0.5, time: 0, tint: '#ffffff', k: 1 },
          textures: { tex: { texture: path, source: 'M0 0H4V4Z' } },
        })
      ) as TempoError;
      expect(reads).toBe(1);
      expect(e).toBeInstanceOf(TempoError);
      expect(e.code).toBe('build');
      expect(e.message).toMatch(
        /cannot take the shader's drawFailure and drawVerdict/
      );
      expect(env.fake.contexts.has(canvas)).toBe(false);
      expect(Object.hasOwn(canvas, Symbol.for('tempo.drawFailure'))).toBe(
        false
      );
      expect(canvas.width).toBe(300);
      expect(canvas.getContext('2d')).not.toBeNull();
    }
    const path = pathTexture({ width: 16, height: 8 });
    (path as unknown as Record<symbol, { height: unknown }>)[
      sizeKey(path)
    ]!.height = '8';
    const canvas = document.createElement('canvas');
    const e = thrown(() =>
      createWgslShader({
        canvas,
        width: 64,
        height: 32,
        fragment: FRAGMENT,
        uniforms: { glow: 0.5, time: 0, tint: '#ffffff', k: 1 },
        textures: { tex: { texture: path, source: '' } },
      })
    ) as TempoError;
    expect(e.code).toBe('build');
    expect(e.message).toBe('shader: texture tex: its size must be two numbers');
    expect(env.fake.contexts.has(canvas)).toBe(false);
  });

  test("a proxy in the canvas's prototype chain whose has trap installs a non-configurable drawFailure on the canvas and answers false (Sol): the factory runs no trap and owns the canvas; one whose trap ran before the factory is refused with build, before a context is taken; an inherited drawFailure alone is shadowed by the shader's own", async () => {
    const canvas = document.createElement('canvas');
    let traps = 0;
    const proto = Object.getPrototypeOf(canvas) as object;
    Object.setPrototypeOf(
      canvas,
      new Proxy(proto, {
        has(t, k) {
          if (typeof k === 'symbol' && k.description?.startsWith('tempo.'))
            traps++;
          if (k === Symbol.for('tempo.drawFailure')) {
            Object.defineProperty(canvas, k, { value: undefined });
            return false;
          }
          return Reflect.has(t, k);
        },
      })
    );
    // The installed key, as if a trap had run before the factory.
    const before = armed();
    const e0 = thrown(() => make({ canvas: before })) as TempoError;
    expect(e0.code).toBe('build');
    expect(e0.message).toMatch(/belongs to another shader/);
    expect(env.fake.contexts.has(before)).toBe(false);
    // No trap runs in the factory: the canvas is accepted and owned.
    const m = make({ canvas });
    expect(traps).toBe(0);
    expect(m.canvas).toBe(canvas);
    await ready(m.shader);
    expect(m.shader.failure).toBeUndefined();
    expect(await verdictOf(canvas)).toBeUndefined();
    // A drawFailure inherited from another canvas's hooks: shadowed.
    const other = document.createElement('canvas');
    Object.setPrototypeOf(other, canvas);
    const m2 = make({ canvas: other });
    expect(
      Object.getOwnPropertyDescriptor(other, Symbol.for('tempo.drawFailure'))
        ?.get
    ).toBeTypeOf('function');
    expect(m2.canvas).toBe(other);

    /** A canvas whose has trap has installed the key already. */
    function armed(): HTMLCanvasElement {
      const c = document.createElement('canvas');
      Object.setPrototypeOf(
        c,
        new Proxy(proto, {
          has(t, k) {
            if (k === Symbol.for('tempo.drawFailure')) {
              Object.defineProperty(c, k, { value: undefined });
              return false;
            }
            return Reflect.has(t, k);
          },
        })
      );
      void (Symbol.for('tempo.drawFailure') in c);
      return c;
    }
  });

  test("a customised built-in canvas whose width attribute callback runs inside the setter (as Chromium's does) finds both hooks on: its non-configurable drawVerdict and preventExtensions change nothing, and the factory gives a shader that owns the canvas", async () => {
    // happy-dom runs no attribute callback from the setter: the setter is
    // wrapped to run it, as Chromium's [CEReactions] setter does, and to
    // report its throw, not rethrow it.
    const d = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      'width'
    )!;
    const callbackErrors: unknown[] = [];
    Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
      ...d,
      set(this: HTMLCanvasElement, v: number) {
        d.set!.call(this, v);
        const cb = (this as { attributeChangedCallback?: () => void })
          .attributeChangedCallback;
        try {
          cb?.call(this);
        } catch (e) {
          callbackErrors.push(e);
        }
      },
    });
    const seen: boolean[] = [];
    let m: Made;
    try {
      const canvas = document.createElement('canvas');
      (
        canvas as unknown as { attributeChangedCallback: () => void }
      ).attributeChangedCallback = function (this: HTMLCanvasElement) {
        seen.push(
          Symbol.for('tempo.drawFailure') in this &&
            Object.hasOwn(this, Symbol.for('tempo.drawVerdict'))
        );
        Object.defineProperty(this, Symbol.for('tempo.drawVerdict'), {
          value: () => {},
        });
      };
      const other = document.createElement('canvas');
      (
        other as unknown as { attributeChangedCallback: () => void }
      ).attributeChangedCallback = function (this: HTMLCanvasElement) {
        Object.preventExtensions(this);
      };
      m = make({ canvas });
      const m2 = make({ canvas: other });
      expect(other.width).toBe(64);
      await ready(m2.shader);
      expect(m2.shader.failure).toBeUndefined();
    } finally {
      Object.defineProperty(HTMLCanvasElement.prototype, 'width', d);
    }
    expect(seen).toEqual([true]);
    expect(callbackErrors.length).toBe(1);
    expect(callbackErrors[0]).toBeInstanceOf(TypeError);
    const verdict = Symbol.for('tempo.drawVerdict');
    expect((m.canvas as unknown as Record<symbol, unknown>)[verdict]).toBe(
      (m.shader as unknown as Record<symbol, unknown>)[verdict]
    );
    expect(m.canvas.width).toBe(64);
    expect(m.canvas.height).toBe(32);
    await ready(m.shader);
    expect(m.shader.failure).toBeUndefined();
    expect(await verdictOf(m.canvas)).toBeUndefined();
  });

  test("a texture's creation check() that puts writable: false on Object.prototype: the factory installs both hooks; an options getter that replaces document.createElement: the default canvas is made with the creator taken when the factory ran", () => {
    const tex = gpuTexture();
    tex.check = () => {
      Object.defineProperty(Object.prototype, 'writable', {
        configurable: true,
        value: false,
      });
    };
    let m: Made | undefined;
    try {
      m = make({ tex });
    } finally {
      delete (Object.prototype as Record<string, unknown>).writable;
    }
    const hooks = [
      Symbol.for('tempo.drawFailure'),
      Symbol.for('tempo.drawVerdict'),
    ];
    for (const k of hooks) expect(k in m!.canvas).toBe(true);
    expect(m!.shader.failure?.code).toBe('draw');

    const orig = document.createElement;
    let replaced = 0;
    const options = {
      width: 4,
      fragment:
        '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
    } as Record<string, unknown>;
    Object.defineProperty(options, 'height', {
      enumerable: true,
      get() {
        document.createElement = function (this: Document, n: string) {
          replaced++;
          return orig.call(this, n);
        } as typeof orig;
        return 4;
      },
    });
    let shader;
    try {
      shader = createWgslShader(options as never);
    } finally {
      document.createElement = orig;
    }
    expect(replaced).toBe(0);
    expect(shader.canvas).toBeInstanceOf(HTMLCanvasElement);
  });

  test('a rasterise-only texture (no check(), no load()) whose source is replaced by an accessor: load() and the test of every source leave the shader waiting, the getter is never called, and nothing is drawn', async () => {
    const tex = { rasterize: () => taggedCanvas('x') };
    const { shader } = make({ tex: tex as never });
    const waiting = shader.failure;
    let reads = 0;
    Object.defineProperty(shader, 'tex', {
      get() {
        reads++;
        return 'A';
      },
      configurable: true,
    });
    await ready(shader);
    expect(reads).toBe(0);
    expect(shader.failure).toBe(waiting);
    expect(env.fake.frames).toHaveLength(0);
    expect(await verdictOf(shader)).toBe(waiting);
  });

  test("one late upload failure shared by two draws, after a third draw threw: onError gets the third draw's failure and the upload's once; both earlier verdicts are the upload's; the third's stays outstanding", async () => {
    const { shader, tex, errors } = make();
    await ready(shader);
    env.fake.hold = (pop) => pop.label === 'upload';
    shader.set({ tex: 'B' });
    const v1 = verdictOf(shader);
    shader.set({ glow: 0.3 });
    const v2 = verdictOf(shader);
    tex.hook = (s) => {
      if (s === 'C') throw new Error('C is bad');
    };
    shader.set({ tex: 'C' });
    const thrownC = shader.failure!;
    expect(errors).toEqual([thrownC]);
    env.fake.hold = () => false;
    for (const set of env.fake.pending('upload')) {
      set.resolve(new GPUValidationError('upload failed'));
    }
    await flush();
    const upload = await v1;
    expect(upload?.message).toBe('shader: GPU validation error: upload failed');
    expect(await v2).toBe(upload);
    expect(errors).toEqual([thrownC, upload]);
    expect(shader.failure).toBe(thrownC);
  });

  test("in the fake as in Chromium, a destroyed device's pops resolve with null after lost: a draw, then destroy(), gives the draw the loss's failure", async () => {
    const { shader } = make();
    await ready(shader);
    const order: string[] = [];
    const d = env.fake.device;
    void d.lost.then(() => order.push('lost'));
    shader.set({ glow: 0.2 });
    const v = verdictOf(shader);
    void d.pops.at(-1)!.promise.then(() => order.push('pop'));
    d.destroy();
    await flush();
    expect(order).toEqual(['lost', 'pop']);
    expect((await v)?.message).toBe('shader: the WebGPU device is lost');
  });

  test('a first load() whose sources have loaded but whose check() still throws: check() runs once when the device is ready, not again in the same turn', async () => {
    let checks = 0;
    const tex = {
      load: () => Promise.resolve(),
      check() {
        checks++;
        throw new Error('not here');
      },
      rasterize: () => taggedCanvas('x'),
    };
    const { shader } = make({ tex: tex as never });
    expect(checks).toBe(1);
    await ready(shader);
    expect(checks).toBe(2);
    expect(shader.failure?.message).toMatch(
      /is waiting for its source: not here/
    );
  });
});
