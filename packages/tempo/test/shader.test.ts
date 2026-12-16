import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createProgram,
  drawFailure,
  fromTo,
  loop,
  set,
  TempoError,
  timeline,
  to,
} from '../src/index.ts';
import {
  createGlslShader,
  imageTexture,
  parseGlslUniforms,
  pathTexture,
  shaderTime,
  svgTexture,
  textMaskTexture,
  textTexture,
  type ShaderTexture,
} from '../src/shader.ts';
import { stretchRange, weightRange } from '../src/shader-fonts.ts';
import { ExportSession } from '../src/seek.ts';
import {
  KEPT_PIXELS,
  TEXTURE_SIZE,
  textFont,
  type BuiltinTexture,
} from '../src/shader-textures.ts';
import { createPlayer } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';
import { eventsOf, live, snapshot } from './support/live.ts';
import {
  countingTexture,
  with2d,
  fakeCanvas,
  fakePixels,
  type FakeCanvas,
} from './support/fake-gl.ts';

// §6.21, the GLSL shader with a fake WebGL2 context (§5.11.2). The pixels
// themselves are checked in Chromium (e2e/shader.spec.ts).

const lin = { ease: 'linear' } as const;

const FRAGMENT = `
uniform float glow; // @control 0..1 =0.6 Glow
uniform float time;
uniform vec4 tint;
uniform vec2 offset;
uniform sampler2D texName;
void main() {
  fragColor = texture(texName, uv + offset) * tint * glow + vec4(time);
}
`;

let reported: unknown[];
beforeEach(() => {
  reported = [];
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
  // happy-dom has no 2D context; textures rasterise into a stand-in.
  vi.stubGlobal('Path2D', class {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    with2d as never
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
}

function make(
  opts: {
    fake?: FakeCanvas;
    tex?: ReturnType<typeof countingTexture>;
    source?: string;
    onError?: (e: TempoError) => void;
  } = {}
) {
  const fake = opts.fake ?? fakeCanvas();
  const tex = opts.tex ?? countingTexture();
  const shader = createGlslShader({
    canvas: fake.canvas,
    width: 64,
    height: 32,
    fragment: FRAGMENT,
    uniforms: { glow: 0, time: 0, tint: '#ffffff', offset: '0 0' },
    textures: { texName: { texture: tex, source: opts.source ?? 'Ann' } },
    ...(opts.onError && { onError: opts.onError }),
  });
  return { shader, fake, tex, frames: () => fake.gl.frames };
}

describe('uniforms are channels (§5.11)', () => {
  test('bound, interpolated, drawn after the write', () => {
    const { shader, frames } = make();
    const program = createProgram();
    program.place(
      fromTo(shader, { glow: 0 }, { glow: 1, duration: 1000, ...lin }),
      { at: 0 }
    );
    const before = frames().length;
    program.write(250);
    expect(shader.glow).toBe(0.25);
    expect(frames().length).toBe(before + 1);
    expect(frames().at(-1)!.uniforms.glow).toBe(0.25);
    expect(frames().at(-1)!.uniforms.resolution).toEqual([64, 32]);
  });

  test('a colour interpolates in OKLab and reaches GLSL as sRGB components, clipped to [0, 1]', () => {
    const { shader, frames } = make();
    const program = createProgram();
    program.place(
      fromTo(
        shader,
        { tint: '#000000' },
        { tint: '#ffffff', duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    program.write(1000);
    expect(frames().at(-1)!.uniforms.tint).toEqual([1, 1, 1, 1]);
    // Out of the sRGB gamut: clipped.
    shader.set({ tint: 'oklch(0.9 0.4 140)' });
    const t = frames().at(-1)!.uniforms.tint as number[];
    expect(t.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(t.some((x) => x === 0 || x === 1)).toBe(true);
  });

  test('a vector interpolates number by number', () => {
    const { shader, frames } = make();
    const program = createProgram();
    program.place(
      fromTo(
        shader,
        { offset: '0 0' },
        { offset: '1 -2', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    program.write(50);
    expect(frames().at(-1)!.uniforms.offset).toEqual([0.5, -1]);
  });

  test('time is a channel: a linear tween with no default duration, never the clock', () => {
    const { shader, frames } = make();
    expect(() => shaderTime(shader, {} as never)).toThrow(TempoError);
    const program = createProgram();
    program.place(loop(shaderTime(shader, { duration: 1000 })), { at: 500 });
    program.write(750);
    expect(frames().at(-1)!.uniforms.time).toBe(0.25);
    program.write(1750);
    expect(frames().at(-1)!.uniforms.time).toBe(0.25);
  });

  test('an int rounds halves up, a bool is true when that is not 0; an int outside int32 is refused, by the check and at the draw', () => {
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform int n; uniform bool b; void main() {}',
      uniforms: { n: 0, b: 0 },
    });
    shader.set({ n: 2.5, b: 0.4 });
    expect(fake.gl.frames.at(-1)!.uniforms).toMatchObject({ n: 3, b: 0 });
    shader.set({ n: -2.5, b: 0.5 });
    expect(fake.gl.frames.at(-1)!.uniforms).toMatchObject({ n: -2, b: 1 });
    expect((thrown(() => shader.set({ n: 2 ** 31 })) as TempoError).code).toBe(
      'bind'
    );
    // An interpolated value past int32 (a back ease) fails at the draw.
    const errors: unknown[] = [];
    const program = createProgram();
    shader.set({ n: 2 ** 31 - 1 });
    program.place(
      fromTo(
        shader,
        { n: 0 },
        {
          n: 2 ** 31 - 1,
          duration: 100,
          ease: (p: number) => (p >= 1 ? 1 : p * 1.5),
        }
      ),
      { at: 0 }
    );
    try {
      program.write(90);
    } catch (e) {
      errors.push(e);
    }
    expect((errors[0] as TempoError).code).toBe('draw');
    expect(shader.failure!.message).toMatch(/int32/);
  });

  test("an inactive uniform's value is checked at the draw as an active one's is: an overshooting ease past int32 fails it either way (Astra's case)", () => {
    for (const inactive of [false, true]) {
      const fake = fakeCanvas();
      if (inactive) fake.gl.inactive.add('n');
      const shader = createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment: 'uniform int n; void main() {}',
        uniforms: { n: 0 },
        onError: () => {},
      });
      const program = createProgram();
      program.place(
        fromTo(
          shader,
          { n: 0 },
          {
            n: 2 ** 31 - 1,
            duration: 100,
            ease: (p: number) => (p >= 1 ? 1 : 1.1),
          }
        ),
        { at: 0 }
      );
      const e = thrown(() => program.write(50)) as TempoError;
      expect(e.code).toBe('draw');
      expect(shader.failure!.message).toMatch(/int32/);
    }
  });
});

describe('values are checked at bind (§5.3.1, §5.11)', () => {
  test('place() refuses a string on a float, a boolean, three numbers on a vec4, a translucent colour on a vec3, currentColor, an int of 2^31, a source not loaded, a bad middle keyframe and bad path data', () => {
    const fake = fakeCanvas();
    const tex = countingTexture({ waiting: ['Later'] });
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: `uniform float f; uniform int i; uniform vec3 c3; uniform vec4 c4;
        uniform sampler2D texA; uniform sampler2D texP; void main() {}`,
      uniforms: { f: 0, i: 0, c3: '#000', c4: '0 0 0 0' },
      textures: {
        texA: { texture: tex, source: '' },
        texP: { texture: pathTexture({ width: 8, height: 8 }), source: '' },
      },
    });
    const program = createProgram();
    const refused = [
      set(shader, { f: '1' }),
      set(shader, { f: true }),
      set(shader, { c4: '1 2 3' }),
      set(shader, { c3: 'rgb(0 0 0 / 0.5)' }),
      set(shader, { c4: 'currentColor' }),
      set(shader, { i: 2 ** 31 }),
      set(shader, { texA: 'Later' }),
      to(shader, { f: [1, '2', 3], duration: 10 }),
      set(shader, { texP: 'nonsense' }),
      set(shader, { texP: 'M0 0 L40 0 L0 40 INVALID' }),
      // Numbers Chromium's path parser refuses: a trailing point, and one
      // that is not finite (Fable's fuzz against CSS.supports('d', …)).
      set(shader, { texP: 'M0 0 L40 0 L40. 40 L0 40 Z' }),
      set(shader, { texP: 'M0 0 L1e999 0 L0 40 Z' }),
      // A vector's numbers are CSS numbers: no trailing point.
      set(shader, { c4: '1. 0 0 1' }),
      // A colour whose components are not finite (Astra's case).
      set(shader, { c3: 'hsl(1e999 100% 50%)' }),
      set(shader, { c4: 'hsl(1e999 100% 50%)' }),
      // Past float32's range: Chromium's path parser stops there, and GLSL
      // gets Infinity for a float or a vector's number (Fable, round 2).
      set(shader, { texP: 'M0 0 L1e39 0 L0 40 Z' }),
      // A negative arc radius: SVG 2's grammar (an unsigned number) refuses
      // it here, though the path-data test and morph take it (§5.3.3).
      set(shader, { texP: 'M0 0 A-5 5 0 0 1 10 10 Z' }),
      set(shader, { f: 1e39 }),
      set(shader, { c4: '1e39 0 0 1' }),
    ];
    for (const anim of refused) {
      const e = thrown(() => program.place(anim, { at: 0 })) as TempoError;
      expect(e.code).toBe('bind');
      expect(e.cause).toBeInstanceOf(Error);
    }
    expect(program.targets()).toEqual([]);
    // Accepted: good path data, a loaded source.
    program.place(set(shader, { texP: 'M0 0 L4 0 L0 4 Z' }), { at: 0 });
    tex.loaded.add('Later');
    program.place(set(shader, { texA: 'Later' }), { at: 0 });
  });

  test("a colour whose components are not finite is refused by set() and fails the draw, and nothing reaches GL (Astra's case)", () => {
    const fake = fakeCanvas();
    const errors: TempoError[] = [];
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform vec3 c; void main() {}',
      uniforms: { c: '#ffffff' },
      onError: (e) => errors.push(e),
    });
    const n = fake.gl.frames.length;
    const e = thrown(() =>
      shader.set({ c: 'hsl(1e999 100% 50%)' })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(shader.c).toBe('#ffffff');
    // Put there without set(): the draw refuses it.
    shader.c = 'hsl(1e999 100% 50%)';
    shader.set({});
    expect(errors).toHaveLength(1);
    expect(shader.failure!.message).toMatch(/not finite/);
    expect(fake.gl.frames.length).toBe(n);
    expect(fake.gl.current).toBeNull();
  });

  test("a relative value over a captured start is checked resolved: '+=1px' on a float and '+=10' on an int at 2^31 - 1 are refused at place(), as fromTo's are (Astra's cases)", () => {
    for (const [type, initial, relative] of [
      ['float', 0, '+=1px'],
      ['int', 2 ** 31 - 1, '+=10'],
    ] as const) {
      const fake = fakeCanvas();
      const shader = createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment: `uniform ${type} n; void main() {}`,
        uniforms: { n: initial },
      });
      const program = createProgram();
      const e = thrown(() =>
        program.place(to(shader, { n: relative, duration: 100, ...lin }), {
          at: 0,
        })
      ) as TempoError;
      expect(e.code, type).toBe('bind');
      expect(program.targets()).toEqual([]);
    }
  });

  test('set() with one bad value among good ones assigns none, draws nothing and throws bind', () => {
    const { shader, frames } = make();
    const n = frames().length;
    const e = thrown(() =>
      shader.set({ glow: 0.5, offset: '1 2 3', texName: 'Bo' })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect([shader.glow, shader.offset, shader.texName]).toEqual([
      0,
      '0 0',
      'Ann',
    ]);
    expect(frames().length).toBe(n);
  });
});

describe('textures (§5.11)', () => {
  test('a texture rasterises once per change of source; a discrete source switches at 0.5', () => {
    const { shader, tex } = make();
    expect(tex.calls).toEqual(['Ann']);
    const program = createProgram();
    program.place(
      fromTo(
        shader,
        { glow: 0, texName: 'Ann' },
        { glow: 1, texName: 'Bo', duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    for (let t = 0; t <= 1000; t += 100) program.write(t);
    expect(tex.calls).toEqual(['Ann', 'Bo']);
    program.write(400);
    expect(shader.texName).toBe('Ann');
    expect(tex.calls).toEqual(['Ann', 'Bo', 'Ann']);
  });

  test("load() keeps a copy of an ImageData, so a custom texture that reuses one buffer does not change the pixels of a source rasterised ahead (Astra's and Sol's case)", async () => {
    // Pixels whose first byte names the source they hold.
    class Pixels {
      readonly width: number;
      readonly height: number;
      readonly data: Uint8ClampedArray;
      constructor(data: Uint8ClampedArray | number, w = 1, h = 1) {
        this.data =
          typeof data === 'number' ? new Uint8ClampedArray(4 * data * w) : data;
        this.width = typeof data === 'number' ? data : w;
        this.height = typeof data === 'number' ? w : h;
      }
      get source(): string {
        return String.fromCharCode(this.data[0]!);
      }
    }
    vi.stubGlobal('ImageData', Pixels);
    const scratch = new Pixels(1, 1);
    const texture: ShaderTexture = {
      rasterize(source) {
        scratch.data[0] = (source || '_').charCodeAt(0);
        return scratch as unknown as ImageData;
      },
    };
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment:
        'uniform sampler2D texA; uniform sampler2D texB; void main() {}',
      textures: {
        texA: { texture, source: '' },
        texB: { texture, source: '' },
      },
    });
    await shader.load({ texA: 'X', texB: 'B' });
    shader.set({ texA: 'Y' });
    shader.set({ texA: 'X', texB: 'B' });
    expect(fake.gl.frames.at(-1)!.textures).toEqual({ texA: 'X', texB: 'B' });
  });

  test('load() copies what a texture rasterises ahead, except for a texture whose pixels are kept per source (imageTexture, svgTexture), which it holds as given', async () => {
    const counts: number[] = [];
    for (const keptPerSource of [false, true]) {
      const texture: BuiltinTexture = {
        rasterize: (s) => fakePixels(s),
        ...(keptPerSource && { [KEPT_PIXELS]: true as const }),
      };
      const fake = fakeCanvas();
      const shader = createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment: 'uniform sampler2D texA; void main() {}',
        textures: { texA: { texture, source: '' } },
      });
      const made = vi.spyOn(document, 'createElement');
      await shader.load({ texA: 'X' });
      counts.push(made.mock.calls.filter(([t]) => t === 'canvas').length);
      made.mockRestore();
      shader.set({ texA: 'X' });
      expect(fake.gl.frames.at(-1)!.textures).toEqual({ texA: 'X' });
    }
    // fakePixels makes one canvas; keep() one more.
    expect(counts).toEqual([2, 1]);
  });

  test('a restore and a reset put the baselines back and draw them', () => {
    const { shader, frames } = make();
    const program = createProgram();
    program.place(to(shader, { glow: 1, duration: 100 }), { at: 0 });
    program.write(100);
    program.restore();
    expect(frames().at(-1)!.uniforms.glow).toBe(0);
    program.write(100);
    program.reset({ at: 200 });
    expect(shader.glow).toBe(0);
    expect(frames().at(-1)!.uniforms.glow).toBe(0);
  });

  test('the unpack state and the rendering state are fixed', () => {
    const { fake } = make();
    const gl = fake.gl;
    expect(gl.unpack).toEqual(
      expect.arrayContaining([
        [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true],
        [gl.UNPACK_FLIP_Y_WEBGL, false],
        [gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE],
      ])
    );
    for (const cap of [
      gl.BLEND,
      gl.DEPTH_TEST,
      gl.STENCIL_TEST,
      gl.SCISSOR_TEST,
    ])
      expect(gl.disabled.has(cap)).toBe(true);
    expect(gl.attributes).toMatchObject({
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'default',
      preserveDrawingBuffer: true,
    });
  });

  test('an upload that sets a GL error without throwing, after an earlier source uploaded, is a draw error, clears the canvas, records no source, and the next draw uploads again', () => {
    const errors: TempoError[] = [];
    const { shader, fake, tex } = make({ onError: (e) => errors.push(e) });
    expect(fake.gl.current).not.toBeNull();
    fake.gl.failNextUpload = fake.gl.OUT_OF_MEMORY;
    shader.set({ texName: 'Bo' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(shader.failure);
    expect(shader.failure!.message).toContain('OUT_OF_MEMORY');
    expect(fake.gl.current).toBeNull();
    expect(shader.texName).toBe('Bo');
    // The same set() draws again, uploads again and clears the failure.
    shader.set({ texName: 'Bo' });
    expect(shader.failure).toBeUndefined();
    expect(fake.gl.current!.textures.texName).toBe('Bo');
    expect(tex.calls).toEqual(['Ann', 'Bo', 'Bo']);
  });

  test('a texture over MAX_TEXTURE_SIZE is refused before upload, and a 0×0 result is a draw error', () => {
    const errors: TempoError[] = [];
    let size = 8;
    const custom: ShaderTexture = {
      rasterize: (s) => fakePixels(s, size, size),
    };
    const fake = fakeCanvas();
    fake.gl.maxTexture = 16;
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform sampler2D texA; void main() {}',
      textures: { texA: { texture: custom, source: 'a' } },
      onError: (e) => errors.push(e),
    });
    size = 17;
    const uploads = fake.gl.uploads.length;
    shader.set({ texA: 'b' });
    expect(fake.gl.uploads.length).toBe(uploads);
    expect(errors.at(-1)!.message).toMatch(/texA.*17×17.*MAX_TEXTURE_SIZE 16/);
    size = 0;
    shader.set({ texA: 'c' });
    expect(errors.at(-1)!.message).toMatch(/empty/);
    // A built-in texture over the limit is a creation error.
    const e = thrown(() =>
      createGlslShader({
        canvas: fakeCanvas().canvas,
        width: 8,
        height: 8,
        fragment: 'uniform sampler2D texA; void main() {}',
        textures: {
          texA: {
            texture: pathTexture({ width: 9000, height: 8 }),
            source: '',
          },
        },
      })
    ) as TempoError;
    expect(e.code).toBe('build');
    // An ImageBitmap-like result is refused at the draw.
    const odd: ShaderTexture = { rasterize: () => ({}) as ImageData };
    const s2 = createGlslShader({
      canvas: fakeCanvas().canvas,
      width: 8,
      height: 8,
      fragment: 'uniform sampler2D texA; void main() {}',
      textures: { texA: { texture: odd, source: 'a' } },
      onError: (e) => errors.push(e),
    });
    expect(s2.failure!.message).toMatch(/ImageBitmap/);
  });
});

describe('the canvas is always a draw of the current properties (§5.11)', () => {
  test('a fresh shader made with sources that need no loading has drawn them; one made at a checkpoint and written nothing shows its current values', () => {
    const { shader, frames } = make();
    expect(frames()).toHaveLength(1);
    expect(frames()[0]!.textures.texName).toBe('Ann');
    shader.set({ glow: 0.5 });
    // A fresh shader at those values draws what this one shows.
    const { frames: f2 } = make();
    const fresh = f2();
    expect(fresh).toHaveLength(1);
    const again = make();
    again.shader.set({ glow: 0.5 });
    expect(again.frames().at(-1)).toEqual(frames().at(-1));
  });

  test('a source waiting at creation: failure is set from creation with check() as cause; two loads made together draw once, when the second finishes, in either order', async () => {
    for (const order of [
      ['A', 'B'],
      ['B', 'A'],
    ]) {
      const fake = fakeCanvas();
      const tex = countingTexture({ waiting: ['A', 'B'] });
      const shader = createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment:
          'uniform sampler2D texA; uniform sampler2D texB; void main() {}',
        textures: {
          texA: { texture: tex, source: 'A' },
          texB: { texture: tex, source: 'B' },
        },
      });
      const f = shader.failure!;
      expect(f.code).toBe('draw');
      expect((f.cause as Error).message).toBe('A is not loaded');
      expect(f.message).toContain('A is not loaded');
      expect(fake.canvas[drawFailure as never]).toBe(f);
      expect(fake.gl.frames).toHaveLength(0);
      const done: string[] = [];
      const pa = shader.load({ texA: 'A' }).then(() => done.push('A'));
      const pb = shader.load({ texB: 'B' }).then(() => done.push('B'));
      tex.finish(order[0]!);
      await flush();
      expect(done).toEqual([order[0]]);
      expect(fake.gl.frames).toHaveLength(0);
      expect(shader.failure).toBe(f);
      tex.finish(order[1]!);
      await Promise.all([pa, pb]);
      expect(fake.gl.frames).toHaveLength(1);
      expect(shader.failure).toBeUndefined();
      // After the first draw that succeeded, load() draws nothing.
      await shader.load();
      expect(fake.gl.frames).toHaveLength(1);
    }
  });

  test('the load() that loads the last waiting source rejects when its draw fails', async () => {
    const fake = fakeCanvas();
    const tex = countingTexture({ waiting: ['A'] });
    const shader = make({ fake, tex, source: 'A' }).shader;
    fake.gl.failNextDraw = fake.gl.OUT_OF_MEMORY;
    const p = shader.load().then(
      () => null,
      (x: unknown) => x
    );
    tex.finish('A');
    const e = await p;
    expect(e).toBe(shader.failure);
    expect((e as TempoError).message).toContain('OUT_OF_MEMORY');
  });

  test("a load() that rejects for one source still draws when every current source is loaded after it, and rejects with its own error; if that draw fails, the draw's error is recorded and goes to onError (Opus's P1)", async () => {
    for (const drawFails of [false, true]) {
      const ta = countingTexture({ waiting: ['A'] });
      const failing: ShaderTexture = {
        load: (s) =>
          s === 'BAD' ? Promise.reject(new Error('404')) : Promise.resolve(),
        check: (s) => {
          if (s === 'BAD') throw new Error('BAD is not loaded');
        },
        rasterize: (s) => fakePixels(s),
      };
      const fake = fakeCanvas();
      const errors: TempoError[] = [];
      const shader = createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment:
          'uniform sampler2D texA; uniform sampler2D texB; void main() {}',
        textures: {
          texA: { texture: ta, source: 'A' },
          texB: { texture: failing, source: '' },
        },
        onError: (e) => errors.push(e),
      });
      expect(shader.failure).toBeDefined();
      if (drawFails) fake.gl.failNextDraw = fake.gl.OUT_OF_MEMORY;
      const p = shader.load({ texA: 'A', texB: 'BAD' }).then(
        () => null,
        (x: unknown) => x
      );
      ta.finish('A');
      const e = (await p) as Error;
      expect(e.message).toBe('404');
      if (drawFails) {
        expect(shader.failure!.message).toContain('OUT_OF_MEMORY');
        expect(errors).toEqual([shader.failure]);
        expect(fake.gl.current).toBeNull();
      } else {
        expect(shader.failure).toBeUndefined();
        expect(shader.stats.draws).toBe(1);
        expect(fake.gl.current!.textures).toEqual({ texA: 'A', texB: '' });
        expect(errors).toEqual([]);
      }
    }
  });

  test("the waiting failure's cause stays the check() error after the source is loaded outside load(), until a set(), a program's write or a load() draws", async () => {
    for (const how of ['set', 'write', 'load', 'set empty'] as const) {
      const fake = fakeCanvas();
      const tex = countingTexture({ waiting: ['A'] });
      const { shader } = make({ fake, tex, source: 'A' });
      const f = shader.failure!;
      const cause = f.cause;
      tex.loaded.add('A'); // loaded by other means
      expect(shader.failure).toBe(f);
      expect(shader.failure!.cause).toBe(cause);
      if (how === 'set') shader.set({ texName: 'A' });
      else if (how === 'set empty') {
        tex.loaded.delete('A');
        shader.set({ texName: '' });
      } else if (how === 'write') {
        const program = createProgram();
        program.place(to(shader, { glow: 1, duration: 100 }), { at: 0 });
        program.write(100);
      } else await shader.load();
      expect(shader.failure, how).toBeUndefined();
    }
  });

  test('a shader whose draw failed on a source not loaded draws it when load() resolves', async () => {
    const fake = fakeCanvas();
    const tex = countingTexture({ waiting: ['A'] });
    const { shader } = make({ fake, tex, source: 'A' });
    const program = createProgram();
    program.place(to(shader, { glow: 1, duration: 100 }), { at: 0 });
    // The write draws it (it is bound with a failure) and fails on 'A'.
    expect((thrown(() => program.write(50)) as TempoError).code).toBe('draw');
    expect(shader.failure!.message).toMatch(/A is not loaded/);
    const p = shader.load();
    tex.finish('A');
    await p;
    expect(shader.failure).toBeUndefined();
    expect(fake.gl.current!.textures.texName).toBe('A');
  });
});

describe('outstanding failures on a static shader (§5.11)', () => {
  test("a player reports a shader's draw error again when a draw of the shader's own (a set()) succeeded after the error it reported (§5.7, Opus's P4)", async () => {
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform int n; void main() {}',
      uniforms: { n: 0 },
      onError: () => {},
    });
    const player = createPlayer({ clock: new FakeClock() });
    const errors: unknown[] = [];
    player.on('error', (e) => errors.push(e));
    fake.gl.failNextDraw = fake.gl.OUT_OF_MEMORY;
    player.play(set(shader, { n: 1 }));
    await flush();
    expect(errors).toHaveLength(1);
    shader.set({});
    expect(shader.failure).toBeUndefined();
    fake.gl.failNextDraw = fake.gl.OUT_OF_MEMORY;
    player.play(set(shader, { n: 2 }));
    await flush();
    expect(errors).toHaveLength(2);
    expect((errors[1] as TempoError).cause).toBe(shader.failure);
    player.dispose();
  });

  test("set()'s draw error goes to onError, after the failure is recorded; set() returns and the values stand; an onError that throws goes to reportError", () => {
    const seen: unknown[] = [];
    const boom = new Error('handler');
    let shader!: ReturnType<typeof make>['shader'];
    const made = make({
      onError: (e) => {
        seen.push([e, shader.failure]);
        throw boom;
      },
    });
    shader = made.shader;
    made.fake.gl.failNextUpload = made.fake.gl.OUT_OF_MEMORY;
    expect(() => shader.set({ texName: 'Bo', glow: 0.5 })).not.toThrow();
    expect([shader.texName, shader.glow]).toEqual(['Bo', 0.5]);
    expect(seen).toHaveLength(1);
    const [e, failureThen] = seen[0] as [TempoError, TempoError];
    expect(e).toBe(failureThen);
    expect(reported).toContain(boom);
  });

  test('a shader no program binds whose set() draw failed is not drawn by a program writing other targets, and is by the next set()', () => {
    const { shader, fake } = make({ onError: () => {} });
    fake.gl.failNextUpload = fake.gl.OUT_OF_MEMORY;
    shader.set({ texName: 'Bo' });
    const n = fake.gl.frames.length;
    const box = { x: 0 };
    const program = createProgram();
    program.place(to(box, { x: 1, duration: 100 }), { at: 0 });
    program.write(50);
    program.write(100);
    expect(fake.gl.frames.length).toBe(n);
    expect(shader.failure).toBeDefined();
    shader.set({ glow: 0.1 });
    expect(shader.failure).toBeUndefined();
  });

  test('a program.reset() whose draw fails appends, and its error carries the reset', () => {
    const { shader, fake } = make();
    const program = createProgram();
    program.place(to(shader, { glow: 1, duration: 100 }), { at: 0 });
    program.write(100);
    fake.gl.failNextDraw = fake.gl.OUT_OF_MEMORY;
    const e = thrown(() => program.reset({ at: 200 })) as TempoError;
    expect(e.code).toBe('draw');
    expect(e.cause).toBe(shader.failure);
    expect(e.reset).toBeDefined();
    expect(program.core.entries.at(-1)!.kind).toBe('reset');
  });
});

describe('a thrown value at shader build or bind', () => {
  test('a uniform whose string conversion throws', () => {
    const cause = Object.create(null);
    const glow = {
      toString() {
        throw cause;
      },
    };
    const error = thrown(() =>
      createGlslShader({
        width: 4,
        height: 4,
        fragment: 'uniform float glow;',
        uniforms: { glow: glow as never },
      })
    ) as TempoError;
    expect(error.code).toBe('build');
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'shader: a thrown object whose message cannot be read'
    );
  });

  test.each([Object.create(null), undefined])(
    'a path syntax check that throws (case %#)',
    (cause) => {
      const texture = pathTexture({ width: 4, height: 4 });
      texture.check = () => {
        throw cause;
      };
      const error = thrown(() =>
        createGlslShader({
          width: 4,
          height: 4,
          fragment: 'uniform sampler2D t;',
          textures: { t: { texture, source: '' } },
        })
      ) as TempoError;
      expect(error.code).toBe('build');
      expect(Object.hasOwn(error, 'cause')).toBe(true);
      expect(error.cause).toBe(cause);
      expect(error.message).toBe(
        cause === undefined
          ? 'shader: texture t: undefined'
          : 'shader: texture t: a thrown object whose message cannot be read'
      );
    }
  );

  test('a texture whose size read throws a Proxy with an unreadable prototype', () => {
    const cause = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('prototype');
        },
      }
    );
    const tex = countingTexture();
    Object.defineProperty(tex, TEXTURE_SIZE, {
      get() {
        throw cause;
      },
    });
    const error = thrown(() => make({ tex })) as TempoError;
    expect(error.code).toBe('build');
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'shader: a thrown object whose message cannot be read'
    );
  });

  test('a texture check at place()', () => {
    const { shader, tex } = make();
    const cause = Object.create(null);
    tex.check = (source) => {
      if (source === 'Bo') throw cause;
    };
    const error = thrown(() =>
      createProgram().place(set(shader, { texName: 'Bo' }), { at: 0 })
    ) as TempoError;
    expect(error.code).toBe('bind');
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'object texName: "Bo" is refused: a thrown object whose message cannot be read'
    );
  });
});

describe('failure identity (§5.11)', () => {
  test('set() wraps a texture refusal with no string form', () => {
    const { shader, tex } = make();
    const cause = Object.create(null);
    tex.check = () => {
      throw cause;
    };
    const error = thrown(() => shader.set({ texName: 'Bo' })) as TempoError;
    expect(error.code).toBe('bind');
    expect(error.cause).toBe(cause);
    expect(error.message).toContain(
      'a thrown object whose message cannot be read'
    );
  });

  test('a texture that throws a Proxy with an unreadable prototype keeps one draw failure', () => {
    const { shader, tex } = make();
    const cause = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('prototype');
        },
      }
    );
    tex.rasterize = () => {
      throw cause;
    };
    shader.set({ texName: 'Bo' });
    const error = shader.failure!;
    expect(error.code).toBe('draw');
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'shader: a thrown object whose message cannot be read'
    );
    shader.set({ texName: 'Bo' });
    expect(shader.failure).toBe(error);
    expect(reported).toEqual([error, error]);
  });

  test("two reads give one object, after a failed draw and on a lost context; a write's 'draw' error has it as cause and holds its message", () => {
    const { shader, fake } = make();
    const program = createProgram();
    program.place(to(shader, { glow: 1, duration: 100, ...lin }), { at: 0 });
    fake.gl.failUploads = fake.gl.OUT_OF_MEMORY;
    shader.texName = 'Bo'; // a direct write draws nothing
    program.invalidate(shader);
    const e = thrown(() => program.write(50)) as TempoError;
    const f = shader.failure!;
    expect(shader.failure).toBe(f);
    expect(e.cause).toBe(f);
    expect(e.message).toContain(f.message);
    // A second failed draw with the same cause keeps the object.
    const e2 = thrown(() => program.write(60)) as TempoError;
    expect(e2.cause).toBe(f);
    // Another cause makes a new failure.
    fake.gl.failUploads = fake.gl.INVALID_VALUE;
    const e3 = thrown(() => program.write(70)) as TempoError;
    expect(e3.cause).not.toBe(f);
    expect(e3.cause).toBe(shader.failure);
    expect(shader.failure!.message).toContain('INVALID_VALUE');
    // A lost context's failure says so, has no cause, is one object.
    fake.gl.failUploads = 0;
    fake.lose();
    const lost = shader.failure!;
    expect(shader.failure).toBe(lost);
    expect(lost.message).toMatch(/lost/);
    expect(lost.cause).toBeUndefined();
    const e4 = thrown(() => program.write(80)) as TempoError;
    expect(e4.cause).toBe(lost);
  });
});

describe('a lost context (§5.11)', () => {
  test('a static shader has failure set at once with no write; a restore draws the current values; every loss and restore is reported', () => {
    const events: string[] = [];
    const fake = fakeCanvas();
    const tex = countingTexture();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform float glow; uniform sampler2D texName; void main() {}',
      uniforms: { glow: 0.3 },
      textures: { texName: { texture: tex, source: 'Ann' } },
      onLost: () => events.push('lost'),
      onRestored: () => events.push('restored'),
    });
    fake.gl.lost = true; // read from isContextLost(), not the event
    expect(shader.failure?.message).toMatch(/lost/);
    expect(fake.canvas[drawFailure as never]).toBe(shader.failure);
    fake.gl.lost = false;
    fake.lose();
    expect(events).toEqual(['lost']);
    fake.restore();
    expect(events).toEqual(['lost', 'restored']);
    expect(shader.failure).toBeUndefined();
    expect(fake.gl.current).toMatchObject({
      uniforms: { glow: 0.3 },
      textures: { texName: 'Ann' },
    });
    expect(tex.calls).toEqual(['Ann', 'Ann']);
    expect(shader.stats.restored).toBe(1);
  });

  test("a restore's draw error goes to onError; a callback's throw goes to reportError; the default for a loss is a console warning", () => {
    const errors: TempoError[] = [];
    const boom = new Error('cb');
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform float glow; void main() {}',
      uniforms: { glow: 0 },
      onLost: () => {
        throw boom;
      },
      onError: (e) => errors.push(e),
    });
    fake.lose();
    expect(reported).toContain(boom);
    fake.gl.failNextDraw = fake.gl.OUT_OF_MEMORY;
    fake.restore();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(shader.failure);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f2 = fakeCanvas();
    createGlslShader({
      canvas: f2.canvas,
      width: 8,
      height: 8,
      fragment: 'void main() {}',
    });
    f2.lose();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('dispose() (§5.11)', () => {
  test("the registered brand, Symbol.for('tempo.shader'), reads true until dispose() and false after it (issue 1, item 223)", () => {
    const brand = Symbol.for('tempo.shader');
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'void main() {}',
    });
    expect((shader as unknown as Record<symbol, unknown>)[brand]).toBe(true);
    shader.dispose();
    expect((shader as unknown as Record<symbol, unknown>)[brand]).toBe(false);
  });

  test('after it a write draws nothing and reports nothing, set() throws, a pending load() rejects with state, and the canvas is refused by a new shader', async () => {
    const fake = fakeCanvas();
    const tex = countingTexture({ waiting: ['A'] });
    const { shader } = make({ fake, tex, source: 'A' });
    const pending = shader.load().then(
      () => null,
      (e: unknown) => e
    );
    const program = createProgram();
    shader.dispose();
    expect(fake.gl.lost).toBe(true);
    expect(shader.failure).toBeUndefined();
    expect(fake.canvas[drawFailure as never]).toBeUndefined();
    const e = (await pending) as TempoError;
    expect(e.code).toBe('state');
    fake.gl.lost = false;
    const n = fake.gl.frames.length;
    program.place(to(shader, { glow: 1, duration: 100 }), { at: 0 });
    program.write(100);
    expect(fake.gl.frames.length).toBe(n);
    expect(reported).toEqual([]);
    expect((thrown(() => shader.set({ glow: 1 })) as TempoError).code).toBe(
      'state'
    );
    expect((thrown(() => shader.load()) as TempoError).code).toBe('state');
    const again = thrown(() => make({ fake })) as TempoError;
    expect(again.code).toBe('build');
  });
});

describe('making one (§5.11)', () => {
  const base =
    (fragment: string, extra: object = {}) =>
    () =>
      createGlslShader({
        canvas: fakeCanvas().canvas,
        width: 8,
        height: 8,
        fragment,
        ...extra,
      });
  const textTex = () => ({
    texture: countingTexture(),
    source: '',
  });

  test('every invalid creation in a list throws build', () => {
    const cases: [string, () => unknown][] = [];
    for (const name of [
      'duration',
      'delay',
      'ease',
      'iterations',
      'yoyo',
      'gap',
      'stagger',
      'compose',
      'fill',
      'optional',
      'precision',
      'keyframes',
      'then',
      'constructor',
      'hasOwnProperty',
      'isPrototypeOf',
      'propertyIsEnumerable',
      'toLocaleString',
      'toString',
      'valueOf',
      '__defineGetter__',
      '__defineSetter__',
      '__lookupGetter__',
      '__lookupSetter__',
      'canvas',
      'stats',
      'failure',
      'load',
      'set',
      'dispose',
      'resolution',
    ]) {
      cases.push([
        `name ${name}`,
        base(`uniform float ${name}; void main() {}`, {
          uniforms: { [name]: 0 },
        }),
      ]);
    }
    cases.push(
      [
        '__proto__',
        () => {
          const uniforms = JSON.parse('{"__proto__": 0}');
          return createGlslShader({
            canvas: fakeCanvas().canvas,
            width: 8,
            height: 8,
            fragment: 'uniform float __proto__; void main() {}',
            uniforms,
          });
        },
      ],
      ['declared, not given', base('uniform float a; void main() {}')],
      ['given, not declared', base('void main() {}', { uniforms: { a: 0 } })],
      ['an array', base('uniform float a[2]; void main() {}')],
      [
        'a struct',
        base('struct S { float x; }; uniform S s; void main() {}', {
          uniforms: { s: 0 },
        }),
      ],
      [
        'a struct inline',
        base('uniform struct S { float x; } s; void main() {}'),
      ],
      ['a matrix', base('uniform mat4 m; void main() {}')],
      ['a block', base('uniform Block { float x; } b; void main() {}')],
      [
        'a macro type',
        base('#define T float\nuniform T a; void main() {}', {
          uniforms: { a: 0 },
        }),
      ],
      [
        'a colour with alpha on a vec3',
        base('uniform vec3 c; void main() {}', {
          uniforms: { c: 'rgb(0 0 0 / 0.5)' },
        }),
      ],
      [
        'two numbers on a vec3',
        base('uniform vec3 c; void main() {}', { uniforms: { c: '1 2' } }),
      ],
      [
        'a uint',
        base('uniform uint u; void main() {}', { uniforms: { u: 0 } }),
      ],
      [
        'an ivec2',
        base('uniform ivec2 v; void main() {}', { uniforms: { v: '0 0' } }),
      ],
      [
        'a samplerCube',
        base('uniform samplerCube s; void main() {}', {
          textures: { s: textTex() },
        }),
      ],
      [
        'one name as float and as vec2 in two #ifdef branches',
        base(
          '#ifdef A\nuniform float x;\n#else\nuniform vec2 x;\n#endif\nvoid main() {}',
          { uniforms: { x: 0 } }
        ),
      ],
      [
        'one name under uniforms and textures',
        base('uniform float x; void main() {}', {
          uniforms: { x: 0 },
          textures: { x: textTex() },
        }),
      ],
      ['a #version line', base('#version 300 es\nvoid main() {}')],
      [
        'NaN',
        base('uniform float a; void main() {}', { uniforms: { a: NaN } }),
      ],
      [
        'a layout qualifier',
        base('layout(location = 0) uniform float a; void main() {}', {
          uniforms: { a: 0 },
        }),
      ],
      [
        'bad path data',
        base('uniform sampler2D texP; void main() {}', {
          textures: {
            texP: {
              texture: pathTexture({ width: 8, height: 8 }),
              source: 'nonsense',
            },
          },
        }),
      ],
      [
        // Without check() the shader cannot tell a source waiting for
        // load(), so load() would never draw (Fable).
        'a custom texture with load() and no check()',
        base('uniform sampler2D texL; void main() {}', {
          textures: {
            texL: {
              texture: {
                load: () => Promise.resolve(),
                rasterize: (s: string) => fakePixels(s),
              },
              source: 'a',
            },
          },
        }),
      ],
      [
        'a link error',
        () => {
          const f = fakeCanvas();
          f.gl.linkError = 'ERROR: 0:1: boom';
          return createGlslShader({
            canvas: f.canvas,
            width: 8,
            height: 8,
            fragment: 'void main() {}',
          });
        },
      ]
    );
    for (const [what, fn] of cases) {
      let e: unknown;
      try {
        fn();
      } catch (x) {
        e = x;
      }
      expect(e, what).toBeInstanceOf(TempoError);
      expect((e as TempoError).code, what).toBe('build');
    }
  });

  test.each([
    ['a letter', 'x', 2, 'M0 0X1 1L10 0'],
    ['signedRadii', 'signedRadii', true, 'M0 0A-5 5 0 0 1 10 0'],
  ])(
    "%s set on Object.prototype does not widen a path texture's grammar (#1)",
    (_, key, value, source) => {
      const proto = Object.prototype as Record<string, unknown>;
      const make = (d: string) =>
        base('uniform sampler2D texP; void main() {}', {
          textures: {
            texP: { texture: pathTexture({ width: 8, height: 8 }), source: d },
          },
        })();
      proto[key] = value;
      try {
        expect(() => make('M0 0L10 0')).not.toThrow();
        let e: unknown;
        try {
          make(source);
        } catch (x) {
          e = x;
        }
        expect(e).toBeInstanceOf(TempoError);
        expect((e as TempoError).code).toBe('build');
        expect((e as TempoError).message).toMatch(/is not SVG path data/);
      } finally {
        delete proto[key];
      }
    }
  );

  test('a declared uniform the compiler drops is accepted, is a channel, and nothing is set in GL for it; several names per statement and precision qualifiers are read', () => {
    const f = fakeCanvas();
    f.gl.inactive.add('unused');
    const shader = createGlslShader({
      canvas: f.canvas,
      width: 8,
      height: 8,
      fragment:
        '/* uniform float hidden; */\n// uniform float hidden2;\nuniform highp float gain, bias;\nuniform float unused;\nvoid main() {}',
      uniforms: { gain: 1, bias: 0, unused: 0 },
    });
    const program = createProgram();
    program.place(to(shader, { unused: 1, duration: 10 }), { at: 0 });
    program.write(10);
    expect(shader.unused).toBe(1);
    expect(f.gl.frames.at(-1)!.uniforms).not.toHaveProperty('unused');
    expect(f.gl.frames.at(-1)!.uniforms).toMatchObject({ gain: 1, bias: 0 });
  });

  test("a caller's canvas: one with a 2D context, with a WebGL2 context of other attributes, or with a lost context is refused, and its size left as it was, which would clear a 2D canvas (Fable)", () => {
    const lost = fakeCanvas();
    lost.gl.lost = true;
    for (const fake of [
      fakeCanvas({ kind: '2d' }),
      fakeCanvas({ attributes: { alpha: false } }),
      lost,
    ]) {
      fake.canvas.width = 20;
      fake.canvas.height = 10;
      expect((thrown(() => make({ fake })) as TempoError).code).toBe('build');
      expect([fake.canvas.width, fake.canvas.height]).toEqual([20, 10]);
    }
  });

  test('text textures: a generic family, and a weight or size out of range, are build errors', () => {
    const ok = { width: 8, height: 8, family: 'Graphic Sans', size: 10 };
    const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext);
    try {
      expect(() => textTexture(ok)).not.toThrow();
      for (const bad of [
        { family: 'sans-serif' },
        { family: 'ui-monospace' },
        { family: 'system-ui' },
        { weight: 0 },
        { weight: 1001 },
        { weight: NaN },
        { weight: '700' as unknown as number },
        { size: 0 },
        { size: NaN },
        { size: -5 },
        { size: Infinity },
        { size: 10001 },
      ]) {
        const e = thrown(() => textTexture({ ...ok, ...bad })) as TempoError;
        expect(e.code, JSON.stringify(bad)).toBe('build');
      }
      // A 2D context without lang (before Chromium 136).
      getContext.mockImplementation(() => ({}) as never);
      expect((thrown(() => textTexture(ok)) as TempoError).code).toBe('build');
    } finally {
      getContext.mockImplementation(with2d as never);
    }
  });

  test('preserveDrawingBuffer is true or false: null, 1, a string, an object or a bigint is a build error before any context is taken; absent is true', () => {
    for (const [bad, shownAs] of [
      [null, 'null'],
      [1, '1'],
      ['yes', '"yes"'],
      [{}, 'an object'],
      [1n, '1n'],
    ] as const) {
      const fake = fakeCanvas();
      let thrown: unknown;
      try {
        createGlslShader({
          canvas: fake.canvas,
          width: 8,
          height: 8,
          fragment: 'void main() {}',
          preserveDrawingBuffer: bad as never,
        });
      } catch (e) {
        thrown = e;
      }
      expect(thrown, shownAs).toBeInstanceOf(TempoError);
      expect((thrown as TempoError).code).toBe('build');
      expect((thrown as TempoError).message).toBe(
        `shader: preserveDrawingBuffer must be true or false, got ${shownAs}`
      );
      expect(fake.gl.attributes, shownAs).toEqual({});
    }
    for (const [given, preserve] of [
      [{}, true],
      [{ preserveDrawingBuffer: undefined }, true],
      [{ preserveDrawingBuffer: true }, true],
      [{ preserveDrawingBuffer: false }, false],
    ] as const) {
      const fake = fakeCanvas();
      createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment: 'void main() {}',
        ...given,
      });
      expect(fake.gl.attributes.preserveDrawingBuffer).toBe(preserve);
    }
  });
});

describe('live equals export with a fake context (§6.21)', () => {
  test("the uniform values a live player hands over at every frame equal a manual program's at the same schedule times, with the live clock at 1,000,000 ms and the take delayed; through an in-place update that releases and places the time loop again, and across a loop boundary", () => {
    const ORIGIN = 1_000_000;
    const { shader, fake } = make();
    const view = () => [
      { u: JSON.stringify(fake.gl.current?.uniforms ?? null) },
    ];
    const run = live(view);
    const { clock, player } = run;
    clock.advance(ORIGIN);
    clock.tick();
    const take = () =>
      timeline()
        .add(fromTo(shader, { glow: 0 }, { glow: 1, duration: 400, ...lin }))
        .add(
          fromTo(
            shader,
            { tint: '#ff0000' },
            { tint: '#0000ff', duration: 300 }
          ),
          0
        );
    const timeLoop = () => loop(shaderTime(shader, { duration: 250 }));
    let loopPb: ReturnType<typeof player.play> | undefined;
    for (let t = 0; t <= 900; t += 16) {
      clock.advance(ORIGIN + t);
      if (t === 48) {
        // The take, delayed past the load.
        player.play(take());
        loopPb = player.play(timeLoop());
      }
      if (t === 528) {
        // An in-place update: the loop released and placed again.
        loopPb!.release();
        player.update(() => shader.set({ offset: '0.5 0.25' }));
        loopPb = player.play(timeLoop());
      }
      clock.tick();
    }
    expect(run.frames.length).toBeGreaterThan(50);
    player.dispose();
    // Export runs on schedule times, which differ from live's clock.
    const events = eventsOf(player.core.journal!).map((e) => ({
      ...e,
      time: e.time - ORIGIN,
    }));
    const program = createProgram();
    const session = new ExportSession(program, {
      load: () =>
        shader.set({ glow: 0, time: 0, tint: '#ffffff', offset: '0 0' }),
      events,
    });
    const loops = new Set<number>();
    for (const f of run.frames) {
      if (f.time < ORIGIN) continue;
      session.seek(f.time - ORIGIN);
      expect(`${f.time - ORIGIN}: ${snapshot(view())}`).toBe(
        `${f.time - ORIGIN}: ${f.state}`
      );
      loops.add(Math.floor(((f.time - ORIGIN - 48) % 480) / 250));
    }
    // The loop wrapped at least once.
    expect(loops.size).toBeGreaterThan(1);
  });

  test('seeks forward, backward and shuffled equal a fresh shader and program per time', () => {
    const build = (
      program: ReturnType<typeof createProgram>,
      s: ReturnType<typeof make>['shader']
    ) => {
      program.place(
        timeline()
          .add(fromTo(s, { glow: 0 }, { glow: 1, duration: 500, ...lin }))
          .add(set(s, { texName: 'Bo' }), 300)
          .add(
            fromTo(s, { offset: '0 0' }, { offset: '1 1', duration: 400 }),
            100
          ),
        { at: 0 }
      );
      program.place(loop(shaderTime(s, { duration: 200 })), { at: 50 });
    };
    const times = Array.from({ length: 30 }, (_, i) => i * 31);
    const fresh = new Map<number, string>();
    for (const t of times) {
      const m = make();
      const program = createProgram();
      build(program, m.shader);
      program.write(t);
      fresh.set(t, JSON.stringify(m.fake.gl.current));
    }
    const shuffled = [...times].sort(
      (a, b) => ((a * 7919) % 97) - ((b * 7919) % 97)
    );
    for (const order of [times, [...times].reverse(), shuffled]) {
      const m = make();
      const program = createProgram();
      build(program, m.shader);
      for (const t of order) {
        program.write(t);
        expect(JSON.stringify(m.fake.gl.current), `at ${t}`).toBe(fresh.get(t));
      }
    }
  });
});

describe('parseGlslUniforms', () => {
  test('reads declarations and @control annotations, textually', () => {
    expect(parseGlslUniforms(FRAGMENT)).toEqual([
      {
        name: 'glow',
        type: 'float',
        control: { min: 0, max: 1, default: 0.6, label: 'Glow' },
      },
      { name: 'time', type: 'float' },
      { name: 'tint', type: 'vec4' },
      { name: 'offset', type: 'vec2' },
      { name: 'texName', type: 'sampler2D' },
    ]);
    expect(
      parseGlslUniforms(
        '/*\nuniform float a; // @control 0..1\n*/\n#if 0\nuniform float b;\n#endif\n// uniform float c;'
      )
    ).toEqual([{ name: 'b', type: 'float' }]);
  });
});

describe('font descriptors are read in linear time (#1)', () => {
  // NUMBER and PERCENT's digits are `\d+(?:\.\d*)?`, not `\d+\.?\d*`, which
  // split a run of n digits n ways: a rejected 20,000-digit weight or
  // stretch took about 0.5 s.
  test.each([
    ['weight', () => weightRange('1'.repeat(30_000) + '!')],
    ['stretch', () => stretchRange('1'.repeat(30_000) + '!%')],
  ])(
    'a %s of 30,000 digits and a bad tail is rejected: under 50 ms',
    (_, read) => {
      expect(read()).toBeNull();
      // The least of up to five tries, stopping at one under the bound or
      // after two over 10 times it; the machine is shared, so one try can
      // lose its time slice.
      const bound = 50;
      let best = Infinity;
      let over = 0;
      for (let round = 0; round < 5 && best >= bound; round++) {
        const t0 = performance.now();
        read();
        const ms = performance.now() - t0;
        best = Math.min(best, ms);
        if (ms > 10 * bound && ++over === 2) break;
      }
      expect(best).toBeLessThan(bound);
    }
  );
});

describe('own keys: nothing on Object.prototype is read (#1)', () => {
  const proto = Object.prototype as Record<string, unknown>;

  /** Runs `fn` with `entries` set on Object.prototype, then deletes them. */
  async function onPrototype(
    entries: Record<string, unknown>,
    fn: () => unknown
  ): Promise<void> {
    const keys = Object.keys(entries);
    for (const k of keys) proto[k] = entries[k];
    try {
      await fn();
    } finally {
      for (const k of keys) delete proto[k];
    }
  }

  function buildMessage(fn: () => unknown): string {
    const e = thrown(fn);
    expect(e).toBeInstanceOf(TempoError);
    expect((e as TempoError).code).toBe('build');
    return (e as TempoError).message;
  }

  test("a stretch keyword is one of CSS's, never a key Object.prototype has", async () => {
    expect(stretchRange('condensed')).toEqual([75, 75]);
    expect(stretchRange('Semi-Expanded 200%')).toEqual([112.5, 200]);
    await onPrototype({ wide: 130 }, () => {
      expect(stretchRange('wide')).toBeNull();
      expect(stretchRange('wide 150%')).toBeNull();
    });
  });

  const shaderOf = (options: object) => () =>
    createGlslShader({
      canvas: fakeCanvas().canvas,
      width: 8,
      height: 8,
      fragment: 'void main() {}',
      ...options,
    } as never);

  test("createGlslShader's options: preserveDrawingBuffer, uniforms and textures on Object.prototype are not options", async () => {
    await onPrototype({ preserveDrawingBuffer: 'yes' }, () => {
      expect(shaderOf({})).not.toThrow();
    });
    await onPrototype({ uniforms: { glow: 1 } }, () => {
      expect(shaderOf({})).not.toThrow();
    });
    await onPrototype(
      { textures: { t: { texture: countingTexture(), source: '' } } },
      () => {
        expect(shaderOf({})).not.toThrow();
      }
    );
  });

  test("createGlslShader's options: width, height and fragment on Object.prototype are not given", async () => {
    const options = {
      canvas: fakeCanvas().canvas,
      width: 8,
      height: 8,
      fragment: 'void main() {}',
    };
    for (const k of ['width', 'height', 'fragment'] as const) {
      const { [k]: given, ...rest } = options;
      await onPrototype({ [k]: given }, () => {
        expect(
          buildMessage(() => createGlslShader(rest as never)),
          k
        ).toMatch(k === 'fragment' ? /fragment must be/ : `${k} must be`);
      });
    }
  });

  test('createGlslShader: onError on Object.prototype is not called', async () => {
    const calls: unknown[] = [];
    await onPrototype({ onError: (e: unknown) => calls.push(e) }, () => {
      const fake = fakeCanvas();
      const shader = createGlslShader({
        canvas: fake.canvas,
        width: 8,
        height: 8,
        fragment: 'uniform float g; void main() {}',
        uniforms: { g: 0 },
      });
      fake.gl.lost = true;
      shader.set({ g: 1 });
    });
    expect(calls).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  test("a uniform's value and a texture's spec are read from their own keys once: a getter that deletes a later one leaves it ungiven, not given Object.prototype's", async () => {
    await onPrototype({ b: 'x' }, () => {
      const uniforms = {
        get a() {
          delete (uniforms as { b?: number }).b;
          return 0;
        },
        b: 0,
      };
      expect(
        buildMessage(
          shaderOf({
            fragment: 'uniform float a, b; void main() {}',
            uniforms,
          })
        )
      ).toMatch(/uniform b is declared and not given a value/);
    });
    await onPrototype({ u: { texture: countingTexture(), source: '' } }, () => {
      const textures = {
        get t() {
          delete (textures as { u?: unknown }).u;
          return { texture: countingTexture(), source: '' };
        },
        u: 0,
      };
      expect(
        buildMessage(
          shaderOf({
            fragment: 'uniform sampler2D t, u; void main() {}',
            textures,
          })
        )
      ).toMatch(/uniform u is declared and not given a value/);
    });
  });

  test("a texture's spec: texture and source on Object.prototype are not given", async () => {
    const fragment = 'uniform sampler2D t; void main() {}';
    await onPrototype({ source: '' }, () => {
      expect(
        buildMessage(
          shaderOf({
            fragment,
            textures: { t: { texture: countingTexture() } },
          })
        )
      ).toMatch(/texture t: the source must be a string/);
    });
    await onPrototype({ texture: countingTexture() }, () => {
      expect(
        buildMessage(shaderOf({ fragment, textures: { t: { source: '' } } }))
      ).toMatch(/texture t: a texture with rasterize\(\) is needed/);
    });
  });

  test("a deleted uniform or source is undefined at the draw and the load, never Object.prototype's value under its name", async () => {
    const { shader, frames, tex } = make();
    const s = shader as unknown as Record<string, unknown>;
    delete s.glow;
    await onPrototype({ glow: 0.5 }, () => {
      shader.set({ time: 1 });
      expect(shader.failure?.message).toMatch(
        /uniform glow \(float\) takes a number, not undefined/
      );
      expect(frames().map((f) => f.uniforms.glow)).not.toContain(0.5);
    });
    s.glow = 0;
    delete s.texName;
    tex.calls.length = 0;
    await onPrototype({ texName: 'Bob' }, async () => {
      shader.set({ time: 2 });
      expect(shader.failure?.message).toMatch(
        /texture texName: the source must be a string/
      );
      await shader.load().catch(() => {});
      expect(tex.calls).not.toContain('Bob');
    });
  });

  test('shaderTime: duration and name on Object.prototype are not options', async () => {
    const { shader } = make();
    await onPrototype({ duration: 1000 }, () => {
      expect(
        buildMessage(() => shaderTime(shader, {} as { duration: number }))
      ).toMatch(/duration must be/);
    });
    await onPrototype({ name: 'glow' }, () => {
      const program = createProgram();
      program.place(shaderTime(shader, { duration: 1000 }), { at: 0 });
      program.write(500);
    });
    expect(shader.time).toBe(0.5);
    expect(shader.glow).toBe(0);
  });

  test("the texture factories' options: width, height, family, weight and lang on Object.prototype are not read", async () => {
    const font = { family: 'Graphic Sans', size: 10 };
    for (const [what, make] of [
      ['pathTexture', (o: object) => pathTexture(o as never)],
      ['svgTexture', (o: object) => svgTexture(o as never)],
      ['imageTexture', (o: object) => imageTexture(o as never)],
      ['textTexture', (o: object) => textTexture({ ...font, ...o } as never)],
      [
        'textMaskTexture',
        (o: object) =>
          textMaskTexture({ ...font, outline: 1, blur: 1, ...o } as never),
      ],
    ] as const) {
      await onPrototype({ width: 8, height: 8 }, () => {
        expect(
          buildMessage(() => make({})),
          what
        ).toMatch(/width must be a whole number above 0/);
      });
    }
    const size = { width: 8, height: 8 };
    await onPrototype({ weight: 2000, lang: 5 }, () => {
      expect(() => textTexture({ ...size, ...font })).not.toThrow();
      expect(() =>
        textMaskTexture({ ...size, ...font, outline: 1, blur: 1 })
      ).not.toThrow();
      expect(() => textFont(font)).not.toThrow();
    });
    await onPrototype({ family: 'Graphic Sans' }, () => {
      expect(
        buildMessage(() => textTexture({ ...size, size: 10 } as never))
      ).toMatch(/family must be a family name/);
    });
  });

  /**
   * The 2D contexts the textures make, in order; each records its
   * clearRect, fillText and strokeText calls in `drawn`.
   */
  function contexts(): Record<string, unknown>[] {
    const made: Record<string, unknown>[] = [];
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(
      function (this: HTMLCanvasElement, kind: string) {
        const c = with2d.call(this, kind) as Record<string, unknown> | null;
        if (c) {
          const drawn: unknown[][] = [];
          c.drawn = drawn;
          for (const m of ['clearRect', 'fillText', 'strokeText']) {
            c[m] = (...args: unknown[]) => drawn.push([m, ...args]);
          }
          made.push(c);
        }
        return c;
      } as never
    );
    return made;
  }

  /** Runs `fn` with one loaded Graphic Sans face in `document.fonts`. */
  async function withFont(fn: () => unknown): Promise<void> {
    const before = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        *[Symbol.iterator]() {
          yield {
            family: 'Graphic Sans',
            style: 'normal',
            weight: '400',
            stretch: 'normal',
            unicodeRange: 'U+0-10FFFF',
            status: 'loaded',
          };
        },
        check: () => true,
      },
    });
    try {
      await fn();
    } finally {
      if (before) Object.defineProperty(document, 'fonts', before);
      else delete (document as { fonts?: unknown }).fonts;
    }
  }

  const font = { family: 'Graphic Sans', size: 10 };

  test("a path texture's fill and outline: fixed when it is made, never Object.prototype's", async () => {
    const made = contexts();
    const options: { width: number; height: number; fill?: string } = {
      width: 8,
      height: 8,
    };
    const t = pathTexture(options);
    options.fill = 'blue';
    await onPrototype({ fill: 'red', stroke: 'red', lineWidth: 3 }, () => {
      t.rasterize('M0 0L8 8');
    });
    const c = made.at(-1)!;
    expect(c.fillStyle).toBe('#ffffff');
    expect(Object.hasOwn(c, 'strokeStyle')).toBe(false);
    expect(Object.hasOwn(c, 'lineWidth')).toBe(false);
  });

  test("a path texture's width and height: fixed when it is made", () => {
    const made = contexts();
    const options = { width: 8, height: 4 };
    const t = pathTexture(options);
    options.width = 16;
    options.height = 2;
    t.rasterize('M0 0L8 8');
    expect(made.at(-1)!.drawn).toEqual([['clearRect', 0, 0, 8, 4]]);
  });

  test("a text texture's fill, x, y, align and baseline: fixed when it is made, never Object.prototype's", async () => {
    await withFont(async () => {
      const made = contexts();
      const options: Record<string, unknown> = {
        width: 8,
        height: 8,
        ...font,
        x: 1,
        y: 2,
      };
      const t = textTexture(options as never);
      Object.assign(options, { fill: 'blue', x: 5, y: 6 });
      await onPrototype(
        { fill: 'red', align: 'right', baseline: 'top' },
        () => {
          t.rasterize('A');
        }
      );
      const c = made.at(-1)!;
      expect(c.fillStyle).toBe('#ffffff');
      expect(c.textAlign).toBe('left');
      expect(c.textBaseline).toBe('middle');
      expect(c.drawn).toContainEqual(['fillText', 'A', 1, 2]);
    });
    // Neither x nor y given: the text is at 0 and half the height, never
    // at Object.prototype's x and y.
    await withFont(async () => {
      const made = contexts();
      const t = textTexture({ width: 8, height: 8, ...font });
      await onPrototype({ x: 3, y: 1 }, () => {
        t.rasterize('A');
      });
      expect(made.at(-1)!.drawn).toContainEqual(['fillText', 'A', 0, 4]);
    });
  });

  test("a text mask's x, y, blur, outline, align and baseline: fixed when it is made, never Object.prototype's", async () => {
    await withFont(async () => {
      const made = contexts();
      const options: Record<string, unknown> = {
        width: 8,
        height: 8,
        ...font,
        outline: 1,
        blur: 2,
        x: 1,
        y: 2,
      };
      const t = textMaskTexture(options as never);
      Object.assign(options, { x: 5, y: 6, blur: 9, outline: 7 });
      await onPrototype({ align: 'right', baseline: 'top' }, () => {
        t.rasterize('A');
      });
      // The three layers draw the text; the fourth context is the output.
      const layers = made.filter((c) =>
        (c.drawn as unknown[][]).some(([m]) => m === 'fillText')
      );
      expect(layers).toHaveLength(3);
      expect(layers.map((c) => c.filter)).toEqual([
        'none',
        'none',
        'blur(2px)',
      ]);
      expect(layers[1]!.lineWidth).toBe(2);
      expect(layers[1]!.drawn).toContainEqual(['strokeText', 'A', 1, 2]);
      for (const c of layers) {
        expect(c.textAlign).toBe('left');
        expect(c.textBaseline).toBe('middle');
        expect(c.drawn).toContainEqual(['fillText', 'A', 1, 2]);
      }
    });
  });

  test('createGlslShader: canvas on Object.prototype is not given', async () => {
    const fake = fakeCanvas();
    await onPrototype({ canvas: fake.canvas }, () => {
      expect(
        buildMessage(() =>
          createGlslShader({ width: 8, height: 8, fragment: 'void main() {}' })
        )
      ).toMatch(/the page has no WebGL2 context to give/);
    });
    expect(drawFailure in fake.canvas).toBe(false);
  });

  test('createGlslShader: onLost and onRestored on Object.prototype are not called', async () => {
    const calls: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await onPrototype(
      {
        onLost: () => calls.push('lost'),
        onRestored: () => calls.push('restored'),
      },
      () => {
        const fake = fakeCanvas();
        createGlslShader({
          canvas: fake.canvas,
          width: 8,
          height: 8,
          fragment: 'void main() {}',
        });
        fake.lose();
        fake.restore();
      }
    );
    expect(calls).toEqual([]);
    expect(warn).toHaveBeenCalledWith('shader: the WebGL context was lost');
  });

  test('createGlslShader: the methods of a class instance given as the options are not options', () => {
    const calls: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = fakeCanvas();
    class Options {
      canvas = fake.canvas;
      width = 8;
      height = 8;
      fragment = 'uniform float g; void main() {}';
      uniforms = { g: 0 };
      onError(): void {
        calls.push('onError');
      }
      onLost(): void {
        calls.push('onLost');
      }
    }
    const shader = createGlslShader(new Options());
    fake.gl.lost = true;
    shader.set({ g: 1 });
    expect(reported).toHaveLength(1);
    fake.gl.lost = false;
    fake.lose();
    expect(warn).toHaveBeenCalledWith('shader: the WebGL context was lost');
    expect(calls).toEqual([]);
  });

  test('createGlslShader: uniforms or textures that are not an object are refused, naming the option', () => {
    for (const [k, v] of [
      ['uniforms', 'ab'],
      ['uniforms', 5],
      ['uniforms', true],
      ['uniforms', null],
      ['textures', 'ab'],
      ['textures', null],
    ] as const) {
      expect(buildMessage(shaderOf({ [k]: v })), `${k}: ${v}`).toMatch(
        `${k} must be an object of name:`
      );
    }
    expect(
      shaderOf({ uniforms: undefined, textures: undefined })
    ).not.toThrow();
  });

  test('a uniform made non-enumerable is still the shader own property, and drawn', () => {
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 8,
      height: 8,
      fragment: 'uniform float gain; void main() {}',
      uniforms: { gain: 1 },
    });
    Object.defineProperty(shader, 'gain', { enumerable: false });
    expect(Object.hasOwn(shader, 'gain')).toBe(true);
    shader.set({ gain: 2 });
    expect(shader.failure).toBeUndefined();
    expect(fake.gl.frames.at(-1)!.uniforms.gain).toBe(2);
  });

  test("the first draw's wait reads the current sources as own properties: a deleted one is not loaded, whatever Object.prototype has", async () => {
    const tex = countingTexture({ waiting: ['Ann', 'Bob'] });
    const check = tex.check!.bind(tex);
    tex.check = (source) => {
      if (typeof source !== 'string') throw new Error('no source');
      check(source);
    };
    const { shader, frames } = make({ tex });
    const drawn = frames().length;
    delete (shader as unknown as Record<string, unknown>).texName;
    tex.finish('Bob');
    await onPrototype({ texName: 'Bob' }, async () => {
      // Still waiting for a source: no draw, so no draw error to reject.
      await expect(shader.load({ texName: 'Bob' })).resolves.toBeUndefined();
    });
    expect(frames()).toHaveLength(drawn);
  });
});

describe('the waiting failure at creation, as on main (§5.11)', () => {
  test('a check() whose error has a counting message getter: the message is read once, into the waiting failure', () => {
    let reads = 0;
    const err = new Error('x');
    Object.defineProperty(err, 'message', {
      get() {
        reads++;
        return 'not yet';
      },
    });
    const tex: ShaderTexture = {
      check() {
        throw err;
      },
      rasterize: () => document.createElement('canvas'),
    };
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 4,
      height: 4,
      fragment:
        'uniform sampler2D t; void main() { fragColor = texture(t, uv); }',
      textures: { t: { texture: tex, source: 'A' } },
    });
    expect(reads).toBe(1);
    expect(shader.failure?.message).toBe(
      'shader: texture t is waiting for its source: not yet'
    );
    expect(shader.failure?.cause).toBe(err);
  });

  test('a check() that throws Object.create(null): the shader waits, with the thrown value as its cause', () => {
    const err = Object.create(null);
    const tex: ShaderTexture = {
      check() {
        throw err;
      },
      rasterize: () => document.createElement('canvas'),
    };
    const fake = fakeCanvas();
    const shader = createGlslShader({
      canvas: fake.canvas,
      width: 4,
      height: 4,
      fragment:
        'uniform sampler2D t; void main() { fragColor = texture(t, uv); }',
      textures: { t: { texture: tex, source: 'A' } },
    });
    expect(shader.failure?.message).toBe(
      'shader: texture t is waiting for its source: a thrown object whose message cannot be read'
    );
    expect(shader.failure?.cause).toBe(err);
    expect(drawFailure in fake.canvas).toBe(true);
  });
});
