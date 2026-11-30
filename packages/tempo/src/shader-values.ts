import { parseColor } from './color.ts';

/**
 * What every backend shares in reading its values (§5.11.1): the names a
 * uniform may not have, the check of a value against its uniform's type, and
 * the `@control` annotation. Textual and free of the DOM.
 */

/**
 * A uniform's type, by its value check (§5.11.1), named by its GLSL type;
 * `u32` is WGSL's alone.
 */
export type UniformType =
  'float' | 'int' | 'bool' | 'u32' | 'vec2' | 'vec3' | 'vec4';

/** A uniform declared in the source, with its `@control` annotation. */
export interface UniformDeclaration {
  name: string;
  type: string;
  /**
   * `// @control 0..1 =0.6 Label`: the range, and optionally a default (the
   * minimum if not given) and a label.
   */
  control?: { min: number; max: number; default: number; label?: string };
}

const CONTROL =
  /@control\s+(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)(?:\s*=\s*(-?[\d.]+))?(?:\s+(.*\S))?/;

/**
 * The `@control min..max =default Label` annotation in a declaration's
 * comment, or undefined when it has none; throws for a bad range or a
 * default out of it.
 */
export function readControl(
  name: string,
  comment: string | undefined
): UniformDeclaration['control'] {
  const c = comment && CONTROL.exec(comment);
  if (!c) return undefined;
  const min = Number(c[1]);
  const max = Number(c[2]);
  const def = c[3] === undefined ? min : Number(c[3]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(min < max)) {
    throw new Error(`shader: uniform ${name}: bad @control range`);
  }
  if (!(def >= min && def <= max)) {
    throw new Error(`shader: uniform ${name}: @control default out of range`);
  }
  const control: NonNullable<UniformDeclaration['control']> = {
    min,
    max,
    default: def,
  };
  if (c[4]) control.label = c[4];
  return control;
}

/** Names a uniform or texture may not have (§5.11). */
export const REFUSED_NAMES: ReadonlySet<string> = new Set([
  // Tween options (§4.3).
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
  // It would make the shader thenable.
  'then',
  // Object.prototype.
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  // The shader's own members and the header's uniform.
  'canvas',
  'stats',
  'failure',
  'load',
  'set',
  'dispose',
  'resolution',
]);

/** A CSS number: a point needs a digit after it. */
const CSS_NUMBER = /^[+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?$/;

/**
 * A vector's numbers, or null when the string is not exactly numbers in CSS
 * number syntax, separated by white space or by commas (one kind per
 * string).
 */
function vectorNumbers(value: string): number[] | null {
  const s = value.trim();
  if (s === '') return null;
  const parts = s.includes(',') ? s.split(/\s*,\s*/) : s.split(/\s+/);
  const out: number[] = [];
  for (const p of parts) {
    if (!CSS_NUMBER.test(p)) return null;
    out.push(Number(p));
  }
  return out;
}

const SIZES = { vec2: 2, vec3: 3, vec4: 4 } as const;

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;
const U32_MAX = 2 ** 32 - 1;

/** Rounds to the nearest integer, halves up (§5.11). */
export function roundHalfUp(n: number): number {
  return Math.floor(n + 0.5);
}

function describeValue(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/**
 * A uniform's value as the GPU gets it, or a throw saying why the value is
 * not one of its type (§5.11): a finite number for `float`, `int`, `bool`
 * and `u32` (an `int` within int32 and a `u32` within 0 to 2³² − 1 once
 * rounded); exactly 2, 3 or 4 numbers in a string for a vector; a CSS
 * colour for a `vec3` (opaque) or a `vec4`, its components finite, clipped
 * to [0, 1]. `describe` names a refused value in the message (the WGSL
 * backend's names an object by its type, never by its string form).
 */
export function uniformValue(
  name: string,
  type: UniformType,
  value: unknown,
  describe: (value: unknown) => string = describeValue
): number | number[] {
  if (type === 'float' || type === 'int' || type === 'bool' || type === 'u32') {
    if (typeof value !== 'number') {
      throw new Error(
        `uniform ${name} (${type}) takes a number, not ${describe(value)}`
      );
    }
    if (!Number.isFinite(value)) {
      throw new Error(`uniform ${name} (${type}): ${value} is not finite`);
    }
    if (type === 'float') {
      // A float is float32 in GLSL: a double past its range is Infinity.
      if (!Number.isFinite(Math.fround(value))) {
        throw new Error(
          `uniform ${name} (float): ${value} is outside float32's range`
        );
      }
      return value;
    }
    const r = roundHalfUp(value);
    if (type === 'bool') return r !== 0 ? 1 : 0;
    if (type === 'u32') {
      if (r < 0 || r > U32_MAX) {
        throw new Error(
          `uniform ${name} (u32): ${value} is outside 0 to 2³² − 1`
        );
      }
      return r;
    }
    if (r < INT_MIN || r > INT_MAX) {
      throw new Error(`uniform ${name} (int): ${value} is outside int32`);
    }
    return r;
  }
  const size = SIZES[type];
  if (typeof value !== 'string') {
    throw new Error(
      `uniform ${name} (${type}) takes a string of ${size} numbers${size > 2 ? ' or a CSS colour' : ''}, not ${describe(value)}`
    );
  }
  const nums = vectorNumbers(value);
  if (nums) {
    if (nums.length !== size) {
      throw new Error(
        `uniform ${name} (${type}) takes ${size} numbers, not ${nums.length}: ${describe(value)}`
      );
    }
    for (const n of nums) {
      if (!Number.isFinite(Math.fround(n))) {
        throw new Error(
          `uniform ${name} (${type}): ${describe(value)} has a number that is not finite`
        );
      }
    }
    return nums;
  }
  if (size >= 3) {
    if (/currentcolor/i.test(value) || /\bvar\s*\(/i.test(value)) {
      throw new Error(
        `uniform ${name} (${type}): ${describe(value)}: currentColor and var() have no computed style to resolve them from`
      );
    }
    const c = parseColor(value);
    if (c) {
      // hsl(1e999 …) parses to NaN, which the clip would keep.
      if (![c.r, c.g, c.b, c.alpha].every(Number.isFinite)) {
        throw new Error(
          `uniform ${name} (${type}): ${describe(value)} has a component that is not finite`
        );
      }
      const clip = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
      const alpha = clip(c.alpha);
      if (size === 3) {
        if (alpha !== 1) {
          throw new Error(
            `uniform ${name} (vec3): ${describe(value)} is translucent; a vec3 takes an opaque colour, use a vec4`
          );
        }
        return [clip(c.r), clip(c.g), clip(c.b)];
      }
      return [clip(c.r), clip(c.g), clip(c.b), alpha];
    }
  }
  throw new Error(
    `uniform ${name} (${type}) takes ${size} numbers${size > 2 ? ' or a CSS colour' : ''}, not ${describe(value)}`
  );
}
