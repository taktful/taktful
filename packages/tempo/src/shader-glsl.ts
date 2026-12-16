import { shownValue, TempoError, thrownMessage } from './errors.ts';
import type { GlslShaderOptions, Shader } from './shader.ts';
import {
  buildError,
  ShaderImpl,
  type BackendKind,
  type BackendSetup,
  type ShaderBackend,
  type ShaderFrame,
} from './shader-core.ts';
import {
  declaredUniforms,
  hasVersionLine,
  type GlslType,
} from './shader-glsl-decl.ts';
import {
  TEXTURE_SIZE,
  type BuiltinTexture,
  type ShaderTexture,
} from './shader-textures.ts';
import type { UniformType } from './shader-values.ts';

/**
 * The GLSL backend (§5.11.2): a WebGL2 context on the canvas, a program
 * from the fragment and the fixed header, and a texture per sampler. Its
 * draws settle in the call, so `drawFailure` read after a draw is that
 * draw's verdict, and it has no `drawVerdict`. Importing this module runs
 * nothing: `getContext` is called by the factory.
 */

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 uv;
out vec4 fragColor;
uniform vec2 resolution;
`;

const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// A texture or context can throw a Proxy whose prototype cannot be read.
function isTempoError(e: unknown): boolean {
  try {
    return e instanceof TempoError;
  } catch {
    return false;
  }
}

/** The context's attributes, fixed (§5.11.2). */
function contract(preserve: boolean) {
  return {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'default',
    preserveDrawingBuffer: preserve,
  } as const;
}

const GL_ERRORS: Record<number, string> = {
  0x0500: 'INVALID_ENUM',
  0x0501: 'INVALID_VALUE',
  0x0502: 'INVALID_OPERATION',
  0x0505: 'OUT_OF_MEMORY',
  0x0506: 'INVALID_FRAMEBUFFER_OPERATION',
  0x9242: 'CONTEXT_LOST_WEBGL',
};

const glErrorName = (code: number) =>
  GL_ERRORS[code] ?? `0x${code.toString(16)}`;

/** The GL type enum each uniform type has in `getActiveUniform`. */
function glType(gl: WebGL2RenderingContext, type: GlslType): number {
  switch (type) {
    case 'float':
      return gl.FLOAT;
    case 'int':
      return gl.INT;
    case 'bool':
      return gl.BOOL;
    case 'vec2':
      return gl.FLOAT_VEC2;
    case 'vec3':
      return gl.FLOAT_VEC3;
    case 'vec4':
      return gl.FLOAT_VEC4;
    case 'sampler2D':
      return gl.SAMPLER_2D;
  }
}

interface UniformSlot {
  name: string;
  type: UniformType;
  loc: WebGLUniformLocation | null;
}

interface TextureSlot {
  name: string;
  texture: ShaderTexture;
  unit: number;
  loc: WebGLUniformLocation | null;
  gl: WebGLTexture | null;
  /** The source last uploaded, or undefined to upload again. */
  shown: string | undefined;
}

/** Whether a texture's result is one WebGL uploads with the unpack state. */
function uploadable(p: unknown): boolean {
  return (
    (typeof HTMLCanvasElement !== 'undefined' &&
      p instanceof HTMLCanvasElement) ||
    (typeof OffscreenCanvas !== 'undefined' && p instanceof OffscreenCanvas) ||
    (typeof ImageData !== 'undefined' && p instanceof ImageData)
  );
}

/** The GLSL options, once checked. */
interface GlslState {
  fragment: string;
  preserve: boolean | undefined;
}

class GlslBackend implements ShaderBackend {
  readonly #canvas: HTMLCanvasElement;
  readonly #gl: WebGL2RenderingContext;
  readonly #width: number;
  readonly #height: number;
  readonly #fragment: string;
  readonly #setup: BackendSetup;
  #maxTexture = 0;
  #program: WebGLProgram | null = null;
  #resolution: WebGLUniformLocation | null = null;
  #uniforms: UniformSlot[] = [];
  #textures: TextureSlot[] = [];
  readonly #handleContextLost = (e: Event) => {
    // Without it the browser never restores the context.
    e.preventDefault();
    this.#setup.events.lost('shader: the WebGL context was lost');
  };
  readonly #handleContextRestored = () => {
    this.#setup.events.restored();
  };

  readonly lostMessage = 'shader: the WebGL context is lost';

  constructor(
    canvas: HTMLCanvasElement,
    state: GlslState,
    setup: BackendSetup
  ) {
    const { width, height } = setup;
    this.#setup = setup;
    this.#width = width;
    this.#height = height;
    // #line 1: the driver's log numbers the author's lines.
    this.#fragment = `${HEADER}#line 1\n${state.fragment}`;
    const want = contract(state.preserve ?? true);
    const gl = canvas.getContext(
      'webgl2',
      want
    ) as WebGL2RenderingContext | null;
    if (!gl) {
      throw buildError(
        setup.given
          ? 'the canvas gives no WebGL2 context (it has another kind of context)'
          : 'the page has no WebGL2 context to give'
      );
    }
    const giveBack = () => {
      try {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // nothing more to give back
      }
    };
    if (gl.isContextLost()) {
      throw buildError('the canvas has a lost WebGL2 context');
    }
    const attrs = gl.getContextAttributes() as Record<string, unknown> | null;
    for (const [k, v] of Object.entries(want)) {
      if (!attrs || attrs[k] !== v) {
        throw buildError(
          `the canvas's WebGL2 context has ${k} ${String(attrs?.[k])}, not ${String(v)}: it was made elsewhere`
        );
      }
    }
    // Sized once accepted: a canvas refused above keeps its size, and a
    // 2D canvas its pixels.
    canvas.width = width;
    canvas.height = height;
    this.#gl = gl;
    this.#canvas = canvas;
    try {
      const g = gl as WebGL2RenderingContext & {
        drawingBufferColorSpace?: string;
        unpackColorSpace?: string;
      };
      if ('drawingBufferColorSpace' in g) g.drawingBufferColorSpace = 'srgb';
      if ('unpackColorSpace' in g) g.unpackColorSpace = 'srgb';
      const viewport = gl.getParameter(
        gl.MAX_VIEWPORT_DIMS
      ) as ArrayLike<number>;
      const renderbuffer = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
      this.#maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      if (
        width > viewport[0]! ||
        height > viewport[1]! ||
        width > renderbuffer ||
        height > renderbuffer
      ) {
        throw buildError(
          `${width}×${height} is over the context's limits (MAX_VIEWPORT_DIMS ${viewport[0]}×${viewport[1]}, MAX_RENDERBUFFER_SIZE ${renderbuffer})`
        );
      }
      for (const [n, texture] of setup.textures) {
        const size = (texture as BuiltinTexture)[TEXTURE_SIZE];
        if (
          size &&
          (size.width > this.#maxTexture || size.height > this.#maxTexture)
        ) {
          throw buildError(
            `texture ${n}: ${size.width}×${size.height} is over MAX_TEXTURE_SIZE ${this.#maxTexture}`
          );
        }
      }
      this.#build(true);
    } catch (e) {
      // It gives back whatever it made before it throws.
      this.#release();
      giveBack();
      if (isTempoError(e)) throw e;
      throw buildError(thrownMessage(e).replace(/^shader: /, ''), e);
    }
  }

  get lost(): boolean {
    return this.#gl.isContextLost();
  }

  listen(): void {
    this.#canvas.addEventListener('webglcontextlost', this.#handleContextLost);
    this.#canvas.addEventListener(
      'webglcontextrestored',
      this.#handleContextRestored
    );
  }

  rebuild(): void {
    this.#build();
  }

  /** Makes the program and the textures, all fresh. */
  #build(atCreation = false): void {
    const gl = this.#gl;
    this.#release();
    const compile = (type: number, source: string, what: string) => {
      const s = gl.createShader(type);
      if (!s) throw new Error(`shader: could not make the ${what} shader`);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        gl.deleteShader(s);
        throw new Error(`shader: the ${what} shader does not compile: ${log}`);
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX, 'vertex');
    let fs: WebGLShader;
    try {
      fs = compile(gl.FRAGMENT_SHADER, this.#fragment, 'fragment');
    } catch (e) {
      gl.deleteShader(vs);
      throw e;
    }
    const program = gl.createProgram();
    if (!program) throw new Error('shader: could not make a program');
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`shader: the program does not link: ${log}`);
    }
    this.#program = program;
    const { uniforms, textures, discrete } = this.#setup;
    if (atCreation) {
      // Every active uniform must be declared, with the driver's type.
      const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
      for (let i = 0; i < n; i++) {
        const info = gl.getActiveUniform(program, i);
        if (!info || info.name === 'resolution') continue;
        const type =
          uniforms.get(info.name) ??
          (discrete.has(info.name) ? 'sampler2D' : undefined);
        if (type === undefined) {
          throw buildError(
            `the program has an active uniform ${info.name} that the shader did not read from the fragment`
          );
        }
        if (glType(gl, type as GlslType) !== info.type) {
          throw buildError(
            `uniform ${info.name}: the driver reports another type than ${type}`
          );
        }
      }
    }
    this.#resolution = gl.getUniformLocation(program, 'resolution');
    this.#uniforms = [...uniforms].map(([name, type]) => ({
      name,
      type,
      loc: gl.getUniformLocation(program, name),
    }));
    // Every upload is forgotten (a restore).
    this.#textures = textures.map(([name, texture], unit) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return {
        name,
        texture,
        unit,
        loc: gl.getUniformLocation(program, name),
        gl: t,
        shown: undefined,
      };
    });
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    this.#readErrors();
  }

  /** Deletes the program and textures, when the context holds. */
  #release(): void {
    const gl = this.#gl;
    if (gl && !gl.isContextLost()) {
      for (const t of this.#textures) if (t.gl) gl.deleteTexture(t.gl);
      if (this.#program) gl.deleteProgram(this.#program);
    }
    for (const t of this.#textures) t.gl = null;
    this.#program = null;
  }

  /** Reads getError() until NO_ERROR (§5.11.2); returns the first flag, or 0. */
  #readErrors(): number {
    const gl = this.#gl;
    let first = 0;
    for (let i = 0; i < 64; i++) {
      const e = gl.getError();
      if (e === gl.NO_ERROR) break;
      if (!first) first = e;
    }
    return first;
  }

  /** Draws the current properties (§5.11.2, "Drawing"), or throws. */
  draw(frame: ShaderFrame): void {
    const gl = this.#gl;
    if (!this.#program) throw new Error('shader: there is no program');
    for (const slot of this.#textures) {
      const source = frame.source(slot.name);
      if (slot.shown === source) continue;
      slot.shown = undefined;
      const pixels = frame.pixels(slot.name, slot.texture, source) as {
        width: number;
        height: number;
      };
      if (!uploadable(pixels)) {
        throw new Error(
          `shader: texture ${slot.name}: rasterize() must return a canvas, an OffscreenCanvas or an ImageData (an ImageBitmap or a VideoFrame ignores the unpack state)`
        );
      }
      const { width: w, height: h } = pixels;
      if (w === 0 || h === 0) {
        throw new Error(
          `shader: texture ${slot.name}: rasterize() gave an empty ${w}×${h} texture`
        );
      }
      if (w > this.#maxTexture || h > this.#maxTexture) {
        throw new Error(
          `shader: texture ${slot.name}: ${w}×${h} is over MAX_TEXTURE_SIZE ${this.#maxTexture}`
        );
      }
      gl.activeTexture(gl.TEXTURE0 + slot.unit);
      gl.bindTexture(gl.TEXTURE_2D, slot.gl);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels as unknown as TexImageSource
      );
      const err = this.#readErrors();
      if (err) {
        throw new Error(
          `${glErrorName(err)} after uploading texture ${slot.name}`
        );
      }
      slot.shown = source;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.#width, this.#height);
    gl.useProgram(this.#program);
    if (this.#resolution) {
      gl.uniform2f(this.#resolution, this.#width, this.#height);
    }
    for (const u of this.#uniforms) {
      // Checked whether or not it is active, so a value fails the draw
      // whatever the compiler dropped.
      const v = frame.value(u.name, u.type);
      if (!u.loc) continue; // inactive: nothing is set in GL
      switch (u.type) {
        case 'float':
          gl.uniform1f(u.loc, v as number);
          break;
        case 'int':
        case 'bool':
          gl.uniform1i(u.loc, v as number);
          break;
        case 'vec2':
          gl.uniform2fv(u.loc, v as number[]);
          break;
        case 'vec3':
          gl.uniform3fv(u.loc, v as number[]);
          break;
        case 'vec4':
          gl.uniform4fv(u.loc, v as number[]);
          break;
      }
    }
    for (const slot of this.#textures) {
      gl.activeTexture(gl.TEXTURE0 + slot.unit);
      gl.bindTexture(gl.TEXTURE_2D, slot.gl);
      if (slot.loc) gl.uniform1i(slot.loc, slot.unit);
    }
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const err = this.#readErrors();
    // On a lost context the shared shader throws the loss's failure.
    if (gl.isContextLost()) throw new Error('shader: the context is lost');
    if (err) throw new Error(`${glErrorName(err)} after the draw`);
  }

  clear(): void {
    const gl = this.#gl;
    try {
      if (!gl.isContextLost()) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.#width, this.#height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.#readErrors();
      }
    } catch {
      // the failure is what counts
    }
  }

  dispose(): void {
    this.#canvas.removeEventListener(
      'webglcontextlost',
      this.#handleContextLost
    );
    this.#canvas.removeEventListener(
      'webglcontextrestored',
      this.#handleContextRestored
    );
    this.#release();
    this.#textures = [];
    try {
      // Frees its place under the browser's limit of contexts.
      if (!this.#gl.isContextLost())
        this.#gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // reports nothing
    }
  }
}

const GLSL: BackendKind<GlslState> = {
  textureType: 'sampler2D',
  options(o) {
    const fragment = o.fragment;
    if (typeof fragment !== 'string') {
      throw buildError('fragment must be GLSL ES 3.00 source');
    }
    // Only undefined is unset: null is refused, not the default (§5.11.2).
    const preserve = o.preserveDrawingBuffer;
    if (preserve !== undefined && typeof preserve !== 'boolean') {
      throw buildError(
        `preserveDrawingBuffer must be true or false, got ${shownValue(preserve)}`
      );
    }
    return { fragment, preserve };
  },
  declared({ fragment }) {
    if (hasVersionLine(fragment)) {
      throw buildError(
        'the fragment has a #version line of its own; the shader gives the header (#version 300 es and the rest)'
      );
    }
    try {
      return declaredUniforms(fragment);
    } catch (e) {
      throw buildError(thrownMessage(e).replace(/^shader: /, ''), e);
    }
  },
  attach: (canvas, state, setup) => new GlslBackend(canvas, state, setup),
};

/** A shader target drawn with WebGL2 from GLSL ES 3.00 (§5.11.2). */
export function createGlslShader<
  U extends Record<string, number | string>,
  T extends string = never,
>(options: GlslShaderOptions<U, T>): Shader<U, T> {
  return new ShaderImpl(
    options as unknown as GlslShaderOptions<
      Record<string, number | string>,
      string
    >,
    GLSL as BackendKind<unknown>
  ) as unknown as Shader<U, T>;
}
