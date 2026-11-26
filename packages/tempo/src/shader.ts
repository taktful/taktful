import type { Animation } from './anim.ts';
import { ownCopy, TempoError } from './errors.ts';
import type {
  AcceptsValue,
  DiscreteProps,
  drawVerdict,
  DrawTarget,
} from './keys.ts';
import type { ShaderTexture } from './shader-textures.ts';
import { fromTo } from './tween.ts';

/**
 * Experimental: a fragment shader as a tempo target
 * (`@taktful/tempo/shader`, §5.11).
 *
 * A shader is a plain object whose own properties are its uniforms and
 * texture sources, so tempo binds, captures, interpolates and restores them
 * as any plain object's (§5.3.1). It draws itself after each write that
 * changed it (`drawTarget`), names its texture sources discrete
 * (`discreteProps`), checks its values at bind (`acceptsValue`) and says
 * when its canvas is not a draw of its current properties (`drawFailure`).
 * Importing this module touches no DOM, so `parseGlslUniforms` and
 * `parseWgslUniforms` run in Node, and no backend runs anything at import:
 * one a graphic does not use is left out of its bundle (SHADER.md, "The
 * bundle, measured").
 */

export { createGlslShader } from './shader-glsl.ts';
export { createWgslShader } from './shader-wgsl.ts';
export { parseGlslUniforms } from './shader-glsl-decl.ts';
export { parseWgslUniforms } from './shader-wgsl-decl.ts';
export type { UniformDeclaration } from './shader-values.ts';
export {
  imageTexture,
  pathTexture,
  svgTexture,
  textMaskTexture,
  textTexture,
  type FontOptions,
  type PathTextureOptions,
  type ShaderTexture,
  type TextMaskOptions,
  type TextTextureOptions,
} from './shader-textures.ts';

/** The options every factory takes (§5.11.1). */
export interface ShaderOptions<
  U extends Record<string, number | string>,
  T extends string,
> {
  /** The drawing buffer in px, fixed (§5.11). */
  width: number;
  height: number;
  /** Default: a new canvas. One given must have no context yet (§5.11). */
  canvas?: HTMLCanvasElement;
  /** Every non-texture uniform the source declares, and no other (§5.11). */
  uniforms?: U;
  textures?: Record<T, { texture: ShaderTexture; source: string }>;
  /** Every loss of the context; default: a console warning. */
  onLost?(): void;
  onRestored?(): void;
  /**
   * Draw errors no caller gets: set()'s draw, a restore's, creation's,
   * called after the failure is recorded. Default: reportError. A throw in
   * any of the three callbacks goes to reportError.
   */
  onError?(error: TempoError): void;
}

/** The GLSL backend's options (§5.11.2). */
export interface GlslShaderOptions<
  U extends Record<string, number | string>,
  T extends string,
> extends ShaderOptions<U, T> {
  /**
   * GLSL ES 3.00, with no `#version` line of its own (a build error). It
   * gets this header: `#version 300 es`, `precision highp float;`,
   * `precision highp int;`, `precision highp sampler2D;`, `in vec2 uv;`
   * (0,0 top left), `out vec4 fragColor;` (premultiplied),
   * `uniform vec2 resolution;` (px), then `#line 1`, so a compile log
   * numbers the fragment's own lines.
   */
  fragment: string;
  /** Default true, so a host can read the last frame (§5.11.2). */
  preserveDrawingBuffer?: boolean;
}

/** The WGSL backend's options (§5.11.3). */
export interface WgslShaderOptions<
  U extends Record<string, number | string>,
  T extends string,
> extends ShaderOptions<U, T> {
  /**
   * A WGSL module with one `@fragment` entry point, which takes
   * `@location(0) uv: vec2f` (0,0 top left), `@builtin(position)`, both or
   * neither, and returns `@location(0) vec4f`, premultiplied. Its uniforms
   * are the fields of its `struct Uniforms`, read as `u.<name>`; each
   * texture is declared by tempo under its name in `textures`, sampled
   * with `smp`; `resolution` is the drawing buffer's size in px. Tempo
   * appends those declarations and its vertex stage after a newline, so a
   * compile message's line and column are the module's own. The shader is
   * ready once `load()` has made the device and the pipeline.
   */
  fragment: string;
}

/** What a shader has done, for tests and measurement. */
export interface ShaderStats {
  /** Draws that succeeded. */
  draws: number;
  /** Draws not made because the shader was disposed. */
  skipped: number;
  /** Rasterisations, per texture. */
  rasterized: Record<string, number>;
  /** Restores after a loss. */
  restored: number;
}

export interface ShaderMembers<U, T extends string>
  extends DrawTarget, DiscreteProps, AcceptsValue {
  readonly canvas: HTMLCanvasElement;
  /** The outstanding failure ('draw', with `cause`), or undefined (§5.11). */
  readonly failure: TempoError | undefined;
  /**
   * Loads the current sources, or the ones given, and rasterises those
   * ahead. When creation could not draw, the call after which every
   * current source is loaded draws, and rejects when that draw fails. One
   * that fails to load a source rejects with that error once every source
   * given has settled, after that draw (whose error then goes to onError).
   */
  load(sources?: Partial<Record<T, string>>): Promise<void>;
  /**
   * Checks every value ('bind' on a refusal, nothing assigned), then
   * assigns all and draws; the draw error goes to onError (§5.11).
   */
  set(values: Partial<U & Record<T, string>>): void;
  /** Gives back what the shader holds on the GPU, silently (§5.11). */
  dispose(): void;
  /** Draws, skipped draws, rasterisations per texture, restores: for tests. */
  readonly stats: Readonly<ShaderStats>;
}

export type Shader<
  U extends Record<string, number | string> = Record<string, number | string>,
  T extends string = string,
> = U & Record<T, string> & ShaderMembers<U, T>;

/** The verdict method a WGSL shader and its canvas have (§5.3.1). */
export interface HasDrawVerdict {
  [drawVerdict](): Promise<TempoError | undefined>;
}

/**
 * A WGSL shader (§5.11.3): a shader whose draws settle later, so it and
 * its canvas have `drawVerdict`, typed as present.
 */
export type WgslShader<
  U extends Record<string, number | string> = Record<string, number | string>,
  T extends string = string,
> = Shader<U, T> &
  HasDrawVerdict & {
    readonly canvas: HTMLCanvasElement & HasDrawVerdict;
  };

/**
 * `fromTo(shader, { time: 0 }, { time: duration / 1000, duration, ease:
 * 'linear' })`: the shader sees an animation's local time in seconds, never
 * the clock's (§5.11). There is no default duration.
 */
export function shaderTime(
  shader: object,
  options: { duration: number; name?: string }
): Animation {
  // Read from the options' own enumerable keys (#1).
  const o = ownCopy(options) as Partial<typeof options>;
  const duration = o.duration;
  if (
    typeof duration !== 'number' ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    throw new TempoError(
      'build',
      'shaderTime: duration must be a finite number of ms above 0; there is no default'
    );
  }
  const name = o.name ?? 'time';
  return fromTo(
    shader,
    { [name]: 0 },
    { [name]: duration / 1000, duration, ease: 'linear' }
  );
}
