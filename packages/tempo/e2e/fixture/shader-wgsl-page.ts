// The WGSL backend's page (§6.21, the headless shell): the library from
// source, and helpers that read a canvas's pixels through toDataURL(), the
// one read §5.11.3 promises. shader-wgsl.spec.ts drives it through
// `window.W`. A test that patches a WebGPU prototype does so before it
// makes the shader, which takes its platform functions then.
import interUrl from '../../../../examples/news/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import * as tempo from '../../src/index.ts';
import * as shader from '../../src/shader.ts';

const FAMILY = 'WGSL Page Inter';

async function loadFont(): Promise<void> {
  if ([...document.fonts].some((f) => f.family === FAMILY)) return;
  const face = new FontFace(FAMILY, `url("${interUrl}")`, {
    weight: '100 900',
  });
  document.fonts.add(face);
  await face.load();
}

/** A canvas's pixels, read through toDataURL() and a 2D canvas. */
async function pixels(canvas: HTMLCanvasElement): Promise<number[]> {
  const img = new Image();
  img.src = canvas.toDataURL();
  await img.decode();
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(img, 0, 0);
  return [...x.getImageData(0, 0, c.width, c.height).data];
}

/** One pixel, as `r,g,b,a`. */
async function pixel(canvas: HTMLCanvasElement, i = 0): Promise<string> {
  const p = await pixels(canvas);
  return p.slice(4 * i, 4 * i + 4).join(',');
}

/** A short hash of a canvas's toDataURL(). */
async function hash(canvas: HTMLCanvasElement): Promise<string> {
  const bytes = new TextEncoder().encode(canvas.toDataURL());
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** An ImageData of the given pixels, premultiplied as written. */
function image(width: number, height: number, px: number[]): ImageData {
  return new ImageData(new Uint8ClampedArray(px), width, height);
}

/** A 2D canvas filled with one colour. */
function solid(width: number, height: number, css: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const x = c.getContext('2d')!;
  x.fillStyle = css;
  x.fillRect(0, 0, width, height);
  return c;
}

const VERDICT = Symbol.for('tempo.drawVerdict');
const verdict = (target: object): Promise<tempo.TempoError | undefined> =>
  (target as Record<symbol, () => Promise<tempo.TempoError | undefined>>)[
    VERDICT
  ]!();

/** A clock the test moves: frames run when `tick(t)` is called. */
class ManualClock implements tempo.Clock {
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

/** A task boundary. */
const task = () => new Promise((r) => setTimeout(r, 0));

/** Devices the shaders get, kept by a patch made before the factory. */
const devices: GPUDevice[] = [];
function keepDevices(): void {
  const proto = GPUAdapter.prototype as unknown as {
    requestDevice: (...a: unknown[]) => Promise<GPUDevice>;
  };
  const orig = proto.requestDevice;
  if ((orig as { kept?: true }).kept) return;
  const patched = async function (this: GPUAdapter, ...a: unknown[]) {
    const d = await orig.apply(this, a);
    devices.push(d);
    return d;
  };
  (patched as { kept?: true }).kept = true;
  proto.requestDevice = patched;
}

declare global {
  interface Window {
    W: typeof W;
    ready: boolean;
  }
}

/** A fragment that shows its texture `tex`, stretched over the canvas. */
const SHOW = `@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return textureSampleLevel(tex, smp, uv, 0.0);
}`;

/** A fragment with two textures, a on the left half and b on the right. */
const SHOW2 = `@fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  if (uv.x < 0.5) { return textureSampleLevel(a, smp, vec2f(uv.x * 2.0, uv.y), 0.0); }
  return textureSampleLevel(b, smp, vec2f(uv.x * 2.0 - 1.0, uv.y), 0.0);
}`;

const W = {
  SHOW,
  SHOW2,
  tempo,
  shader,
  FAMILY,
  loadFont,
  pixels,
  pixel,
  hash,
  image,
  solid,
  verdict,
  task,
  devices,
  keepDevices,
  ManualClock,
  stage: document.getElementById('stage')!,
};

window.W = W;
window.ready = true;
