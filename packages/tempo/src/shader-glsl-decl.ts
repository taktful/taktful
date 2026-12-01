import {
  readControl,
  type UniformDeclaration,
  type UniformType,
} from './shader-values.ts';

/**
 * The GLSL backend's reading of its fragment (§5.11.2): the declared
 * uniforms, the `#version` line and the `@control` annotations. Textual and
 * free of the DOM, so `parseGlslUniforms` runs in Node.
 */

export type GlslType = Exclude<UniformType, 'u32'> | 'sampler2D';

const SUPPORTED = new Set<string>([
  'float',
  'int',
  'bool',
  'vec2',
  'vec3',
  'vec4',
  'sampler2D',
]);

const MATRICES = /^(?:d?mat[234](?:x[234])?)$/;

/**
 * The text with comments blanked: a block comment becomes spaces (its
 * newlines kept), a line comment is kept or blanked as asked.
 */
function stripComments(source: string, keepLineComments: boolean): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    const d = source[i + 1];
    if (c === '/' && d === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (let k = i; k < stop; k++) out += source[k] === '\n' ? '\n' : ' ';
      i = stop;
      continue;
    }
    if (c === '/' && d === '/') {
      let end = source.indexOf('\n', i);
      if (end < 0) end = n;
      out += keepLineComments ? source.slice(i, end) : ' '.repeat(end - i);
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The text with preprocessor lines (and their continuations) blanked. */
function stripDirectives(source: string): string {
  const lines = source.split('\n');
  let continued = false;
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]!;
    if (continued || /^\s*#/.test(line)) {
      continued = /\\\s*$/.test(line);
      lines[k] = '';
    }
  }
  return lines.join('\n');
}

/** Whether the fragment has a `#version` line of its own. */
export function hasVersionLine(fragment: string): boolean {
  return /^\s*#\s*version\b/m.test(stripComments(fragment, false));
}

/**
 * The top-level statements of a GLSL text: split at `;` outside braces,
 * and after a brace that closes to the top level (a function body).
 */
function topLevelStatements(source: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of source) {
    if (c === '{') {
      depth++;
      cur += c;
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      cur += c;
      if (depth === 0) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    if (c === ';' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const DECLARATION =
  /^uniform\s+(?:(?:lowp|mediump|highp)\s+)?([A-Za-z_]\w*)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)$/;

/**
 * The uniforms a fragment declares (§5.11.2), by name: every `uniform`
 * statement at the top level, comments removed and preprocessor lines
 * skipped, with an optional precision qualifier, one type and one or more
 * names. Throws for a statement it cannot read, an array, a struct, a
 * matrix, a block, an unsupported type, and one name declared with two
 * types.
 */
export function declaredUniforms(fragment: string): Map<string, GlslType> {
  const text = stripDirectives(stripComments(fragment, false));
  const out = new Map<string, GlslType>();
  for (const raw of topLevelStatements(text)) {
    const s = raw.trim().replace(/\s+/g, ' ');
    if (!/\buniform\b/.test(s)) continue;
    const short = s.length > 80 ? `${s.slice(0, 77)}...` : s;
    if (s.includes('{')) {
      throw new Error(
        `shader: "${short}": a uniform block or struct is not supported`
      );
    }
    if (s.includes('[')) {
      throw new Error(`shader: "${short}": a uniform array is not supported`);
    }
    const m = DECLARATION.exec(s);
    if (!m) {
      throw new Error(
        `shader: "${short}": a uniform declaration the shader cannot read (a layout qualifier, a macro, or another form)`
      );
    }
    const type = m[1]!;
    if (MATRICES.test(type)) {
      throw new Error(`shader: "${short}": a matrix uniform is not supported`);
    }
    if (!SUPPORTED.has(type)) {
      throw new Error(
        `shader: "${short}": the type ${type} is not supported; use float, int, bool, vec2, vec3, vec4 or sampler2D`
      );
    }
    for (const name of m[2]!.split(',').map((x) => x.trim())) {
      const had = out.get(name);
      if (had !== undefined && had !== type) {
        throw new Error(
          `shader: uniform ${name} is declared as ${had} and as ${type}`
        );
      }
      out.set(name, type as GlslType);
    }
  }
  return out;
}

const UNIFORM_LINE =
  /^[ \t]*uniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+(\w+)\s*;[ \t]*(?:\/\/(.*))?$/gm;

/**
 * The `// @control min..max =default Label` annotations of a GLSL source, for a
 * graphic's data fields (docs/pages/shader.html, "Declared uniforms"): lines of
 * the form `uniform <type> <name>; // @control 0..1 =0.6 Glow`. Textual: a
 * declaration in a block comment or after `//` is not counted; one inside
 * `#if 0` is. A declaration it cannot read has no entry; that never changes
 * what the shader accepts, which reads its declarations itself.
 */
export function parseGlslUniforms(source: string): UniformDeclaration[] {
  const out: UniformDeclaration[] = [];
  for (const m of stripComments(source, true).matchAll(UNIFORM_LINE)) {
    const d: UniformDeclaration = { name: m[2]!, type: m[1]! };
    const control = readControl(d.name, m[3]);
    if (control) d.control = control;
    out.push(d);
  }
  return out;
}
