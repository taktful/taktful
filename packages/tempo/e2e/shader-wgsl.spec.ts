import { expect, test, type Page } from '@playwright/test';
import {
  CHROMIUM_READS,
  shapes,
  tagger,
} from '../test/support/webidl-reads.ts';

// §6.21, the WGSL backend in Chromium's headless shell, with WebGPU on
// SwiftShader (the `webgpu` project's flags). Pixels are read with
// toDataURL(), the one read §5.11.3 promises. With no adapter each test
// fails, unless TAKTFUL_WEBGPU_SKIP=1 skips it. A test that patches a
// WebGPU prototype does so before it makes the shader, which takes its
// platform functions then; one that replaces a function after the factory
// ran checks that the shader never calls it.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const FLAGS =
  '--enable-unsafe-webgpu --use-angle=swiftshader --use-webgpu-adapter=swiftshader --enable-features=Vulkan,VulkanFromANGLE --use-vulkan=swiftshader';

async function open(page: Page): Promise<void> {
  await page.goto('/shader-wgsl.html');
  await page.waitForFunction(() => (window as Any).ready === true);
  const adapter = await page.evaluate(async () => {
    const gpu = (navigator as Any).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  });
  if (!adapter) {
    test.skip(
      process.env.TAKTFUL_WEBGPU_SKIP === '1',
      'no WebGPU adapter; skipped as TAKTFUL_WEBGPU_SKIP=1 asks'
    );
    const version = page.context().browser()?.version();
    throw new Error(
      `no WebGPU adapter in Chromium ${version} (Playwright's headless shell) with the flags ${FLAGS}; set TAKTFUL_WEBGPU_SKIP=1 to skip the WGSL tests on a machine that cannot have WebGPU`
    );
  }
}

test('a fragment with a uniform struct of every taken type and a texture draws, read with toDataURL()', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const s = W.shader.createWgslShader({
      width: 4,
      height: 1,
      fragment: `struct Uniforms { glow: f32, tint: vec3f, k: i32, n: u32, off: vec2f, accent: vec4<f32> }
@fragment fn main(@location(0) uv: vec2f, @builtin(position) p: vec4f) -> @location(0) vec4f {
  let x = u32(p.x);
  if (x == 0u) { return vec4f(u.glow, u.tint.x, u.tint.y, 1.0); }
  if (x == 1u) { return vec4f(f32(u.k) / 255.0, f32(u.n) / 255.0, u.off.x, 1.0); }
  if (x == 2u) { return vec4f(u.accent.rgb, 1.0); }
  return textureSampleLevel(tex, smp, uv, 0.0);
}`,
      uniforms: {
        glow: 0.6,
        tint: '0.2 0.4 0.6',
        k: 51,
        n: 102,
        off: '0.8 0',
        accent: '#336699',
      },
      textures: {
        tex: {
          texture: { rasterize: () => W.image(1, 1, [0, 0, 255, 255]) },
          source: 'x',
        },
      },
    });
    W.stage.append(s.canvas);
    await s.load();
    const out = [];
    for (let i = 0; i < 4; i++) out.push(await W.pixel(s.canvas, i));
    s.dispose();
    return out;
  });
  expect(r).toEqual([
    '153,51,102,255',
    '51,102,204,255',
    '51,102,153,255',
    '0,0,255,255',
  ]);
});

test("the texels equal the GLSL backend's for the same canvas", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const px = [
      255, 0, 0, 128, 0, 0, 255, 255, 0, 128, 0, 64, 200, 100, 50, 204,
    ];
    const texture = { rasterize: () => W.image(2, 2, px) };
    const wgsl = W.shader.createWgslShader({
      width: 2,
      height: 2,
      fragment: `@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f { return textureSampleLevel(tex, smp, uv, 0.0); }`,
      textures: { tex: { texture, source: 'x' } },
    });
    await wgsl.load();
    const glsl = W.shader.createGlslShader({
      width: 2,
      height: 2,
      fragment:
        'uniform sampler2D tex; void main() { fragColor = texture(tex, uv); }',
      textures: { tex: { texture, source: 'x' } },
    });
    const a = await W.pixels(wgsl.canvas);
    const b = await W.pixels(glsl.canvas);
    wgsl.dispose();
    glsl.dispose();
    return { a, b };
  });
  expect(r.a).toEqual(r.b);
  expect(r.a.slice(4, 8)).toEqual([0, 0, 255, 255]);
});

test("a validation error forced inside a draw leaves failure undefined in that task, and the draw's verdict is the failure", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const proto = GPUQueue.prototype as Any;
    const orig = proto.writeBuffer;
    let past = false;
    proto.writeBuffer = function (b: unknown, off: number, ...rest: unknown[]) {
      return orig.call(this, b, past ? 1 << 20 : off, ...rest);
    };
    try {
      const s = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment:
          'struct Uniforms { glow: f32 }\n@fragment fn main() -> @location(0) vec4f { return vec4f(u.glow, 0.0, 0.0, 1.0); }',
        uniforms: { glow: 1 },
        onError: () => {},
      });
      await s.load();
      past = true;
      s.set({ glow: 0.5 });
      past = false;
      const inTask = s.failure === undefined;
      const v = W.verdict(s);
      await W.task();
      const afterTask = s.failure;
      const f = await v;
      const out = {
        inTask,
        message: f?.message,
        same: s.failure === f,
        afterTask: afterTask?.message,
      };
      s.dispose();
      return out;
    } finally {
      proto.writeBuffer = orig;
    }
  });
  expect(r.inTask).toBe(true);
  expect(r.message).toMatch(/^shader: GPU validation error: /);
  expect(r.same).toBe(true);
});

test('a rasteriser that returns an ImageData with an own width getter that calls set() once: the getter is never called, and toDataURL() shows the returned pixels at their real size', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    let called = false;
    let s: Any;
    const texture = {
      rasterize(src: string) {
        const img = W.image(
          3,
          1,
          [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]
        );
        if (src === 'own') {
          Object.defineProperty(img, 'width', {
            get() {
              called = true;
              s.set({ tex: 'plain' });
              return 1;
            },
          });
        }
        return img;
      },
    };
    s = W.shader.createWgslShader({
      width: 3,
      height: 1,
      fragment: W.SHOW,
      textures: { tex: { texture, source: 'plain' } },
    });
    await s.load();
    s.set({ tex: 'own' });
    await W.verdict(s);
    const px = [
      await W.pixel(s.canvas, 0),
      await W.pixel(s.canvas, 1),
      await W.pixel(s.canvas, 2),
    ];
    s.dispose();
    return { called, px };
  });
  expect(r.called).toBe(false);
  expect(r.px).toEqual(['255,0,0,255', '0,255,0,255', '0,0,255,255']);
});

test.describe('canvas sources (§5.11.3, Only a 2D canvas)', () => {
  test('a 2×1 bitmaprenderer canvas showing a 4×1 bitmap, as an HTMLCanvasElement and as an OffscreenCanvas, fails its draw with the not-2D message, and its verdict fails; the same for a webgl2 and a webgpu canvas drawn in one task and returned in a later one', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const bitmap = () =>
        createImageBitmap(
          W.image(
            4,
            1,
            [0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255]
          )
        );
      const sources: Record<string, Any> = {};
      const el = document.createElement('canvas');
      el.width = 2;
      el.height = 1;
      el.getContext('bitmaprenderer')!.transferFromImageBitmap(await bitmap());
      sources.element = el;
      const off = new OffscreenCanvas(2, 1);
      off.getContext('bitmaprenderer')!.transferFromImageBitmap(await bitmap());
      sources.offscreen = off;
      const gl = document.createElement('canvas');
      gl.width = 2;
      gl.height = 1;
      const g = gl.getContext('webgl2')!;
      g.clearColor(1, 0, 0, 1);
      g.clear(g.COLOR_BUFFER_BIT);
      document.body.append(gl);
      sources.webgl2 = gl;
      const gpuCanvas = document.createElement('canvas');
      gpuCanvas.width = 2;
      gpuCanvas.height = 1;
      document.body.append(gpuCanvas);
      const adapter = await (navigator as Any).gpu.requestAdapter();
      const device = await adapter.requestDevice();
      const ctx = gpuCanvas.getContext('webgpu') as Any;
      ctx.configure({
        device,
        format: (navigator as Any).gpu.getPreferredCanvasFormat(),
        alphaMode: 'premultiplied',
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: { r: 1, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.end();
      device.queue.submit([enc.finish()]);
      sources.webgpu = gpuCanvas;
      await W.task();
      const out: Record<string, string | undefined> = {};
      for (const [name, canvas] of Object.entries(sources)) {
        const errors: string[] = [];
        const s = W.shader.createWgslShader({
          width: 2,
          height: 1,
          fragment: W.SHOW,
          textures: {
            tex: {
              texture: {
                rasterize: (src: string) =>
                  src === 'odd' ? canvas : W.solid(2, 1, '#00ff00'),
              },
              source: '',
            },
          },
          onError: (e: Any) => errors.push(e.message),
        });
        await s.load();
        s.set({ tex: 'odd' });
        const f = await W.verdict(s);
        out[name] =
          f?.message === errors[0]
            ? f?.message
            : `differs: ${f?.message} / ${errors[0]}`;
        s.dispose();
      }
      device.destroy();
      return out;
    });
    for (const name of ['element', 'offscreen', 'webgl2', 'webgpu']) {
      expect(r[name], name).toBe(
        'shader: texture tex: rasterize() returned a canvas whose context is not 2D; draw it into a 2D canvas inside rasterize(), right after rendering it (a WebGL canvas made with preserveDrawingBuffer false is blank in a later task)'
      );
    }
  });

  test("a canvas with no context fails with the copy's OperationError, with Chromium's console warning, and getContext('webgl2') on it still gives a context after", async ({
    page,
  }) => {
    await open(page);
    const warnings: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'warning' || m.type() === 'error')
        warnings.push(m.text());
    });
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const bare = document.createElement('canvas');
      bare.width = 2;
      bare.height = 1;
      const s = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment: W.SHOW,
        textures: {
          tex: {
            texture: {
              rasterize: (src: string) =>
                src === 'bare' ? bare : W.solid(2, 1, 'red'),
            },
            source: '',
          },
        },
        onError: () => {},
      });
      await s.load();
      s.set({ tex: 'bare' });
      const f = await W.verdict(s);
      s.dispose();
      return {
        message: f?.message,
        cause: f?.cause?.name,
        webgl2: !!bare.getContext('webgl2'),
      };
    });
    expect(r.cause).toBe('OperationError');
    expect(r.message).toMatch(/^shader: /);
    expect(r.webgl2).toBe(true);
    expect(
      warnings.some((w) => /fails extracting valid resource/.test(w))
    ).toBe(true);
  });

  test('a 2D HTMLCanvasElement, an OffscreenCanvas and a transferred OffscreenCanvas, each returned in a later task, are drawn, and toDataURL() shows them', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const el = W.solid(2, 1, '#ff0000');
      const off = new OffscreenCanvas(2, 1);
      const ox = off.getContext('2d')!;
      ox.fillStyle = '#00ff00';
      ox.fillRect(0, 0, 2, 1);
      const host = document.createElement('canvas');
      host.width = 2;
      host.height = 1;
      document.body.append(host);
      const moved = host.transferControlToOffscreen();
      const mx = moved.getContext('2d')!;
      mx.fillStyle = '#0000ff';
      mx.fillRect(0, 0, 2, 1);
      await W.task();
      const out: string[] = [];
      for (const canvas of [el, off, moved]) {
        const s = W.shader.createWgslShader({
          width: 2,
          height: 1,
          fragment: W.SHOW,
          textures: {
            tex: { texture: { rasterize: () => canvas }, source: 'x' },
          },
        });
        await s.load();
        out.push(
          `${await W.pixel(s.canvas, 0)} ${(await W.verdict(s))?.message ?? 'clean'}`
        );
        s.dispose();
      }
      return out;
    });
    expect(r).toEqual([
      '255,0,0,255 clean',
      '0,255,0,255 clean',
      '0,0,255,255 clean',
    ]);
  });

  test('an own call getter put on HTMLCanvasElement.prototype.getContext that returns a function giving a context is never run, and a bitmaprenderer canvas is still refused', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const getContext = HTMLCanvasElement.prototype.getContext as Any;
      let runs = 0;
      Object.defineProperty(getContext, 'call', {
        configurable: true,
        get() {
          runs++;
          return () => ({});
        },
      });
      try {
        const el = document.createElement('canvas');
        el.width = 2;
        el.height = 1;
        el.getContext('bitmaprenderer')!.transferFromImageBitmap(
          await createImageBitmap(
            W.image(2, 1, [255, 0, 0, 255, 255, 0, 0, 255])
          )
        );
        const s = W.shader.createWgslShader({
          width: 2,
          height: 1,
          fragment: W.SHOW,
          textures: {
            tex: {
              texture: {
                rasterize: (src: string) =>
                  src === 'odd' ? el : W.solid(2, 1, 'red'),
              },
              source: '',
            },
          },
          onError: () => {},
        });
        await s.load();
        s.set({ tex: 'odd' });
        const f = await W.verdict(s);
        s.dispose();
        return { runs, message: f?.message };
      } finally {
        delete getContext.call;
      }
    });
    expect(r.runs).toBe(0);
    expect(r.message).toMatch(/whose context is not 2D/);
  });

  test('drawImage, Reflect.apply and copyExternalImageToTexture replaced after the factory ran, then a load() and a draw of a textTexture source and of a custom canvas: none is called, and toDataURL() shows both', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      await W.loadFont();
      const text = W.shader.textTexture({
        family: W.FAMILY,
        size: 20,
        width: 64,
        height: 24,
        x: 2,
      });
      const s = W.shader.createWgslShader({
        width: 128,
        height: 24,
        fragment: W.SHOW2,
        textures: {
          a: { texture: text, source: '' },
          b: {
            texture: { rasterize: () => W.solid(64, 24, '#00ff00') },
            source: 'x',
          },
        },
      });
      await s.load();
      const empty = await W.hash(s.canvas);
      let calls = 0;
      const drawImage = CanvasRenderingContext2D.prototype.drawImage;
      const apply = Reflect.apply;
      const copy = (GPUQueue.prototype as Any).copyExternalImageToTexture;
      CanvasRenderingContext2D.prototype.drawImage = function (
        this: Any,
        ...a: Any[]
      ) {
        calls++;
        return (drawImage as Any).apply(this, a);
      };
      Reflect.apply = ((...a: Parameters<typeof apply>) => {
        calls++;
        return apply(...a);
      }) as typeof apply;
      (GPUQueue.prototype as Any).copyExternalImageToTexture = function (
        this: Any,
        ...a: Any[]
      ) {
        calls++;
        return copy.apply(this, a);
      };
      let after: string;
      let green = '';
      try {
        await s.load({ a: 'Ola' });
        s.set({ a: 'Ola', b: 'y' });
        await W.verdict(s);
        after = await W.hash(s.canvas);
      } finally {
        CanvasRenderingContext2D.prototype.drawImage = drawImage;
        Reflect.apply = apply;
        (GPUQueue.prototype as Any).copyExternalImageToTexture = copy;
      }
      // Read once the originals are back: the reader draws images itself.
      green = await W.pixel(s.canvas, 127);
      s.dispose();
      return { calls, changed: after !== empty, green };
    });
    expect(r.calls).toBe(0);
    expect(r.changed).toBe(true);
    expect(r.green).toBe('0,255,0,255');
  });

  test("GPUError's message, GPUCompilationInfo's messages, GPUCompilationMessage's type and window.GPUTextureUsage replaced after the factory ran: an unresolved name rejects load() with the compiler's own line:column; a forced validation error gives a settled verdict with its own message; none of the four runs", async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const proto = GPUQueue.prototype as Any;
      const orig = proto.writeBuffer;
      let past = false;
      proto.writeBuffer = function (
        b: unknown,
        off: number,
        ...rest: unknown[]
      ) {
        return orig.call(this, b, past ? 1 << 20 : off, ...rest);
      };
      const bad = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment:
          '@fragment fn main() -> @location(0) vec4f {\n  return vec4f(nope);\n}',
      });
      const good = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment:
          'struct Uniforms { glow: f32 }\n@fragment fn main() -> @location(0) vec4f { return vec4f(u.glow); }',
        uniforms: { glow: 1 },
        onError: () => {},
      });
      let runs = 0;
      const saved = [
        [GPUError.prototype, 'message'],
        [GPUCompilationInfo.prototype, 'messages'],
        [GPUCompilationMessage.prototype, 'type'],
      ].map(
        ([o, k]) =>
          [
            o,
            k,
            Object.getOwnPropertyDescriptor(o as object, k as string),
          ] as const
      );
      const usage = (window as Any).GPUTextureUsage;
      Object.defineProperty(GPUError.prototype, 'message', {
        configurable: true,
        get() {
          runs++;
          throw new Error('no');
        },
      });
      Object.defineProperty(GPUCompilationInfo.prototype, 'messages', {
        configurable: true,
        get() {
          runs++;
          return [];
        },
      });
      Object.defineProperty(GPUCompilationMessage.prototype, 'type', {
        configurable: true,
        get() {
          runs++;
          return 'info';
        },
      });
      Object.defineProperty(window, 'GPUTextureUsage', {
        configurable: true,
        get() {
          runs++;
          return usage;
        },
      });
      try {
        const loadError = await bad.load().then(
          () => undefined,
          (e: Any) => ({ code: e.code, message: e.message })
        );
        await good.load();
        past = true;
        good.set({ glow: 0.5 });
        past = false;
        const f = await W.verdict(good);
        return { runs, loadError, verdict: f?.message };
      } finally {
        proto.writeBuffer = orig;
        for (const [o, k, d] of saved) {
          Object.defineProperty(o as object, k as string, d!);
        }
        Object.defineProperty(window, 'GPUTextureUsage', {
          configurable: true,
          writable: true,
          value: usage,
        });
        bad.dispose();
        good.dispose();
      }
    });
    expect(r.runs).toBe(0);
    expect(r.loadError?.code).toBe('build');
    expect(r.loadError?.message).toMatch(/\n2:16 .*nope/);
    expect(r.verdict).toMatch(/^shader: GPU validation error: ./);
    expect(r.verdict).not.toMatch(/cannot be read/);
  });
});

test.describe('rasterising ahead (§5.11.3)', () => {
  test('a custom 2D canvas is not kept: the rasteriser is called again by the draw, which shows it; a float16 ImageData is kept, the rasteriser called once, and the draw shows its pixels', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      let canvasCalls = 0;
      const a = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment: W.SHOW,
        textures: {
          tex: {
            texture: {
              rasterize: (s: string) => (
                canvasCalls++,
                W.solid(2, 1, s === 'red' ? '#ff0000' : '#000000')
              ),
            },
            source: '',
          },
        },
      });
      await a.load();
      canvasCalls = 0;
      await a.load({ tex: 'red' });
      a.set({ tex: 'red' });
      await W.verdict(a);
      const canvasPixel = await W.pixel(a.canvas, 0);
      a.dispose();
      let imageCalls = 0;
      const half = new (globalThis as Any).Float16Array([
        0, 0, 1, 1, 0, 0, 1, 1,
      ]);
      const b = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment: W.SHOW,
        textures: {
          tex: {
            texture: {
              rasterize: (s: string) => (
                imageCalls++,
                s
                  ? new ImageData(half, 2, 1, {
                      pixelFormat: 'rgba-float16',
                    } as Any)
                  : W.image(2, 1, [0, 0, 0, 0, 0, 0, 0, 0])
              ),
            },
            source: '',
          },
        },
      });
      await b.load();
      imageCalls = 0;
      await b.load({ tex: 'blue' });
      b.set({ tex: 'blue' });
      await W.verdict(b);
      const imagePixel = await W.pixel(b.canvas, 0);
      b.dispose();
      return { canvasCalls, canvasPixel, imageCalls, imagePixel };
    });
    expect(r.canvasCalls).toBe(2);
    expect(r.canvasPixel).toBe('255,0,0,255');
    expect(r.imageCalls).toBe(1);
    expect(r.imagePixel).toBe('0,0,255,255');
  });

  test("one textTexture and one pathTexture, each in two slots, loaded ahead with two sources: toDataURL() shows each slot's own source, with the texels a direct upload of that source gives", async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      await W.loadFont();
      const make = (texture: Any) =>
        W.shader.createWgslShader({
          width: 128,
          height: 32,
          fragment: W.SHOW2,
          textures: { a: { texture, source: '' }, b: { texture, source: '' } },
        });
      const out: Record<string, boolean> = {};
      for (const [name, texture, pair] of [
        [
          'text',
          W.shader.textTexture({
            family: W.FAMILY,
            size: 20,
            width: 64,
            height: 32,
            x: 2,
          }),
          ['Ola', 'Kari'],
        ],
        [
          'path',
          W.shader.pathTexture({ width: 64, height: 32 }),
          ['M4 4 H60 V28 H4 Z', ''],
        ],
      ] as const) {
        const ahead = make(texture);
        await ahead.load();
        await ahead.load({ a: pair[0], b: pair[1] });
        ahead.set({ a: pair[0], b: pair[1] });
        await W.verdict(ahead);
        const direct = make(texture);
        await direct.load();
        direct.set({ a: pair[0], b: pair[1] });
        await W.verdict(direct);
        const swapped = make(texture);
        await swapped.load();
        swapped.set({ a: pair[1], b: pair[0] });
        await W.verdict(swapped);
        out[`${name} equal`] =
          (await W.hash(ahead.canvas)) === (await W.hash(direct.canvas));
        out[`${name} own`] =
          (await W.hash(ahead.canvas)) !== (await W.hash(swapped.canvas));
        for (const s of [ahead, direct, swapped]) s.dispose();
      }
      return out;
    });
    expect(r).toEqual({
      'text equal': true,
      'text own': true,
      'path equal': true,
      'path own': true,
    });
  });
});

test("a kept-by-reference built-in in two slots: one svgTexture, and one imageTexture on the fixture's red.svg (blue) and a data: URL, each with two sources: each slot shows its own source, before and after a set() that swaps them", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const svg = (fill: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="${fill}"/></svg>`;
    const out: Record<string, unknown> = {};
    for (const [name, texture, pair] of [
      [
        'svg',
        W.shader.svgTexture({ width: 2, height: 2 }),
        [svg('#ff0000'), svg('#0000ff')],
      ],
      [
        'image',
        W.shader.imageTexture({ width: 2, height: 2 }),
        [
          `data:image/svg+xml,${encodeURIComponent(svg('#ff0000'))}`,
          '/red.svg',
        ],
      ],
    ] as const) {
      const s = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment: W.SHOW2,
        textures: {
          a: { texture, source: pair[0] },
          b: { texture, source: pair[1] },
        },
      });
      await s.load();
      out[`${name} first`] = [
        (await W.verdict(s))?.message ?? 'clean',
        await W.pixel(s.canvas, 0),
        await W.pixel(s.canvas, 1),
      ];
      s.set({ a: pair[1], b: pair[0] });
      out[`${name} swapped`] = [
        (await W.verdict(s))?.message ?? 'clean',
        await W.pixel(s.canvas, 0),
        await W.pixel(s.canvas, 1),
      ];
      s.dispose();
    }
    return out;
  });
  const first = ['clean', '255,0,0,255', '0,0,255,255'];
  const swapped = ['clean', '0,0,255,255', '255,0,0,255'];
  expect(r).toEqual({
    'svg first': first,
    'svg swapped': swapped,
    'image first': first,
    'image swapped': swapped,
  });
});

test.describe('uploads and allocations (§5.11.3, Uploads)', () => {
  test("a texture's upload forced to fail (a copy origin past the texture's edge) and a second draw made before it settles that reuses it: the second draw's verdict is the failure", async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const proto = GPUQueue.prototype as Any;
      const orig = proto.copyExternalImageToTexture;
      let past = false;
      proto.copyExternalImageToTexture = function (
        src: Any,
        dst: Any,
        size: Any
      ) {
        return orig.call(
          this,
          src,
          past ? { ...dst, origin: { x: 5000, y: 0 } } : dst,
          size
        );
      };
      try {
        const s = W.shader.createWgslShader({
          width: 2,
          height: 1,
          fragment:
            'struct Uniforms { glow: f32 }\n@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f { return textureSampleLevel(tex, smp, uv, 0.0) * u.glow; }',
          uniforms: { glow: 1 },
          textures: {
            tex: {
              texture: {
                rasterize: (c: string) => W.solid(2, 1, c || 'black'),
              },
              source: '',
            },
          },
          onError: () => {},
        });
        await s.load();
        past = true;
        s.set({ tex: 'red' });
        past = false;
        const first = W.verdict(s);
        s.set({ glow: 0.5 });
        const second = await W.verdict(s);
        const out = {
          first: (await first)?.message,
          second: second?.message,
          same: (await first) === second,
        };
        s.dispose();
        return out;
      } finally {
        proto.copyExternalImageToTexture = orig;
      }
    });
    expect(r.first).toMatch(/^shader: GPU validation error: /);
    expect(r.same).toBe(true);
  });

  test('an origin getter on Object.prototype that calls set() with blue source B while red source A uploads: the getter is never called, both draws settle clean, and toDataURL() shows blue', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const s = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment:
          '@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f { return textureSampleLevel(tex, smp, uv, 0.0); }',
        textures: {
          tex: {
            texture: { rasterize: (c: string) => W.solid(2, 1, c) },
            source: 'green',
          },
        },
      });
      await s.load();
      let calls = 0;
      Object.defineProperty(Object.prototype, 'origin', {
        configurable: true,
        get() {
          calls++;
          if (calls === 1) s.set({ tex: 'blue' });
          return undefined;
        },
      });
      let first: Promise<unknown>;
      try {
        s.set({ tex: 'red' });
        first = W.verdict(s);
        s.set({ tex: 'blue' });
      } finally {
        delete (Object.prototype as Any).origin;
      }
      const verdicts = [await first, await W.verdict(s)];
      const out = {
        calls,
        tex: s.tex,
        verdicts: verdicts.map((v: Any) => v?.message),
        pixel: await W.pixel(s.canvas),
      };
      s.dispose();
      return out;
    });
    expect(r).toEqual({
      calls: 0,
      tex: 'blue',
      verdicts: [undefined, undefined],
      pixel: '0,0,255,255',
    });
  });

  test('a red source A at 2×2, then a tainted canvas B at 4×2, whose copy throws SecurityError, then A: the last frame reads red', async ({
    page,
    baseURL,
  }) => {
    await open(page);
    const r = await page.evaluate(async (base) => {
      const W = (window as Any).W;
      const port = new URL(base!).port;
      let tainted: HTMLCanvasElement | undefined;
      for (const host of ['127.0.0.1', '[::1]']) {
        try {
          const img = new Image();
          img.src = `http://${host}:${port}/red.svg`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = 4;
          c.height = 2;
          c.getContext('2d')!.drawImage(img, 0, 0);
          tainted = c;
          break;
        } catch {
          // the other loopback address
        }
      }
      if (!tainted) return { skipped: true };
      const s = W.shader.createWgslShader({
        width: 2,
        height: 2,
        fragment: W.SHOW,
        textures: {
          tex: {
            texture: {
              rasterize: (src: string) =>
                src === 'B' ? tainted : W.solid(2, 2, '#ff0000'),
            },
            source: 'A',
          },
        },
        onError: () => {},
      });
      await s.load();
      s.set({ tex: 'B' });
      const b = (await W.verdict(s))?.cause?.name;
      s.set({ tex: 'A' });
      const a = await W.verdict(s);
      const px = await W.pixel(s.canvas, 0);
      s.dispose();
      return { b, a: a?.message ?? 'clean', px };
    }, baseURL);
    expect(
      r.skipped,
      'a second loopback origin for the tainted image'
    ).toBeUndefined();
    expect(r.b).toBe('SecurityError');
    expect(r.a).toBe('clean');
    expect(r.px).toBe('255,0,0,255');
  });

  test("the counterpart of the tainted canvas: the same image from the second loopback origin, loaded with crossOrigin 'anonymous' (the dev server allows it), uploads, and the frame reads its blue", async ({
    page,
    baseURL,
  }) => {
    await open(page);
    const r = await page.evaluate(async (base) => {
      const W = (window as Any).W;
      const port = new URL(base!).port;
      let clean: HTMLCanvasElement | undefined;
      for (const host of ['127.0.0.1', '[::1]']) {
        try {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.src = `http://${host}:${port}/red.svg`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = 4;
          c.height = 2;
          c.getContext('2d')!.drawImage(img, 0, 0);
          c.getContext('2d')!.getImageData(0, 0, 1, 1); // throws if tainted
          clean = c;
          break;
        } catch {
          // the other loopback address
        }
      }
      if (!clean) return { skipped: true };
      const s = W.shader.createWgslShader({
        width: 2,
        height: 2,
        fragment: W.SHOW,
        textures: {
          tex: {
            texture: {
              rasterize: (src: string) =>
                src === 'B' ? clean : W.solid(2, 2, '#ff0000'),
            },
            source: 'A',
          },
        },
      });
      await s.load();
      s.set({ tex: 'B' });
      const b = await W.verdict(s);
      const px = await W.pixel(s.canvas, 0);
      s.dispose();
      return { b: b?.message ?? 'clean', px };
    }, baseURL);
    expect(
      r.skipped,
      'a second loopback origin that allows an anonymous CORS load'
    ).toBeUndefined();
    expect(r).toEqual({ b: 'clean', px: '0,0,255,255' });
  });

  test('a texture whose allocation is forced to fail (createTexture() given usage 0 once), then a draw of the same source at the same size, succeeds and shows it; with a second draw made before the first settles, uploading another source of that size, both fail, and the next draw at that size succeeds', async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const proto = GPUDevice.prototype as Any;
      const orig = proto.createTexture;
      let zero = false;
      proto.createTexture = function (desc: Any) {
        const d = zero ? { ...desc, usage: 0 } : desc;
        zero = false;
        return orig.call(this, d);
      };
      try {
        const colours: Record<string, string> = {
          red: '#ff0000',
          green: '#00ff00',
          blue: '#0000ff',
        };
        const s = W.shader.createWgslShader({
          width: 4,
          height: 2,
          fragment: W.SHOW,
          textures: {
            tex: {
              texture: {
                rasterize: (c: string) =>
                  W.solid(c === '' ? 2 : 4, 2, colours[c] ?? 'black'),
              },
              source: '',
            },
          },
          onError: () => {},
        });
        await s.load();
        zero = true;
        s.set({ tex: 'red' });
        const failed = (await W.verdict(s))?.message;
        s.set({ tex: 'red' });
        const then = (await W.verdict(s))?.message ?? 'clean';
        const px = await W.pixel(s.canvas, 0);
        // Again, at a new size, with a second draw before the first settles.
        s.set({ tex: '' });
        await W.verdict(s);
        zero = true;
        s.set({ tex: 'green' });
        const v1 = W.verdict(s);
        s.set({ tex: 'blue' });
        const v2 = W.verdict(s);
        const both = [(await v1)?.message, (await v2)?.message];
        s.set({ tex: 'blue' });
        const next = (await W.verdict(s))?.message ?? 'clean';
        const px2 = await W.pixel(s.canvas, 0);
        s.dispose();
        return { failed, then, px, both, next, px2 };
      } finally {
        proto.createTexture = orig;
      }
    });
    expect(r.failed).toMatch(/^shader: GPU validation error: /);
    expect(r.then).toBe('clean');
    expect(r.px).toBe('255,0,0,255');
    expect(r.both[0]).toMatch(/^shader: GPU validation error: /);
    expect(r.both[1]).toBe(r.both[0]);
    expect(r.next).toBe('clean');
    expect(r.px2).toBe('0,0,255,255');
  });
});

test("a module with an unresolved name: load() rejects with the author's line:column, and no uncapturederror event comes; a source with two @fragment functions is refused by load()", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    W.keepDevices();
    const events: string[] = [];
    const s = W.shader.createWgslShader({
      width: 2,
      height: 1,
      fragment:
        'struct Uniforms { glow: f32 }\n@fragment fn main() -> @location(0) vec4f {\n  return vec4f(nope);\n}',
      uniforms: { glow: 0 },
    });
    const e = await s.load().then(
      () => undefined,
      (x: Any) => ({ code: x.code, message: x.message })
    );
    for (const d of W.devices)
      d.addEventListener('uncapturederror', (ev: Any) =>
        events.push(ev.error.message)
      );
    await W.task();
    const two = W.shader.createWgslShader({
      width: 2,
      height: 1,
      fragment:
        '@fragment fn a() -> @location(0) vec4f { return vec4f(1.0); }\n@fragment fn b() -> @location(0) vec4f { return vec4f(0.0); }',
    });
    const e2 = await two.load().then(
      () => undefined,
      (x: Any) => ({ code: x.code, message: x.message })
    );
    return { e, events, e2 };
  });
  expect(r.e?.code).toBe('build');
  expect(r.e?.message).toMatch(/\n3:16 .*nope/);
  expect(r.events).toEqual([]);
  expect(r.e2?.code).toBe('build');
});

test("a waiting error's message getter that makes the canvas non-extensible (Sol), or gives it a non-configurable drawVerdict (Astra): build, before the context is taken, and getContext('2d') gives one; a customised built-in canvas whose width attributeChangedCallback installs a drawVerdict runs it inside the setter, after the hooks: the shader owns the canvas and draws", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const VERDICT = Symbol.for('tempo.drawVerdict');
    const FAILURE = Symbol.for('tempo.drawFailure');
    const fragment =
      '@fragment fn main() -> @location(0) vec4f { return textureSampleLevel(tex, smp, vec2f(0.5), 0.0); }';
    const refusals = [];
    for (const arrange of [
      (c: HTMLCanvasElement) => Object.preventExtensions(c),
      (c: HTMLCanvasElement) =>
        Object.defineProperty(c, VERDICT, { value: () => {} }),
    ]) {
      const canvas = document.createElement('canvas');
      let reads = 0;
      const texture = {
        check() {
          const e = new Error();
          Object.defineProperty(e, 'message', {
            get() {
              reads++;
              arrange(canvas);
              return 'not yet';
            },
          });
          throw e;
        },
        rasterize: () => document.createElement('canvas'),
      };
      let error: Any;
      try {
        W.shader.createWgslShader({
          canvas,
          width: 2,
          height: 1,
          fragment,
          textures: { tex: { texture, source: 'a' } },
        });
      } catch (e) {
        error = e;
      }
      refusals.push({
        reads,
        code: error?.code,
        message: error?.message,
        width: canvas.width,
        hook: FAILURE in canvas,
        twoD: !!canvas.getContext('2d'),
      });
    }

    const errors: string[] = [];
    const seen: boolean[] = [];
    class Claiming extends HTMLCanvasElement {
      static observedAttributes = ['width'];
      attributeChangedCallback() {
        seen.push(FAILURE in this && Object.hasOwn(this, VERDICT));
        try {
          Object.defineProperty(this, VERDICT, { value: () => {} });
        } catch (e) {
          errors.push((e as Error).constructor.name);
        }
      }
    }
    customElements.define('claiming-canvas', Claiming, { extends: 'canvas' });
    const canvas = document.createElement('canvas', { is: 'claiming-canvas' });
    const red = document.createElement('canvas');
    red.width = red.height = 1;
    const g = red.getContext('2d')!;
    g.fillStyle = '#f00';
    g.fillRect(0, 0, 1, 1);
    const s = W.shader.createWgslShader({
      canvas,
      width: 2,
      height: 1,
      fragment,
      textures: { tex: { texture: { rasterize: () => red }, source: 'a' } },
    });
    await s.load();
    const verdict = await (canvas as Any)[VERDICT]();
    const px = await W.pixels(canvas);
    const owned = (canvas as Any)[VERDICT] === (s as Any)[VERDICT];
    s.dispose();
    return { refusals, seen, errors, verdict, owned, width: canvas.width, px };
  });
  for (const x of r.refusals) {
    expect(x).toEqual({
      reads: 1,
      code: 'build',
      message: expect.stringMatching(
        /cannot take the shader's drawFailure and drawVerdict/
      ),
      width: 300,
      hook: false,
      twoD: true,
    });
  }
  expect(r.seen).toEqual([true]);
  expect(r.errors).toEqual(['TypeError']);
  expect(r.owned).toBe(true);
  expect(r.verdict).toBeUndefined();
  expect(r.width).toBe(2);
  expect(r.px.slice(0, 4)).toEqual([255, 0, 0, 255]);
});

test("WebIDL's reads of each dictionary the backend could pass, through a logging prototype, are the table the fake is held to (test/support/webidl-reads.ts)", async ({
  page,
}) => {
  await open(page);
  const log = await page.evaluate(
    async ([shapesSource, taggerSource]) => {
      const shapes = new Function(`return ${shapesSource}`)();
      const tagger = new Function(`return ${taggerSource}`)();
      const log: Record<string, string[]> = {};
      const gpu = (navigator as Any).gpu;
      const adapter0 = await gpu.requestAdapter();
      const device0 = await adapter0.requestDevice();
      const code =
        '@vertex fn v() -> @builtin(position) vec4f { return vec4f(0.0); } @fragment fn f() -> @location(0) vec4f { return vec4f(1.0); }';
      const texture = device0.createTexture({
        size: [1, 1],
        format: 'rgba8unorm',
        usage: 4 | 2 | 16,
      });
      const view = texture.createView();
      const buffer = device0.createBuffer({ size: 16, usage: 64 });
      const bgl = device0.createBindGroupLayout({
        entries: [{ binding: 0, visibility: 2, buffer: {} }],
      });
      const module = device0.createShaderModule({ code });
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const querySet = device0.createQuerySet({ type: 'occlusion', count: 2 });
      const S = shapes(tagger(log), {
        module,
        bgl,
        view,
        buffer,
        texture,
        canvas,
        device: device0,
        querySet,
      });
      const quiet = (f: () => unknown) => {
        try {
          f();
        } catch {
          // a refusal after the conversion: the reads are what is kept
        }
      };
      device0.pushErrorScope('validation');
      const adapter = await gpu.requestAdapter(S.adapterOptions);
      const device = await adapter.requestDevice(S.device);
      device.destroy();
      quiet(() => device0.createTexture(S.texture));
      quiet(() => texture.createView(S.view));
      quiet(() => device0.createBuffer(S.buffer));
      quiet(() => device0.createSampler(S.sampler));
      quiet(() => device0.createBindGroupLayout(S.bindGroupLayout));
      quiet(() => device0.createPipelineLayout(S.pipelineLayout));
      quiet(() => device0.createBindGroup(S.bindGroup));
      quiet(() => device0.createShaderModule(S.shaderModule));
      quiet(() => device0.createRenderPipeline(S.renderPipeline));
      quiet(() =>
        (
          document.createElement('canvas').getContext('webgpu') as Any
        ).configure(S.configuration)
      );
      const enc = device0.createCommandEncoder(S.encoder);
      quiet(() => enc.beginRenderPass(S.renderPass).end());
      quiet(() => enc.finish(S.commandBuffer));
      quiet(() =>
        document.createElement('canvas').getContext('2d', S.context2d)
      );
      canvas.getContext('2d');
      quiet(() =>
        device0.queue.copyExternalImageToTexture(
          S.copySource,
          S.copyDest,
          S.copyExtent
        )
      );
      quiet(() => new ImageData(1, 1, S.imageData));
      await device0.popErrorScope();
      device0.destroy();
      return log;
    },
    [shapes.toString(), tagger.toString()]
  );
  expect(log).toEqual(CHROMIUM_READS);
});

test("a fragment ending with a lone CR and a texture named if, whose declaration in the header the compiler refuses: the message labels the header's own line, the CR and the header's newline being one break", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const make = (end: string) =>
      W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment: `@fragment fn main() -> @location(0) vec4f {\r  return vec4f(1.0);\r}${end}`,
        textures: {
          if: {
            texture: { rasterize: () => document.createElement('canvas') },
            source: 'a',
          },
        },
      });
    const out: Record<string, Any> = {};
    for (const [k, end] of Object.entries({ cr: '\r', none: '', lf: '\n' })) {
      out[k] = await make(end)
        .load()
        .then(
          () => undefined,
          (x: Any) => ({ code: x.code, message: x.message })
        );
    }
    return out;
  });
  // The header: line 1 the sampler, line 2 the texture.
  for (const k of ['cr', 'none']) {
    expect(r[k]?.code).toBe('build');
    expect(r[k]?.message).toMatch(
      /\n5:\d+ [^\n]*\(in the shader's header, its line 2\)/
    );
  }
  expect(r.lf?.message).toMatch(
    /\n6:\d+ [^\n]*\(in the shader's header, its line 2\)/
  );
});

test("a frame read with its verdict captured, then dispose() before the draw's pops arrive (a failed writeBuffer()): the verdict is a failure", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const proto = GPUQueue.prototype as Any;
    const orig = proto.writeBuffer;
    let past = false;
    proto.writeBuffer = function (b: unknown, off: number, ...rest: unknown[]) {
      return orig.call(this, b, past ? 1 << 20 : off, ...rest);
    };
    try {
      const s = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment:
          'struct Uniforms { glow: f32 }\n@fragment fn main() -> @location(0) vec4f { return vec4f(u.glow, 0.0, 0.0, 1.0); }',
        uniforms: { glow: 1 },
        onError: () => {},
      });
      await s.load();
      past = true;
      s.set({ glow: 0 });
      past = false;
      const url = s.canvas.toDataURL();
      const v = W.verdict(s);
      s.dispose();
      const f = await v;
      return { read: url.length > 0, code: f?.code, message: f?.message };
    } finally {
      proto.writeBuffer = orig;
    }
  });
  expect(r.read).toBe(true);
  expect(r.code).toBeDefined();
});

test.describe('frames (§5.11.3)', () => {
  test("frames played live on a manual clock equal export's; seeks in three orders equal fresh shaders", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      const { createPlayer, createProgram, fromTo } = W.tempo;
      const FRAG =
        'struct Uniforms { time: f32, glow: f32 }\n@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f { let w = 0.5 + 0.5 * sin(u.time * 6.0 + uv.x * 9.0); return vec4f(w * u.glow, uv.y * u.glow, 0.0, u.glow); }';
      const make = async () => {
        const s = W.shader.createWgslShader({
          width: 32,
          height: 8,
          fragment: FRAG,
          uniforms: { time: 0, glow: 0 },
        });
        await s.load();
        return s;
      };
      const anim = (s: Any) => [
        W.shader.shaderTime(s, { duration: 2000 }),
        fromTo(s, { glow: 0 }, { glow: 1, duration: 600 }),
      ];
      // Live, from a nonzero origin.
      const liveShader = await make();
      const clock = new W.ManualClock();
      clock.t = 1_000_000;
      const player = createPlayer({ clock });
      const times: number[] = [];
      player.on('frame', ({ time }: Any) => times.push(time));
      for (const a of anim(liveShader)) player.play(a);
      const take = player.core.entries.at(0).at;
      const live: [number, string][] = [];
      for (let t = 40; t <= 1200; t += 40) {
        clock.tick(take + t);
        await W.verdict(liveShader);
        live.push([
          (times.at(-1) ?? take + t) - take,
          await W.hash(liveShader.canvas),
        ]);
      }
      player.dispose();
      liveShader.dispose();
      // Export, one program.
      const seekShader = await make();
      const program = createProgram();
      for (const a of anim(seekShader)) program.place(a, { at: 0 });
      const at = live.map(([t]) => t);
      const seekAll = async (order: number[]) => {
        const out: Record<number, string> = {};
        for (const t of order) {
          program.write(t);
          await W.verdict(seekShader);
          out[t] = await W.hash(seekShader.canvas);
        }
        return out;
      };
      const forward = await seekAll(at);
      const backward = await seekAll([...at].reverse());
      const shuffled = await seekAll(
        at
          .map((t, i) => [t, (i * 7919) % 97] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t)
      );
      seekShader.dispose();
      const fresh: Record<number, string> = {};
      for (const t of at.filter((_, i) => i % 5 === 0)) {
        const s = await make();
        const p = createProgram();
        for (const a of anim(s)) p.place(a, { at: 0 });
        p.write(t);
        await W.verdict(s);
        fresh[t] = await W.hash(s.canvas);
        s.dispose();
      }
      return { live, forward, backward, shuffled, fresh };
    });
    expect(r.live.length).toBeGreaterThan(20);
    for (const [t, h] of r.live) {
      expect(h, `live at ${t}`).toBe(r.forward[t]);
      expect(r.backward[t], `backward at ${t}`).toBe(r.forward[t]);
      expect(r.shuffled[t], `shuffled at ${t}`).toBe(r.forward[t]);
    }
    for (const [t, h] of Object.entries(r.fresh))
      expect(r.forward[Number(t)], `fresh at ${t}`).toBe(h);
    expect(new Set(Object.values(r.forward)).size).toBeGreaterThan(10);
  });

  test("a forced loss (device.destroy()) restores onto the same canvas and draws the current frame; toDataURL() gives the frame after presentation; a compile error's message gives the author's line and column", async ({
    page,
  }) => {
    await open(page);
    const r = await page.evaluate(async () => {
      const W = (window as Any).W;
      W.keepDevices();
      const order: string[] = [];
      const s = W.shader.createWgslShader({
        width: 4,
        height: 2,
        fragment:
          'struct Uniforms { glow: f32 }\n@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f { return vec4f(uv.x * u.glow, 0.5, 0.0, 1.0); }',
        uniforms: { glow: 0.75 },
        onLost: () => order.push('lost'),
        onRestored: () => order.push('restored'),
      });
      W.stage.append(s.canvas);
      await s.load();
      const before = await W.hash(s.canvas);
      // Presented: a few frames later, toDataURL() still gives the frame.
      for (let i = 0; i < 3; i++)
        await new Promise((r) => requestAnimationFrame(r));
      const presented = await W.hash(s.canvas);
      const device = W.devices.at(-1);
      device.destroy();
      await W.task();
      await W.task();
      const lostFailure = s.failure?.message;
      for (let i = 0; i < 50 && order.length < 2; i++) await W.task();
      await W.verdict(s);
      const after = await W.hash(s.canvas);
      const err = W.shader.createWgslShader({
        width: 2,
        height: 1,
        fragment:
          '@fragment fn main() -> @location(0) vec4f {\n  let x = 1.0;\n  return vec4f(nope);\n}',
      });
      const e = await err.load().then(
        () => '',
        (x: Any) => x.message
      );
      s.dispose();
      return {
        before,
        presented,
        lostFailure,
        order,
        after,
        restored: s.stats?.restored,
        e,
      };
    });
    expect(r.presented).toBe(r.before);
    expect(r.order).toEqual(['lost', 'restored']);
    expect(r.after).toBe(r.before);
    expect(r.e).toMatch(/\n3:16 .*nope/);
  });
});

test("a getter on a pathTexture's size record that makes the canvas non-extensible, or gives it a non-configurable drawVerdict (Sol): read once with the texture's fields, so build, before the context is taken, and getContext('2d') gives one; a proxy in the canvas's prototype chain whose has trap installs a drawFailure and answers false (Sol): no trap runs, the shader owns the canvas and draws; a canvas whose trap ran before the factory is refused with build", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    const VERDICT = Symbol.for('tempo.drawVerdict');
    const FAILURE = Symbol.for('tempo.drawFailure');
    const fragment =
      '@fragment fn main() -> @location(0) vec4f { return textureSampleLevel(tex, smp, vec2f(0.5), 0.0); }';
    const refusals = [];
    for (const arrange of [
      (c: HTMLCanvasElement) => Object.preventExtensions(c),
      (c: HTMLCanvasElement) =>
        Object.defineProperty(c, VERDICT, { value: () => {} }),
    ]) {
      const canvas = document.createElement('canvas');
      const path = W.shader.pathTexture({ width: 4, height: 4 });
      const key = Object.getOwnPropertySymbols(path).find(
        (k) => k.description === 'tempo.shader.textureSize'
      )!;
      let reads = 0;
      Object.defineProperty(path[key], 'width', {
        get() {
          reads++;
          arrange(canvas);
          return 4;
        },
      });
      let error: Any;
      try {
        W.shader.createWgslShader({
          canvas,
          width: 2,
          height: 1,
          fragment,
          textures: { tex: { texture: path, source: 'M0 0H4V4H0Z' } },
        });
      } catch (e) {
        error = e;
      }
      refusals.push({
        reads,
        name: error?.constructor.name,
        code: error?.code,
        message: error?.message,
        width: canvas.width,
        hook: Object.hasOwn(canvas, FAILURE),
        twoD: !!canvas.getContext('2d'),
      });
    }

    let traps = 0;
    const trapped = (c: HTMLCanvasElement) =>
      Object.setPrototypeOf(
        c,
        new Proxy(Object.getPrototypeOf(c), {
          has(t, k) {
            if (k === FAILURE || k === VERDICT) traps++;
            if (k === FAILURE) {
              Object.defineProperty(c, k, { value: undefined });
              return false;
            }
            return Reflect.has(t, k);
          },
        })
      );
    const before = document.createElement('canvas');
    trapped(before);
    void (FAILURE in before);
    let armed: Any;
    try {
      W.shader.createWgslShader({
        canvas: before,
        width: 2,
        height: 1,
        fragment,
      });
    } catch (e) {
      armed = e;
    }
    const refusedArmed = {
      code: armed?.code,
      message: armed?.message,
      twoD: !!before.getContext('2d'),
    };
    traps = 0;
    const canvas = document.createElement('canvas');
    trapped(canvas);
    const red = W.solid(1, 1, '#f00');
    const s = W.shader.createWgslShader({
      canvas,
      width: 2,
      height: 1,
      fragment,
      textures: { tex: { texture: { rasterize: () => red }, source: 'a' } },
    });
    await s.load();
    const verdict = await (canvas as Any)[VERDICT]();
    const px = await W.pixels(canvas);
    const owned = (canvas as Any)[VERDICT] === (s as Any)[VERDICT];
    s.dispose();
    return { refusals, refusedArmed, traps, verdict, owned, px };
  });
  for (const x of r.refusals) {
    expect(x).toEqual({
      reads: 1,
      name: 'TempoError',
      code: 'build',
      message: expect.stringMatching(
        /cannot take the shader's drawFailure and drawVerdict/
      ),
      width: 300,
      hook: false,
      twoD: true,
    });
  }
  expect(r.refusedArmed).toEqual({
    code: 'build',
    message: expect.stringMatching(/belongs to another shader/),
    twoD: true,
  });
  expect(r.traps).toBe(0);
  expect(r.owned).toBe(true);
  expect(r.verdict).toBeUndefined();
  expect(r.px.slice(0, 4)).toEqual([255, 0, 0, 255]);
});

test("a forced loss with the restore's adapter request held: inside onLost and while the request is held, getConfiguration() gives null, not the destroyed device; the restore configures the new one", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const W = (window as Any).W;
    W.keepDevices();
    const proto = GPU.prototype as Any;
    const orig = proto.requestAdapter;
    let calls = 0;
    let release: (() => void) | undefined;
    proto.requestAdapter = function (this: GPU, ...a: unknown[]) {
      if (++calls !== 2) return orig.apply(this, a);
      return new Promise((y) => (release = () => y(orig.apply(this, a))));
    };
    const canvas = document.createElement('canvas');
    let inLost: Any = 'not called';
    const s = W.shader.createWgslShader({
      canvas,
      width: 2,
      height: 1,
      fragment:
        '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }',
      onLost: () => {
        inLost = (canvas.getContext('webgpu') as Any).getConfiguration();
      },
    });
    await s.load();
    proto.requestAdapter = orig;
    const ctx = canvas.getContext('webgpu') as Any;
    const first = W.devices.at(-1);
    const configured = ctx.getConfiguration()?.device === first;
    first.destroy();
    for (let i = 0; i < 50 && !release; i++) await W.task();
    const whileHeld = ctx.getConfiguration();
    release!();
    for (let i = 0; i < 50 && s.stats.restored < 1; i++) await W.task();
    await W.verdict(s);
    const second = W.devices.at(-1);
    const after = ctx.getConfiguration()?.device === second && second !== first;
    const px = await W.pixels(canvas);
    s.dispose();
    return {
      configured,
      inLost,
      inLostDevice: inLost?.device === first,
      whileHeld,
      after,
      px: px.slice(0, 4),
    };
  });
  expect(r.configured).toBe(true);
  expect(r.inLost).toBeNull();
  expect(r.inLostDevice).toBe(false);
  expect(r.whileHeld).toBeNull();
  expect(r.after).toBe(true);
  expect(r.px).toEqual([255, 0, 0, 255]);
});

test("each of requestAdapter(), requestDevice(), getCompilationInfo() and popErrorScope() held in turn, then dispose(): load() rejects with 'state', and a WeakRef to the caller's canvas is let go at a forced collection before the call settles; a device that arrives after is destroyed", async ({
  page,
}) => {
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  const collect = async () => {
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
      await cdp.send('HeapProfiler.collectGarbage');
    }
  };
  // The four methods held while window.mode names one, patched before any
  // factory runs, which takes them then.
  await page.evaluate(() => {
    const w = window as Any;
    w.held = [];
    w.results = [];
    w.mode = '';
    const hold = (proto: Any, key: string) => {
      const orig = proto[key];
      proto[key] = function (this: unknown, ...a: unknown[]) {
        if (w.mode !== key) return orig.apply(this, a);
        const p = orig.apply(this, a);
        w.results.push(p);
        return new Promise((y, n) => w.held.push(() => p.then(y, n)));
      };
    };
    hold(GPU.prototype, 'requestAdapter');
    hold(GPUAdapter.prototype, 'requestDevice');
    hold(GPUShaderModule.prototype, 'getCompilationInfo');
    hold(GPUDevice.prototype, 'popErrorScope');
  });
  for (const mode of [
    'requestAdapter',
    'requestDevice',
    'getCompilationInfo',
    'popErrorScope',
  ]) {
    const made = await page.evaluate(async (m) => {
      const w = window as Any;
      w.mode = m;
      w.held = [];
      w.results = [];
      w.code = undefined;
      // Only a WeakRef and the error's code leave: an error keeps its
      // frames' receivers until its stack is formatted.
      await (async () => {
        const canvas = document.createElement('canvas');
        const s = w.W.shader.createWgslShader({
          canvas,
          width: 2,
          height: 1,
          fragment:
            '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }',
        });
        s.load().catch((e: Any) => (w.code = e.code));
        for (let i = 0; i < 50 && !w.held.length; i++) await w.W.task();
        s.dispose();
        w.ref = new WeakRef(canvas);
      })();
      await w.W.task();
      return { held: w.held.length, code: w.code };
    }, mode);
    expect(made, mode).toEqual({ held: expect.any(Number), code: 'state' });
    expect(made.held, mode).toBeGreaterThan(0);
    await collect();
    const kept = await page.evaluate(
      () => (window as Any).ref.deref() !== undefined
    );
    expect.soft(kept, `${mode}: the canvas kept`).toBe(false);
    const late = await page.evaluate(async (m) => {
      const w = window as Any;
      w.mode = '';
      for (const f of w.held) f();
      for (let i = 0; i < 5; i++) await w.W.task();
      if (m !== 'requestDevice') return null;
      // The device the held call gave, after the end: destroyed, unused.
      const device = await w.results[0];
      return Promise.race([
        device.lost.then((i: Any) => i.reason),
        new Promise((y) => setTimeout(() => y('not lost'), 2000)),
      ]);
    }, mode);
    if (mode === 'requestDevice') expect(late).toBe('destroyed');
  }
});

test("a texture holding the caller's canvas drawn at a new size with its allocation and upload pops held, then dispose(): a WeakRef to the canvas is let go at a forced collection before the pops settle", async ({
  page,
}) => {
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  // popErrorScope() held for the three pops after a createTexture() or a
  // copyExternalImageToTexture() call while window.arm is set, patched
  // before the factory runs, which takes them then.
  await page.evaluate(() => {
    const w = window as Any;
    w.held = [];
    w.arm = false;
    w.next = 0;
    const mark = (proto: Any, key: string) => {
      const orig = proto[key];
      proto[key] = function (this: unknown, ...a: unknown[]) {
        if (w.arm) w.next = 3;
        return orig.apply(this, a);
      };
    };
    mark(GPUDevice.prototype, 'createTexture');
    mark(GPUQueue.prototype, 'copyExternalImageToTexture');
    const pop = GPUDevice.prototype.popErrorScope;
    GPUDevice.prototype.popErrorScope = function (this: GPUDevice) {
      const p = pop.call(this);
      if (w.next <= 0) return p;
      w.next--;
      return new Promise((y, n) => w.held.push(() => p.then(y, n)));
    };
  });
  const made = await page.evaluate(async () => {
    const w = window as Any;
    // Only a WeakRef and counts leave this function.
    await (async () => {
      const canvas = document.createElement('canvas');
      const texture = {
        // The texture holds the caller's canvas, as a rasteriser may.
        owner: canvas,
        rasterize: (s: string) =>
          s === 'B' ? w.W.solid(4, 2, '#0000ff') : w.W.solid(2, 1, '#ff0000'),
      };
      const s = w.W.shader.createWgslShader({
        canvas,
        width: 2,
        height: 1,
        fragment: w.W.SHOW,
        textures: { tex: { texture, source: 'A' } },
      });
      await s.load();
      w.arm = true;
      s.set({ tex: 'B' });
      w.arm = false;
      await w.W.task();
      s.dispose();
      w.ref = new WeakRef(canvas);
    })();
    await w.W.task();
    return { held: w.held.length };
  });
  // Three pops for the allocation, three for the upload.
  expect(made).toEqual({ held: 6 });
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    await cdp.send('HeapProfiler.collectGarbage');
  }
  const kept = await page.evaluate(
    () => (window as Any).ref.deref() !== undefined
  );
  expect(kept, 'the canvas kept').toBe(false);
  const errors = await page.evaluate(async () => {
    const w = window as Any;
    const errors: string[] = [];
    addEventListener('error', (e) => errors.push(String(e.message)));
    for (const f of w.held) f();
    for (let i = 0; i < 5; i++) await w.W.task();
    return errors;
  });
  expect(errors).toEqual([]);
});

test("a texture kept by the page with its load() pending at dispose(): load() rejects with 'state', a WeakRef to the caller's canvas is let go at a forced collection before the texture's promise settles, and its settling, fulfilled or rejected, changes nothing", async ({
  page,
}) => {
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  for (const outcome of ['fulfils', 'rejects']) {
    const made = await page.evaluate(async (o) => {
      const w = window as Any;
      w.code = undefined;
      w.calls = 0;
      w.loaded = false;
      // The texture outlives the shader (shared, or kept by the page), and
      // its pending promise with it. It holds nothing of the shader.
      w.tex = {
        load: () =>
          new Promise<void>((y, n) => {
            w.settle =
              o === 'fulfils'
                ? () => {
                    w.loaded = true;
                    y();
                  }
                : () => n(new Error('A failed'));
          }),
        check: (s: string) => {
          if (!w.loaded) throw new Error(`${s} is not loaded`);
        },
        rasterize: () => {
          w.calls++;
          return w.W.solid(2, 1, '#ff0000');
        },
      };
      // Only a WeakRef and the error's code leave: an error keeps its
      // frames' receivers until its stack is formatted.
      await (async () => {
        const canvas = document.createElement('canvas');
        const s = w.W.shader.createWgslShader({
          canvas,
          width: 2,
          height: 1,
          fragment: w.W.SHOW,
          textures: { tex: { texture: w.tex, source: 'A' } },
        });
        s.load().catch((e: Any) => (w.code = e.code));
        for (let i = 0; i < 10; i++) await w.W.task();
        s.dispose();
        w.ref = new WeakRef(canvas);
      })();
      await w.W.task();
      return { code: w.code, settle: typeof w.settle };
    }, outcome);
    expect(made, outcome).toEqual({ code: 'state', settle: 'function' });
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
      await cdp.send('HeapProfiler.collectGarbage');
    }
    const kept = await page.evaluate(
      () => (window as Any).ref.deref() !== undefined
    );
    expect.soft(kept, `${outcome}: the canvas kept`).toBe(false);
    const late = await page.evaluate(async () => {
      const w = window as Any;
      const errors: string[] = [];
      const onError = (e: ErrorEvent) => errors.push(String(e.message));
      const onRejection = (e: PromiseRejectionEvent) =>
        errors.push(`unhandled: ${String(e.reason)}`);
      addEventListener('error', onError);
      addEventListener('unhandledrejection', onRejection);
      w.settle();
      for (let i = 0; i < 5; i++) await w.W.task();
      removeEventListener('error', onError);
      removeEventListener('unhandledrejection', onRejection);
      return { errors, calls: w.calls };
    });
    expect(late, outcome).toEqual({ errors: [], calls: 0 });
  }
});
