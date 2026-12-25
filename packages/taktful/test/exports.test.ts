import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { TrialStyle } from '../src/index.ts';

// taktful holds no code: each entry is the values of the entries it
// re-exports, the same bindings. ES modules drop a name two `export *`
// lines both give (with different bindings) without an error, and tsc only
// reports it as TS2308, so this checks the values at run time too.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface PackageJson {
  name: string;
  sideEffects?: unknown;
  exports: Record<string, string>;
  dependencies?: Record<string, string>;
}

const readJson = (file: string) =>
  JSON.parse(readFileSync(file, 'utf8')) as PackageJson;
const own = readJson(join(root, 'package.json'));

/** Per taktful entry, the scoped entries whose values it re-exports. */
const sources: Record<string, string[]> = {
  '.': [
    '@taktful/core',
    '@taktful/tempo-adapter',
    '@taktful/tempo',
    '@taktful/tempo/media',
  ],
  './plan': ['@taktful/core/plan'],
  './schema': ['@taktful/schema'],
  './split': ['@taktful/tempo/split'],
  './shader': ['@taktful/tempo/shader'],
  './path': ['@taktful/tempo/path'],
  './text': ['@taktful/tempo/text'],
  './motion': ['@taktful/tempo/motion'],
  './ease': ['@taktful/tempo/ease'],
  './vite': ['@taktful/vite'],
  './testing': ['@taktful/vite/testing'],
  './conformance': ['@taktful/vite/conformance'],
  './soak': ['@taktful/vite/soak'],
};

/**
 * `@taktful/vite`'s public values: its entry also exports helpers for its
 * own tests, which `taktful/vite` leaves out.
 */
const vitePublic = ['default', 'taktful'];

type Module = Record<string, unknown>;

describe('every entry re-exports the values of its sources', () => {
  it.each(Object.keys(sources))('%s', async (entry) => {
    const file = own.exports[entry];
    expect(file, `package.json has no exports["${entry}"]`).toBeDefined();
    const front = (await import(join(root, file!))) as Module;
    const expected = new Map<string, unknown>();
    for (const specifier of sources[entry]!) {
      const source = (await import(specifier)) as Module;
      const names = entry === './vite' ? vitePublic : Object.keys(source);
      for (const name of names) {
        expect(name in source, `${specifier} has no ${name}`).toBe(true);
        expected.set(name, source[name]);
      }
    }
    expect(Object.keys(front).sort()).toEqual([...expected.keys()].sort());
    for (const [name, value] of expected) {
      expect(front[name], `${entry}: ${name}`).toBe(value);
    }
    if (entry === '.') {
      // core 36 + tempo-adapter 5 + tempo 44 + tempo/media 2
      expect(Object.keys(front)).toHaveLength(87);
    }
  });
});

it('has no side effects and depends on the scoped packages at its own version', () => {
  expect(own.sideEffects).toBe(false);
  const scoped = Object.entries(own.dependencies ?? {}).filter(([name]) =>
    name.startsWith('@taktful/')
  );
  expect(scoped.map(([name]) => name).sort()).toEqual([
    '@taktful/core',
    '@taktful/schema',
    '@taktful/tempo',
    '@taktful/tempo-adapter',
    '@taktful/vite',
  ]);
  for (const [name, range] of scoped) {
    expect(range, name).toBe('workspace:*');
  }
});

/**
 * The scoped entries taktful does not mirror (docs/pages/packages.html,
 * "Not for graphic authors"): adapter authors' API and the plugin's own.
 */
const scopedOnly = [
  '@taktful/core/animator',
  '@taktful/core/check',
  '@taktful/schema/validate',
  '@taktful/schema/spec-revision',
  '@taktful/vite/renderer',
];

/**
 * A scoped entry's flat name in taktful, or undefined where there is no
 * rule. The mapping is total: a new entry with no rule must be mirrored by
 * a rule here or named in scopedOnly.
 */
function flatName(pkg: string, key: string): string | undefined {
  const sub = key.slice(2); // './x' → 'x', '.' → ''
  switch (pkg) {
    case '@taktful/core':
      return key === '.' ? '.' : key === './plan' ? './plan' : undefined;
    case '@taktful/tempo-adapter':
      return key === '.' ? '.' : undefined;
    case '@taktful/tempo':
      // A media target is part of a graphic's common case: in the root.
      return key === '.' || key === './media' ? '.' : `./${sub}`;
    case '@taktful/schema':
      return key === '.' ? './schema' : undefined;
    case '@taktful/vite':
      return key === '.' ? './vite' : `./${sub}`;
  }
  return undefined;
}

it('mirrors every entry of the scoped packages it re-exports', () => {
  const problems: string[] = [];
  /** Per flat name, the scoped entries mapped to it. */
  const mapped = new Map<string, string[]>();
  const keys: string[] = [];
  for (const pkg of [
    '@taktful/core',
    '@taktful/schema',
    '@taktful/tempo',
    '@taktful/tempo-adapter',
    '@taktful/vite',
  ]) {
    const json = readJson(join(root, 'node_modules', pkg, 'package.json'));
    expect(json.name).toBe(pkg);
    for (const key of Object.keys(json.exports)) {
      if (key === './package.json') continue;
      const scoped = key === '.' ? pkg : `${pkg}/${key.slice(2)}`;
      keys.push(scoped);
      if (scopedOnly.includes(scoped)) continue;
      const flat = flatName(pkg, key);
      if (flat === undefined) {
        problems.push(
          `${scoped} has no flat name: mirror it in taktful or add it to the scoped-only list`
        );
        continue;
      }
      mapped.set(flat, [...(mapped.get(flat) ?? []), scoped]);
    }
  }
  for (const name of scopedOnly) {
    if (!keys.includes(name)) problems.push(`${name} is not a scoped entry`);
  }
  for (const [flat, from] of mapped) {
    if (flat !== '.' && from.length > 1) {
      problems.push(`${from.join(' and ')} both map to taktful's ${flat}`);
    }
  }
  const frontKeys = Object.keys(own.exports).filter(
    (key) => key !== './package.json'
  );
  for (const flat of mapped.keys()) {
    if (!frontKeys.includes(flat)) {
      problems.push(
        `taktful has no ${flat} for ${mapped.get(flat)!.join(', ')}`
      );
    }
  }
  for (const key of frontKeys) {
    if (!mapped.has(key)) problems.push(`taktful's ${key} mirrors nothing`);
  }
  expect(problems).toEqual([]);
  expect(mapped.get('.')).toEqual([
    '@taktful/core',
    '@taktful/tempo',
    '@taktful/tempo/media',
    '@taktful/tempo-adapter',
  ]);
});

it('re-exports the types of its sources: TrialStyle, from @taktful/core', () => {
  expectTypeOf<TrialStyle>().toEqualTypeOf<
    import('@taktful/core').TrialStyle
  >();
  expectTypeOf<TrialStyle>().toEqualTypeOf<
    Readonly<Record<string, string | null>>
  >();
});
