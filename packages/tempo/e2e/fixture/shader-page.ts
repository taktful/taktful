// The shader target's page: the effect in glow.ts, a manual clock for a
// live player, and helpers that hash and time what the canvas draws.
// shader.spec.ts drives it through `window.lab`; shader-fonts.spec.ts and
// the other cases call the library itself through `window.T`.
import interUrl from '../../../../examples/news/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import * as tempo from '../../src/index.ts';
import {
  createPlayer,
  createProgram,
  drawTarget,
  loop,
  timeline,
  type Clock,
  type Player,
  type Program,
} from '../../src/index.ts';
import * as textures from '../../src/shader-textures.ts';
import * as shaderModule from '../../src/shader.ts';
import {
  createGlslShader,
  imageTexture,
  shaderTime,
  svgTexture,
  textMaskTexture,
  textTexture,
  type Shader,
} from '../../src/shader.ts';
import { GLOW, GLOW_FAST } from './glow.ts';

const FAMILY = 'Shader Page Inter';

const SHAPE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M10 50 L50 10 L90 50 L50 90 Z" fill="white"/></svg>`;

/** A small image made here, so the fixture needs no binary file. */
function photoUrl(): string {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, 64, 64);
  g.addColorStop(0, 'rgba(255, 80, 0, 1)');
  g.addColorStop(1, 'rgba(0, 120, 255, 0.4)');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return c.toDataURL('image/png');
}

let photo: string | undefined;

async function loadFont(): Promise<void> {
  if ([...document.fonts].some((f) => f.family === FAMILY)) return;
  const face = new FontFace(FAMILY, `url("${interUrl}")`, {
    weight: '100 900',
  });
  document.fonts.add(face);
  await face.load();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyShader = Shader<any, any>;

interface Made {
  shader: AnyShader;
  canvas: HTMLCanvasElement;
}

/** A shader with the effect, its four inputs loaded, in the page. */
async function make(
  width = 1920,
  height = 1080,
  preserve = true,
  fast = false
): Promise<Made> {
  await loadFont();
  photo ??= photoUrl();
  const s = width / 1920;
  const shader = createGlslShader({
    width,
    height,
    fragment: fast ? GLOW_FAST : GLOW,
    preserveDrawingBuffer: preserve,
    uniforms: { reveal: 0, glow: 0, swap: 0, time: 0, accent: '#ffb000' },
    textures: {
      nameTex: {
        source: 'Alexandra Johnson',
        texture: (fast ? textMaskTexture : textTexture)({
          width,
          height,
          family: FAMILY,
          weight: 700,
          size: Math.round(96 * s),
          x: 160 * s,
          y: height - 300 * s,
          outline: 4 * s,
          blur: 12 * s,
        }),
      },
      titleTex: {
        source: 'Head of graphics',
        texture: textTexture({
          width,
          height,
          family: FAMILY,
          weight: 500,
          size: Math.round(48 * s),
          fill: '#d8e0ff',
          x: 160 * s,
          y: height - 210 * s,
        }),
      },
      shapeTex: {
        source: SHAPE,
        texture: svgTexture({ width, height }),
      },
      photoTex: { source: photo, texture: imageTexture({ width, height }) },
    },
  });
  await shader.load();
  shader.canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;';
  document.getElementById('stage')!.append(shader.canvas);
  return { shader, canvas: shader.canvas };
}

/** The take, a text change and the takeout, with the time looping. */
function anim(shader: AnyShader) {
  return timeline()
    .add(loop(shaderTime(shader, { duration: 5000 })), 0)
    .fromTo(
      shader,
      { reveal: 0 },
      { reveal: 1, duration: 900, ease: 'outCubic' },
      0
    )
    .fromTo(
      shader,
      { glow: 0 },
      { glow: 0.9, duration: 600, ease: 'outQuad' },
      300
    )
    .to(shader, { swap: 1, duration: 250, ease: 'inQuad' }, 1200)
    .set(shader, { nameTex: 'Sam Carter', titleTex: 'Reporter' }, 1450)
    .to(shader, { swap: 0, duration: 300, ease: 'outQuad' }, 1450)
    .to(shader, { accent: '#40c0ff', duration: 600, ease: 'linear' }, 1500)
    .to(shader, { reveal: 0, duration: 500, ease: 'inCubic' }, 2200);
}

/** FNV-1a over the drawing buffer. */
function hash(canvas: HTMLCanvasElement): string {
  const gl = canvas.getContext('webgl2')!;
  const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let x = 0x811c9dc5;
  let nonzero = 0;
  for (let i = 0; i < px.length; i++) {
    x ^= px[i]!;
    x = Math.imul(x, 0x01000193);
    if (px[i]) nonzero++;
  }
  return `${(x >>> 0).toString(16)}:${nonzero}`;
}

/** A clock the test moves: frames run when `tick(t)` is called. */
class ManualClock implements Clock {
  t = 0;
  #frames: ((now: number) => void)[] = [];
  #timers: { at: number; cb: () => void }[] = [];
  now(): number {
    return this.t;
  }
  frame(cb: (now: number) => void): () => void {
    this.#frames.push(cb);
    return () => (this.#frames = this.#frames.filter((f) => f !== cb));
  }
  timeout(at: number, cb: () => void): () => void {
    const timer = { at, cb };
    this.#timers.push(timer);
    return () => (this.#timers = this.#timers.filter((x) => x !== timer));
  }
  afterFrame(cb: () => void): void {
    queueMicrotask(cb);
  }
  tick(t: number): void {
    this.t = t;
    for (const timer of this.#timers.filter((x) => x.at <= t)) {
      this.#timers = this.#timers.filter((x) => x !== timer);
      timer.cb();
    }
    for (const f of [...this.#frames]) f(t);
  }
}

function stats(ms: number[]): { median: number; p95: number; n: number } {
  const s = [...ms].sort((a, b) => a - b);
  const at = (q: number) =>
    s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  return {
    median: Math.round(at(0.5) * 100) / 100,
    p95: Math.round(at(0.95) * 100) / 100,
    n: s.length,
  };
}

const lab = {
  make,
  anim,
  hash,
  stats,
  SHAPE,
  FAMILY,
  /** Hashes at each time, written in that order on one program. */
  async seekAll(
    times: number[],
    width?: number,
    height?: number,
    fast = false
  ) {
    const { shader } = await make(width, height, true, fast);
    const program = createProgram();
    program.place(anim(shader), { at: 0 });
    const out: Record<number, string> = {};
    for (const t of times) {
      program.write(t);
      out[t] = hash(shader.canvas);
    }
    const rasterized = { ...shader.stats.rasterized };
    shader.canvas.remove();
    shader.dispose();
    return { out, rasterized };
  },
  /** A hash per time, each on a fresh shader and program. */
  async fresh(times: number[], width?: number, height?: number, fast = false) {
    const out: Record<number, string> = {};
    for (const t of times) {
      const { shader } = await make(width, height, true, fast);
      const program = createProgram();
      program.place(anim(shader), { at: 0 });
      program.write(t);
      out[t] = hash(shader.canvas);
      shader.canvas.remove();
      shader.dispose();
    }
    return out;
  },
  /**
   * Played live on a manual clock, a hash after each frame, with the
   * frame's time from the player's frame event.
   */
  async live(
    until: number,
    step: number,
    width?: number,
    height?: number,
    fast = false,
    origin = 0
  ) {
    const { shader } = await make(width, height, true, fast);
    const clock = new ManualClock();
    clock.t = origin;
    const player: Player = createPlayer({ clock });
    const times: number[] = [];
    player.on('frame', ({ time }) => times.push(time));
    player.play(anim(shader));
    // Export's schedule times: from the take, so live's clock readings
    // and export's times differ by the origin.
    const take = player.core.entries.at(-1)!.at;
    const out: [number, string][] = [];
    for (let t = step; t <= until; t += step) {
      clock.tick(take + t);
      await Promise.resolve();
      out.push([(times.at(-1) ?? take + t) - take, hash(shader.canvas)]);
    }
    player.dispose();
    shader.canvas.remove();
    shader.dispose();
    return out;
  },
  /** Draw cost: `n` draws, each with a new glow, finished before the clock reads. */
  async drawCost(
    width: number,
    height: number,
    n: number,
    preserve = true,
    fast = false
  ) {
    const { shader } = await make(width, height, preserve, fast);
    const gl = shader.canvas.getContext('webgl2')!;
    shader.reveal = 1;
    shader[drawTarget]();
    gl.finish();
    const draw: number[] = [];
    for (let i = 0; i < n; i++) {
      shader.glow = (i % 10) / 10;
      const t0 = performance.now();
      shader[drawTarget]();
      // A 1-pixel read waits for the frame, as finish() may not.
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      draw.push(performance.now() - t0);
    }
    // A text change: rasterise and upload the name texture, then draw.
    const text: number[] = [];
    for (let i = 0; i < Math.min(n, 30); i++) {
      shader.nameTex = `Guest Number ${i}`;
      const t0 = performance.now();
      shader[drawTarget]();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      text.push(performance.now() - t0);
    }
    // The 2D rasterisation alone.
    const raster = textTexture({
      width,
      height,
      family: FAMILY,
      weight: 700,
      size: 96,
      x: 160,
      y: height - 300,
    });
    const rasterOnly: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      raster.rasterize(`Guest Number ${i}`);
      rasterOnly.push(performance.now() - t0);
    }
    shader.canvas.remove();
    shader.dispose();
    return {
      draw: stats(draw),
      drawWithText: stats(text),
      rasterOnly: stats(rasterOnly),
    };
  },
  /** The floor: a shader that samples one texture, `n` draws. */
  async baseCost(width: number, height: number, n: number) {
    await loadFont();
    const shader = createGlslShader({
      width,
      height,
      fragment: `uniform sampler2D nameTex;
uniform float glow;
void main() { fragColor = texture(nameTex, uv) * glow; }`,
      uniforms: { glow: 1 },
      textures: {
        nameTex: {
          source: 'Alexandra Johnson',
          texture: textTexture({
            width,
            height,
            family: FAMILY,
            weight: 700,
            size: 96,
          }),
        },
      },
    });
    await shader.load();
    const gl = shader.canvas.getContext('webgl2')!;
    shader[drawTarget]();
    gl.finish();
    const draw: number[] = [];
    for (let i = 0; i < n; i++) {
      shader.glow = (i % 10) / 10;
      const t0 = performance.now();
      shader[drawTarget]();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      draw.push(performance.now() - t0);
    }
    shader.dispose();
    return stats(draw);
  },
  /** Hashes before a context loss and after its restore. */
  async loseAndRestore() {
    const { shader } = await make(960, 540);
    const program = createProgram();
    program.place(anim(shader), { at: 0 });
    program.write(1000);
    const before = hash(shader.canvas);
    const gl = shader.canvas.getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_lose_context')!;
    const lost = new Promise((r) =>
      shader.canvas.addEventListener('webglcontextlost', r, { once: true })
    );
    ext.loseContext();
    await lost;
    // A write while lost throws the lost context's failure, a draw error.
    let lostWrite = '';
    try {
      program.write(1100);
    } catch (e) {
      lostWrite = `${(e as tempo.TempoError).code}:${(e as Error).cause === shader.failure}`;
    }
    const restored = new Promise((r) =>
      shader.canvas.addEventListener('webglcontextrestored', r, { once: true })
    );
    // Chromium ignores a restore asked for in the task that lost it.
    await new Promise((r) => setTimeout(r, 50));
    ext.restoreContext();
    await restored;
    const after = hash(shader.canvas);
    // The frame at 1100 drawn on a fresh shader, to compare.
    const fresh = await make(960, 540);
    const p2: Program = createProgram();
    p2.place(anim(fresh.shader), { at: 0 });
    p2.write(1100);
    const expected = hash(fresh.canvas);
    for (const s of [shader, fresh.shader]) {
      s.canvas.remove();
      s.dispose();
    }
    return {
      before,
      after,
      expected,
      lostWrite,
      restored: shader.stats.restored,
    };
  },
};

Object.assign(window, {
  lab,
  T: {
    tempo,
    shader: shaderModule,
    textures,
    hash,
    ManualClock,
    stats,
    interUrl,
  },
  ready: true,
});
