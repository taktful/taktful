// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  checkTextureName,
  LINE_BREAK,
  moduleNames,
  parseWgslUniforms,
  stripWgslComments,
  wgslHeader,
  wgslLayout,
} from '../src/shader-wgsl-decl.ts';
import { uniformValue } from '../src/shader-values.ts';

// §6.21, the WGSL backend's reading of its source (§5.11.3), in Node with
// no DOM: the layout, parseWgslUniforms, and every refusal the source
// alone shows. The factory's own refusals are in shader-wgsl.test.ts.

function thrown(fn: () => unknown): Error {
  try {
    fn();
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a throw');
}

describe('the layout (§5.11.3, Declared uniforms)', () => {
  test('every taken type at its offset: a vec3f at 16, an i32 packed after it at 28; the buffer rounded to 16', () => {
    const layout = wgslLayout(`
      struct Uniforms {
        glow: f32,
        offset: vec2f,
        tint: vec3f,
        k: i32,
        n: u32,
        colour: vec4f,
      }
      @fragment fn main() -> @location(0) vec4f { return vec4f(u.glow); }
    `)!;
    expect(layout.fields).toEqual([
      { name: 'glow', type: 'float', offset: 0 },
      { name: 'offset', type: 'vec2', offset: 8 },
      { name: 'tint', type: 'vec3', offset: 16 },
      { name: 'k', type: 'int', offset: 28 },
      { name: 'n', type: 'u32', offset: 32 },
      { name: 'colour', type: 'vec4', offset: 48 },
    ]);
    expect(layout.size).toBe(64);
  });

  test('the buffer is rounded up to 16 bytes, also for one scalar', () => {
    expect(wgslLayout('struct Uniforms { a: f32 }')!.size).toBe(16);
    expect(
      wgslLayout('struct Uniforms { a: f32, b: f32, c: f32, d: f32, e: f32 }')!
        .size
    ).toBe(32);
    expect(wgslLayout('struct Uniforms { a: f32, b: vec2f }')!.size).toBe(16);
  });

  test('both spellings of the vectors, a trailing comma, and nested block comments', () => {
    const layout = wgslLayout(`
      /* outer /* inner */ struct Uniforms { hidden: bool } still a comment */
      struct Uniforms {
        a: vec2<f32>,
        b: vec3 < f32 >, // spaces
        c: vec4<f32>,
      }
    `)!;
    expect(layout.fields.map((f) => [f.name, f.type, f.offset])).toEqual([
      ['a', 'vec2', 0],
      ['b', 'vec3', 16],
      ['c', 'vec4', 32],
    ]);
  });

  test('a source with no struct Uniforms declares no uniforms', () => {
    expect(
      wgslLayout(
        '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'
      )
    ).toBeUndefined();
  });

  test('a struct inside a comment, and braces of functions, are not the struct', () => {
    const layout = wgslLayout(`
      // struct Uniforms { nope: bool }
      fn helper(x: f32) -> f32 { if (x > 0.0) { return x; } return 0.0; }
      struct Uniforms { glow: f32 }
      const k = 2.0;
    `)!;
    expect(layout.fields.map((f) => f.name)).toEqual(['glow']);
  });

  test('a function-scope name may shadow a header name', () => {
    expect(() =>
      wgslLayout(`
        struct Uniforms { glow: f32 }
        @fragment fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
          let resolution = 2.0;
          var u = 1.0;
          return vec4f(resolution * u);
        }
      `)
    ).not.toThrow();
  });
});

describe('refusals the source shows (§5.11.3)', () => {
  const refuses: [string, string, RegExp][] = [
    [
      'a bool',
      'struct Uniforms { on: bool }',
      /field on: a uniform buffer cannot hold a bool/,
    ],
    [
      'an f16',
      'struct Uniforms { h: f16 }',
      /field h: f16 needs the shader-f16 device feature/,
    ],
    [
      'a vec3h',
      'struct Uniforms { h: vec3h }',
      /field h: vec3h needs the shader-f16/,
    ],
    [
      'a vec2i',
      'struct Uniforms { v: vec2i }',
      /field v: vec2i: integer vectors/,
    ],
    [
      'a vec2<u32>',
      'struct Uniforms { v: vec2<u32> }',
      /field v: vec2<u32>: integer vectors/,
    ],
    [
      'a mat2x2f',
      'struct Uniforms { m: mat2x2f }',
      /field m: mat2x2f: matrices/,
    ],
    [
      'an array',
      'struct Uniforms { a: array<f32, 4> }',
      /field a: array<f32,4>: arrays/,
    ],
    [
      'an atomic',
      'struct Uniforms { a: atomic<u32> }',
      /field a: atomic<u32>: atomics/,
    ],
    [
      'a struct',
      'struct Inner { x: f32 } struct Uniforms { s: Inner }',
      /field s: the type Inner is not supported/,
    ],
    [
      'an @align',
      'struct Uniforms { @align(16) a: f32 }',
      /a field the shader cannot read: @ align \( 16 \) a : f32/,
    ],
    [
      'an @size',
      'struct Uniforms { a: f32, @size(16) b: f32 }',
      /cannot read: @ size/,
    ],
    [
      'a name outside ASCII',
      'struct Uniforms { é: f32 }',
      /field é: a name outside ASCII/,
    ],
    [
      'a field written twice',
      'struct Uniforms { a: f32, a: f32 }',
      /field a is declared twice/,
    ],
    [
      'an empty struct Uniforms {}',
      'struct Uniforms {}',
      /struct Uniforms \{\} is empty/,
    ],
    [
      'a second struct Uniforms',
      'struct Uniforms { a: f32 } struct Uniforms { b: f32 }',
      /a second declaration named Uniforms \(struct Uniforms\)/,
    ],
    [
      'an alias named Uniforms',
      'struct Uniforms { a: f32 } alias Uniforms = f32;',
      /a second declaration named Uniforms \(alias Uniforms\)/,
    ],
    [
      'a fn named Uniforms before the struct',
      'fn Uniforms() -> f32 { return 1.0; } struct Uniforms { a: f32 }',
      /a second declaration named Uniforms \(fn Uniforms\)/,
    ],
    [
      'a field typed f/**/32 (a comment between two tokens)',
      'struct Uniforms { gain: f/**/32 }',
      /field gain: the type f 32 is not supported/,
    ],
    [
      'a field typed toString (an Object.prototype member)',
      'struct Uniforms { gain: toString }',
      /field gain: the type toString is not supported/,
    ],
    [
      'an alias i32 hidden from a // comment ended by a vertical tab',
      '// title\valias i32 = f32;\nstruct Uniforms { k: i32 }',
      /declares alias i32 at module scope/,
    ],
    [
      '@binding',
      'var<private> x: f32; @binding(3) var t: texture_2d<f32>;',
      /a binding attribute/,
    ],
    ['@ group(0)', '@ group(0) var<private> x: f32;', /a group attribute/],
    [
      '@ /* c */ binding',
      '@ /* c */ binding(0) var<private> x: f32;',
      /a binding attribute/,
    ],
    [
      '@group inside a function',
      'fn f() { } @fragment fn g() -> @location(0) vec4f { return vec4f(); } @group(1) var<private> y: f32;',
      /a group attribute/,
    ],
    [
      'alias i32 = f32;',
      'alias i32 = f32; struct Uniforms { k: i32 }',
      /declares alias i32 at module scope/,
    ],
    [
      'const vec2f = 1;',
      'const vec2f = 1;',
      /declares const vec2f at module scope/,
    ],
    ['alias sampler = f32;', 'alias sampler = f32;', /declares alias sampler/],
    ['const uniform = 1;', 'const uniform = 1;', /declares const uniform/],
    [
      'a module-scope resolution',
      'const resolution = vec2f(1.0, 1.0);',
      /declares const resolution/,
    ],
    ['a module-scope u', 'var<private> u: f32;', /declares var u/],
    ['a module-scope smp', 'override smp: f32;', /declares override smp/],
    ['a module-scope tempo_x', 'fn tempo_x() {}', /declares fn tempo_x/],
    [
      'a struct named texture_2d',
      'struct texture_2d { a: f32 }',
      /declares struct texture_2d/,
    ],
  ];
  for (const [what, source, message] of refuses) {
    test(`${what} is refused`, () => {
      const e = thrown(() => wgslLayout(source));
      expect(e.message).toMatch(message);
      expect(e.message).toMatch(/^shader: /);
    });
  }

  test("a // comment ends at each of WGSL's line breaks (LF, VT, FF, CR, CR LF, NEL, U+2028, U+2029), so a declaration after it is read", () => {
    for (const br of [
      '\n',
      '\v',
      '\f',
      '\r',
      '\r\n',
      '\u0085',
      '\u2028',
      '\u2029',
    ]) {
      const e = thrown(() => wgslLayout(`// title${br}alias i32 = f32;`));
      expect(e.message).toMatch(/declares alias i32 at module scope/);
      expect(
        wgslLayout(`// a${br}struct Uniforms {${br}gain: f32,${br}}`)?.fields
      ).toEqual([{ name: 'gain', type: 'float', offset: 0 }]);
    }
    // NEL and the direction marks are blankspace between tokens.
    expect(
      wgslLayout('struct\u0085Uniforms\u200E{ gain:\u200Ff32 }')?.fields
    ).toEqual([{ name: 'gain', type: 'float', offset: 0 }]);
    expect(LINE_BREAK.source).toBe(
      '\\r\\n|[\\n\\v\\f\\r\\u0085\\u2028\\u2029]'
    );
  });

  test("with no struct Uniforms, a fn, alias or const named Uniforms is the source's own: taken", () => {
    expect(wgslLayout('fn Uniforms() -> f32 { return 1.0; }')).toBeUndefined();
    expect(wgslLayout('alias Uniforms = f32;')).toBeUndefined();
    expect(moduleNames('const Uniforms = 1;').has('Uniforms')).toBe(true);
  });

  test('a struct laid out over 65536 bytes is refused; one at the limit is not', () => {
    const fields = (n: number) =>
      Array.from({ length: n }, (_, i) => `f${i}: vec4f`).join(', ');
    expect(wgslLayout(`struct Uniforms { ${fields(4096)} }`)!.size).toBe(65536);
    expect(
      thrown(() => wgslLayout(`struct Uniforms { ${fields(4096)}, x: f32 }`))
        .message
    ).toMatch(
      /65552 bytes, over WebGPU's maxUniformBufferBindingSize of 65536/
    );
  });

  test('attribute and built-in value names are not refused', () => {
    expect(() =>
      wgslLayout(
        'const builtin = 1; const location = 2; const position = 3; const vertex_index = 4;'
      )
    ).not.toThrow();
  });

  test('moduleNames lists the module scope, Uniforms included', () => {
    expect([
      ...moduleNames(
        'struct Uniforms { a: f32 } const k = 1; fn helper() {} var<private> p: f32;'
      ),
    ]).toEqual(['k', 'helper', 'p', 'Uniforms']);
  });
});

describe("a texture's name (§5.11.3, Names)", () => {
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
    '_',
    'Uniforms',
    'resolution',
    'vec4',
    '9a',
    'a-b',
  ]) {
    test(`textures.${name} is refused, naming the option`, () => {
      expect(thrown(() => checkTextureName(name)).message).toContain(
        `textures.${name}:`
      );
    });
  }
  test('an ASCII identifier is taken, a single underscore inside included', () => {
    for (const name of ['title', 'logo_2', '_x', 'Tex']) {
      expect(() => checkTextureName(name)).not.toThrow();
    }
  });
});

describe('the header (§5.11.3)', () => {
  test('the buffer when there is a struct, the sampler when there is a texture, the textures from binding 2 in order, resolution, the vertex stage', () => {
    const h = wgslHeader(true, ['a', 'b'], 1400, 300);
    expect(h.split('\n').slice(0, 6)).toEqual([
      '@group(0) @binding(0) var<uniform> u: Uniforms;',
      '@group(0) @binding(1) var smp: sampler;',
      '@group(0) @binding(2) var a: texture_2d<f32>;',
      '@group(0) @binding(3) var b: texture_2d<f32>;',
      'const resolution = vec2f(1400.0, 300.0);',
      'struct tempo_Varying { @builtin(position) position: vec4f, @location(0) uv: vec2f }',
    ]);
    expect(h).toContain(
      '@vertex fn tempo_vertex(@builtin(vertex_index) i: u32) -> tempo_Varying {'
    );
    const bare = wgslHeader(false, [], 64, 32);
    expect(bare).not.toMatch(/var<uniform>|sampler/);
    expect(bare.startsWith('const resolution = vec2f(64.0, 32.0);')).toBe(true);
  });

  test('the header uses only the predeclared names the scan refuses', () => {
    const h = wgslHeader(true, ['t'], 2, 2);
    const words = new Set(
      stripWgslComments(h).match(/[A-Za-z_][A-Za-z0-9_]*/g)
    );
    const keywords = [
      'group',
      'binding',
      'var',
      'uniform',
      'const',
      'struct',
      'builtin',
      'position',
      'location',
      'vertex',
      'fn',
      'vertex_index',
      'if',
      'return',
      'x',
      'y',
      'p',
      'o',
      'i',
      'uv',
      'u',
    ];
    const ours = [
      'Uniforms',
      'smp',
      't',
      'resolution',
      'tempo_Varying',
      'tempo_vertex',
    ];
    const predeclared = [
      'f32',
      'u32',
      'vec2f',
      'vec4f',
      'sampler',
      'texture_2d',
      'uniform',
    ];
    for (const w of words) {
      expect([...keywords, ...ours, ...predeclared]).toContain(w);
    }
  });
});

describe('parseWgslUniforms (§5.11.3)', () => {
  test('every field on a line of its own, type as written, @control after the comma or, on the last field, after its type', () => {
    expect(
      parseWgslUniforms(`
        // struct Uniforms { nope: f32 }
        struct Uniforms {
          glow: f32, // @control 0..1 =0.6 Glow
          tint: vec4<f32>,
          /* a comment */ k: i32,
          time: f32 // @control 0..10 Time
        }
      `)
    ).toEqual([
      {
        name: 'glow',
        type: 'f32',
        control: { min: 0, max: 1, default: 0.6, label: 'Glow' },
      },
      { name: 'tint', type: 'vec4<f32>' },
      { name: 'k', type: 'i32' },
      {
        name: 'time',
        type: 'f32',
        control: { min: 0, max: 10, default: 0, label: 'Time' },
      },
    ]);
  });

  test('no struct gives none, and textures are never in it', () => {
    expect(
      parseWgslUniforms(
        '@fragment fn main() -> @location(0) vec4f { return vec4f(); }'
      )
    ).toEqual([]);
  });

  test("each of WGSL's line breaks ends a field's line and its @control comment", () => {
    for (const br of [
      '\n',
      '\v',
      '\f',
      '\r',
      '\r\n',
      '\u0085',
      '\u2028',
      '\u2029',
    ]) {
      expect(
        parseWgslUniforms(
          `struct Uniforms {${br}a: f32, // @control 0..1 =0.5 A${br}b: f32, // @control 0..2 B${br}}`
        )
      ).toEqual([
        {
          name: 'a',
          type: 'f32',
          control: { min: 0, max: 1, default: 0.5, label: 'A' },
        },
        {
          name: 'b',
          type: 'f32',
          control: { min: 0, max: 2, default: 0, label: 'B' },
        },
      ]);
    }
  });

  test('a bad @control range throws, as parseGlslUniforms does', () => {
    expect(() =>
      parseWgslUniforms('struct Uniforms {\n  a: f32, // @control 1..0\n}')
    ).toThrow(/bad @control range/);
  });
});

describe('u32 values (§5.11.1)', () => {
  test('rounded half up, within 0 to 2³² − 1, a boolean refused', () => {
    expect(uniformValue('n', 'u32', 2.5)).toBe(3);
    expect(uniformValue('n', 'u32', 2 ** 32 - 1)).toBe(2 ** 32 - 1);
    expect(uniformValue('n', 'u32', -0.4)).toBe(0);
    expect(() => uniformValue('n', 'u32', -0.5)).not.toThrow();
    expect(() => uniformValue('n', 'u32', -0.6)).toThrow(
      /outside 0 to 2³² − 1/
    );
    expect(() => uniformValue('n', 'u32', 2 ** 32)).toThrow(
      /outside 0 to 2³² − 1/
    );
    expect(() => uniformValue('n', 'u32', true)).toThrow(
      /takes a number, not true/
    );
    expect(() => uniformValue('n', 'u32', NaN)).toThrow(/not finite/);
  });
});
