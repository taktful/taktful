import {
  readControl,
  type UniformDeclaration,
  type UniformType,
} from './shader-values.ts';

/**
 * The WGSL backend's reading of its source (§5.11.3; SHADER.md, "The WGSL
 * backend", §1 and §3): the comment stripper and the token scan, the
 * fields of `struct Uniforms`, the declarations refused for the header's
 * names, the uniform buffer's layout, the header itself and the
 * `@control` annotations. Textual and free of the DOM, so
 * `parseWgslUniforms` runs in Node.
 */

/** A field of `struct Uniforms`, laid out. */
export interface WgslField {
  name: string;
  /** Its value kind (§5.11.1). */
  type: Exclude<UniformType, 'bool'>;
  /** In bytes, by WGSL's rules for the uniform address space. */
  offset: number;
}

/** The fields and the buffer's size, rounded up to 16 bytes. */
export interface WgslLayout {
  fields: WgslField[];
  size: number;
}

/** The predeclared names the header and the scan rely on (§5.11.3, Names). */
const PREDECLARED = [
  'f32',
  'i32',
  'u32',
  'vec2f',
  'vec3f',
  'vec4f',
  'vec2',
  'vec3',
  'vec4',
  'sampler',
  'texture_2d',
  'uniform',
] as const;

/** The names the header declares, besides the textures and `tempo_` ones. */
const HEADER_NAMES = ['u', 'smp', 'resolution', 'Uniforms'] as const;

/** WebGPU's default `maxUniformBufferBindingSize`, which the device has. */
export const MAX_UNIFORM_BYTES = 65536;

/**
 * Whether a module-scope name, or a texture's, is one of the header's:
 * `u`, `smp`, `resolution`, `Uniforms`, a `tempo_` name or a predeclared
 * name the header uses. A texture's own name is the caller's to add.
 */
export function isHeaderName(name: string): boolean {
  return (
    (HEADER_NAMES as readonly string[]).includes(name) ||
    (PREDECLARED as readonly string[]).includes(name) ||
    name.startsWith('tempo_')
  );
}

/**
 * WGSL's line breaks (WGSL §3.1, Blankspace and line breaks): CR LF as one,
 * and each of LF, VT, FF, CR, NEL, LINE SEPARATOR and PARAGRAPH SEPARATOR.
 * A line comment ends at any of them, and a compiler message's line
 * counts them.
 */
export const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;
const BREAK_CHARS = new Set([
  '\n',
  '\v',
  '\f',
  '\r',
  '\u0085',
  '\u2028',
  '\u2029',
]);

/**
 * The text with comments blanked, every character kept in place: a block
 * comment (WGSL's nest) becomes spaces, its line breaks kept, and a line
 * comment becomes spaces too unless `keepLineComments`. An unclosed block
 * comment runs to the end.
 */
export function stripWgslComments(
  source: string,
  keepLineComments = false
): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    const d = source[i + 1];
    if (c === '/' && d === '*') {
      let depth = 0;
      let k = i;
      while (k < n) {
        if (source[k] === '/' && source[k + 1] === '*') {
          depth++;
          out += '  ';
          k += 2;
          continue;
        }
        if (source[k] === '*' && source[k + 1] === '/') {
          depth--;
          out += '  ';
          k += 2;
          if (depth === 0) break;
          continue;
        }
        const ch = source[k]!;
        out += BREAK_CHARS.has(ch) ? ch : ' ';
        k++;
      }
      i = k;
      continue;
    }
    if (c === '/' && d === '/') {
      let end = i;
      while (end < n && !BREAK_CHARS.has(source[end]!)) end++;
      out += keepLineComments ? source.slice(i, end) : ' '.repeat(end - i);
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

interface Token {
  text: string;
  /** Its offset in the source. */
  at: number;
  ident: boolean;
}

const IDENT = /[\p{XID_Start}_]\p{XID_Continue}*/uy;
const NUMBER = /\.?[0-9][0-9A-Za-z_.]*/y;
/** WGSL's blankspace: the line breaks, space, tab, and the two direction marks. */
const SPACE = /[\t\n\v\f\r \u0085\u200E\u200F\u2028\u2029]+/y;

/**
 * The tokens of a text with comments blanked: identifiers (Unicode, as
 * WGSL takes them), numbers, `@` and single punctuation characters. WGSL
 * has no strings, so nothing else hides a token.
 */
function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  next: while (i < text.length) {
    SPACE.lastIndex = i;
    if (SPACE.test(text)) {
      i = SPACE.lastIndex;
      continue;
    }
    for (const [re, ident] of [
      [IDENT, true],
      [NUMBER, false],
    ] as const) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m) {
        out.push({ text: m[0], at: i, ident });
        i = re.lastIndex;
        continue next;
      }
    }
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    out.push({ text: ch, at: i, ident: false });
    i += ch.length;
  }
  return out;
}

const DECLARING = new Set([
  'alias',
  'struct',
  'const',
  'override',
  'var',
  'fn',
]);

/** A module-scope declaration: its keyword and its name. */
interface Declaration {
  keyword: string;
  name: string;
}

/** What the scan finds in a source. */
interface Scan {
  /** `struct Uniforms`'s body, as tokens, or undefined with none. */
  body: Token[] | undefined;
  /** The offsets of its braces, for `parseWgslUniforms`. */
  open: number;
  close: number;
  declarations: Declaration[];
}

/**
 * The scan (§5.11.3, Declared uniforms): a brace depth over the tokens;
 * at depth 0, `struct Uniforms { … }` and every declaration's name after
 * `alias`, `struct`, `const`, `override`, `var` (past its `<…>`) and `fn`.
 * Throws for a `group` or `binding` attribute anywhere, and, when there
 * is a `struct Uniforms`, for another declaration named `Uniforms`. With
 * no struct the header never names `Uniforms`, so the name is the
 * source's to use.
 */
function scan(source: string): Scan {
  const tokens = tokenize(stripWgslComments(source));
  const declarations: Declaration[] = [];
  let body: Token[] | undefined;
  let open = -1;
  let close = -1;
  let depth = 0;
  /** A declaration named Uniforms that is not the struct, the first. */
  let other: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.text === '@') {
      const next = tokens[i + 1];
      if (next && (next.text === 'group' || next.text === 'binding')) {
        throw new Error(
          `shader: the source has a ${next.text} attribute (@${next.text}); the shader makes every binding, so declare no group or binding`
        );
      }
      continue;
    }
    if (t.text === '{') {
      depth++;
      continue;
    }
    if (t.text === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0 || !t.ident || !DECLARING.has(t.text)) continue;
    let k = i + 1;
    if (t.text === 'var' && tokens[k]?.text === '<') {
      let angle = 0;
      for (; k < tokens.length; k++) {
        if (tokens[k]!.text === '<') angle++;
        else if (tokens[k]!.text === '>' && --angle === 0) {
          k++;
          break;
        }
      }
    }
    const name = tokens[k];
    if (!name?.ident) continue;
    if (name.text === 'Uniforms' && t.text !== 'struct') {
      other ??= t.text;
      declarations.push({ keyword: t.text, name: name.text });
      continue;
    }
    if (name.text === 'Uniforms') {
      if (body) {
        throw new Error(
          'shader: a second declaration named Uniforms (struct Uniforms); the source has one struct Uniforms'
        );
      }
      if (tokens[k + 1]?.text !== '{') {
        throw new Error(
          'shader: struct Uniforms has no body the shader can read'
        );
      }
      open = tokens[k + 1]!.at;
      let end = k + 2;
      let inner = 0;
      for (; end < tokens.length; end++) {
        const x = tokens[end]!.text;
        if (x === '{') inner++;
        else if (x === '}') {
          if (inner === 0) break;
          inner--;
        }
      }
      body = tokens.slice(k + 2, end);
      close = tokens[end]?.at ?? source.length;
      // The body's braces close here: the scan goes on after it.
      i = end;
      continue;
    }
    declarations.push({ keyword: t.text, name: name.text });
  }
  if (body && other) {
    throw new Error(
      `shader: a second declaration named Uniforms (${other} Uniforms); the source has one struct Uniforms`
    );
  }
  return { body, open, close, declarations };
}

/** The types taken, as their tokens written with no blankspace; read as own keys. */
const SCALAR: Readonly<Record<string, WgslField['type']>> = {
  __proto__: null,
  f32: 'float',
  i32: 'int',
  u32: 'u32',
  vec2f: 'vec2',
  vec3f: 'vec3',
  vec4f: 'vec4',
  'vec2<f32>': 'vec2',
  'vec3<f32>': 'vec3',
  'vec4<f32>': 'vec4',
} as unknown as Readonly<Record<string, WgslField['type']>>;

/**
 * A type's tokens as one text: blankspace (a comment included) kept as one
 * space between two word tokens, so `f`, a block comment, `32` is `f 32`,
 * never `f32`.
 */
function typeText(tokens: Token[]): string {
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const prev = tokens[i - 1];
    const word = (x: Token) => /^[\p{XID_Continue}.]/u.test(x.text);
    if (prev && word(prev) && word(t)) out += ' ';
    out += t.text;
  }
  return out;
}

/** Why a type is refused, for one the shader does not take. */
function refusedType(type: string): string {
  if (type === 'bool') {
    return 'a uniform buffer cannot hold a bool; use u32 or i32';
  }
  if (/^(?:f16|vec[234]h|vec[234]<f16>)$/.test(type)) {
    return `${type} needs the shader-f16 device feature, which the shader does not ask for; use f32`;
  }
  if (/^vec[234](?:[iu]|<(?:i32|u32)>)$/.test(type)) {
    return `${type}: integer vectors are not supported; use one i32 or u32 field per component`;
  }
  if (/^mat[234]x[234]/.test(type))
    return `${type}: matrices are not supported`;
  if (/^array\b/.test(type)) return `${type}: arrays are not supported`;
  if (/^atomic\b/.test(type)) return `${type}: atomics are not supported`;
  return `the type ${type} is not supported (a struct, or another type); use f32, i32, u32, vec2f, vec3f or vec4f`;
}

/** Alignment and size in bytes, by WGSL's rules for the uniform address space. */
const ALIGN: Record<WgslField['type'], [number, number]> = {
  float: [4, 4],
  int: [4, 4],
  u32: [4, 4],
  vec2: [8, 8],
  vec3: [16, 12],
  vec4: [16, 16],
};

const ASCII_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A field's tokens, as written, for a message. */
const written = (tokens: Token[]) => tokens.map((t) => t.text).join(' ');

/**
 * The fields of `struct Uniforms` (§5.11.3, Declared uniforms): `name:
 * type` separated by commas, a trailing comma allowed, with at least one
 * field; each laid out. Throws, naming the field, for one the scan cannot
 * read (an attribute, a name outside ASCII) and for a type it does not
 * take.
 */
function fieldsOf(body: Token[]): WgslLayout {
  const groups: Token[][] = [[]];
  let angle = 0;
  for (const t of body) {
    if (t.text === '<') angle++;
    else if (t.text === '>') angle = Math.max(0, angle - 1);
    if (t.text === ',' && angle === 0) groups.push([]);
    else groups.at(-1)!.push(t);
  }
  if (groups.at(-1)!.length === 0) groups.pop();
  if (groups.length === 0) {
    throw new Error(
      'shader: struct Uniforms {} is empty; give it a field, or leave the struct out'
    );
  }
  const fields: WgslField[] = [];
  let offset = 0;
  let align = 4;
  for (const g of groups) {
    const [name, colon, ...rest] = g;
    if (
      !name ||
      !name.ident ||
      colon?.text !== ':' ||
      rest.length === 0 ||
      rest.some((t) => t.text === '@')
    ) {
      throw new Error(
        `shader: struct Uniforms: a field the shader cannot read: ${written(g)} (write name: type, with no attribute such as @align or @size)`
      );
    }
    if (!ASCII_NAME.test(name.text)) {
      throw new Error(
        `shader: struct Uniforms: field ${name.text}: a name outside ASCII`
      );
    }
    if (fields.some((f) => f.name === name.text)) {
      throw new Error(
        `shader: struct Uniforms: field ${name.text} is declared twice`
      );
    }
    const type = typeText(rest);
    const kind = Object.hasOwn(SCALAR, type) ? SCALAR[type] : undefined;
    if (!kind) {
      throw new Error(
        `shader: struct Uniforms: field ${name.text}: ${refusedType(type)}`
      );
    }
    const [a, size] = ALIGN[kind];
    offset = Math.ceil(offset / a) * a;
    fields.push({ name: name.text, type: kind, offset });
    offset += size;
    align = Math.max(align, a);
  }
  const struct = Math.ceil(offset / align) * align;
  return { fields, size: Math.ceil(struct / 16) * 16 };
}

/**
 * The source's declared uniforms and their layout, or undefined for a
 * source with no `struct Uniforms`; throws for every refusal of §5.11.3's
 * Declared uniforms and Names that the source alone shows: a field, an
 * empty or second struct, a group or binding attribute, a module-scope
 * declaration named after one of the header's names, and a struct laid
 * out over 65536 bytes.
 */
export function wgslLayout(source: string): WgslLayout | undefined {
  const { body, declarations } = scan(source);
  for (const d of declarations) {
    // With no struct, the header names no Uniforms (scan()).
    if (d.name === 'Uniforms' && !body) continue;
    if (isHeaderName(d.name)) {
      throw new Error(
        `shader: the source declares ${d.keyword} ${d.name} at module scope, a name the shader's header uses (u, smp, resolution, Uniforms, tempo_ names, and f32, i32, u32, vec2f, vec3f, vec4f, vec2, vec3, vec4, sampler, texture_2d, uniform)`
      );
    }
  }
  if (!body) return undefined;
  const layout = fieldsOf(body);
  if (layout.size > MAX_UNIFORM_BYTES) {
    throw new Error(
      `shader: struct Uniforms is ${layout.size} bytes, over WebGPU's maxUniformBufferBindingSize of ${MAX_UNIFORM_BYTES}`
    );
  }
  return layout;
}

/** The module-scope names a source declares, `Uniforms` included. */
export function moduleNames(source: string): Set<string> {
  const { body, declarations } = scan(source);
  const out = new Set(declarations.map((d) => d.name));
  if (body) out.add('Uniforms');
  return out;
}

/**
 * Throws when a texture's name is one the module scope cannot take
 * (§5.11.3, Names): not an ASCII identifier, `_`, a name starting with
 * `__`, or one of the header's. The error names the option.
 */
export function checkTextureName(name: string): void {
  if (!ASCII_NAME.test(name) || name === '_' || name.startsWith('__')) {
    throw new Error(
      `shader: textures.${name}: a texture's name is an ASCII identifier ([A-Za-z_][A-Za-z0-9_]*), not _ and not starting with __`
    );
  }
  if (isHeaderName(name)) {
    throw new Error(
      `shader: textures.${name}: the name is one the shader's header uses (u, smp, resolution, Uniforms, tempo_ names, and f32, i32, u32, vec2f, vec3f, vec4f, vec2, vec3, vec4, sampler, texture_2d, uniform)`
    );
  }
}

/** A whole number of px as a WGSL float literal. */
const float = (n: number) => `${n}.0`;

/**
 * The header appended to the author's source after a newline (§5.11.3,
 * The header): the buffer when there is a struct, the sampler when there is
 * a texture, the textures from binding 2 in the order given, `resolution`,
 * and tempo's vertex stage. It uses no predeclared name outside the list
 * the scan refuses.
 */
export function wgslHeader(
  hasUniforms: boolean,
  textures: readonly string[],
  width: number,
  height: number
): string {
  const lines: string[] = [];
  if (hasUniforms) {
    lines.push('@group(0) @binding(0) var<uniform> u: Uniforms;');
  }
  if (textures.length) lines.push('@group(0) @binding(1) var smp: sampler;');
  textures.forEach((t, i) =>
    lines.push(`@group(0) @binding(${i + 2}) var ${t}: texture_2d<f32>;`)
  );
  lines.push(
    `const resolution = vec2f(${float(width)}, ${float(height)});`,
    'struct tempo_Varying { @builtin(position) position: vec4f, @location(0) uv: vec2f }',
    '@vertex fn tempo_vertex(@builtin(vertex_index) i: u32) -> tempo_Varying {',
    '  var p = vec2f(-1.0, -1.0);',
    '  if (i == 1u) { p.x = 3.0; }',
    '  if (i == 2u) { p.y = 3.0; }',
    '  var o: tempo_Varying;',
    '  o.position = vec4f(p, 0.0, 1.0);',
    '  o.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);',
    '  return o;',
    '}'
  );
  return lines.join('\n') + '\n';
}

const FIELD_LINE =
  /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*:[ \t]*([A-Za-z0-9_]+(?:[ \t]*<[ \t]*[A-Za-z0-9_]+[ \t]*>)?)[ \t]*(,)?[ \t]*(?:\/\/(.*))?$/;

/**
 * The fields of a WGSL source's `struct Uniforms` and their
 * `// @control min..max =default Label` annotations, for a graphic's data
 * fields (§5.11.3): one field to a line, the comment after the field's
 * comma or, on the last field, after its type
 * (`glow: f32, // @control 0..1 =0.6 Glow`). `type` is the type as
 * written. Textures are not in the source, so it gives none. Textual: a
 * field it cannot read has no entry; that never changes what the shader
 * accepts, which reads its declarations itself.
 */
export function parseWgslUniforms(source: string): UniformDeclaration[] {
  let found: Scan;
  try {
    found = scan(source);
  } catch {
    return [];
  }
  if (!found.body) return [];
  const text = stripWgslComments(source, true).slice(
    found.open + 1,
    found.close
  );
  const out: UniformDeclaration[] = [];
  for (const line of text.split(LINE_BREAK)) {
    const m = FIELD_LINE.exec(line);
    if (!m) continue;
    const d: UniformDeclaration = {
      name: m[1]!,
      type: m[2]!.replace(/[ \t]+/g, ''),
    };
    const control = readControl(d.name, m[4]);
    if (control) d.control = control;
    out.push(d);
  }
  return out;
}
