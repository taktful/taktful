import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chunkGroupTests,
  coreExportModules,
  findOwnModules,
  frontExportModules,
  frontTempoModules,
  sourcePath,
  tempoAdapterExportModules,
  type OwnModules,
} from '../src/index.ts';

/**
 * A module of one of taktful's packages in both shapes the plugin meets:
 * the workspace's source, `src/x.ts`, and the published package's
 * JavaScript, `dist/x.js`.
 */
const bothShapes = (path: string) => [
  path,
  path.replace(/^src\/(.+)\.ts$/, 'dist/$1.js'),
];

describe('sourcePath', () => {
  it.each([
    ['dist/plan-entry.js', 'src/plan-entry.ts'],
    ['dist/harness/main.js', 'src/harness/main.ts'],
    ['src/plan.ts', 'src/plan.ts'],
    ['dist/index.d.ts', 'dist/index.d.ts'],
    ['dist/harness/harness.css', 'dist/harness/harness.css'],
    ['lib/plan.js', 'lib/plan.js'],
    ['x/dist/plan.js', 'x/dist/plan.js'],
  ])('%s comes from %s', (path, expected) => {
    expect(sourcePath(path)).toBe(expected);
  });
});

/** The group chunkGroupTests() puts `id` in, as the build's priorities do. */
const groupOf = (own: OwnModules, id: string) => {
  const groups = chunkGroupTests(own);
  if (groups.runtime(id)) return 'runtime';
  if (groups.gsap(id)) return 'gsap';
  if (groups.tempo(id)) return 'tempo';
  if (groups.runtimeExport(id)) return 'runtime-export';
  if (groups.tempoExport(id)) return 'tempo-export';
  if (groups.packages(id)) return 'packages';
  return undefined;
};

describe('chunkGroupTests', () => {
  const none: OwnModules = { packages: [] };

  describe.each([
    ['gsap', 'gsap', 'gsap/dist/gsap.mjs'],
    ['tempo', '@taktful/tempo', '@taktful/tempo/src/index.ts'],
  ])('a core nested in the %s adapter', (group, _library, libraryFile) => {
    const adapter = `/p/node_modules/@taktful/${group}-adapter/`;
    const nested = `${adapter}node_modules/`;

    it.each([
      [`${adapter}src/index.ts`, group],
      [`${nested}${libraryFile}`, group],
      [`/p/node_modules/${libraryFile}`, group],
      [`${nested}@taktful/core/src/index.ts`, 'runtime'],
      [`${nested}@taktful/schema/src/index.ts`, 'runtime'],
      [`${nested}lit-html/lit-html.js`, 'packages'],
    ])('%s is in %s, by the package name', (id, expected) => {
      expect(groupOf(none, id)).toBe(expected);
    });

    it.each([
      [`${adapter}src/index.ts`, group],
      [`${nested}${libraryFile}`, group],
      [`${nested}@taktful/core/src/index.ts`, 'runtime'],
      [`${nested}lit-html/lit-html.js`, 'packages'],
    ])('%s is in %s, by the folders resolved', (id, expected) => {
      // As a link would put them: the folders outside node_modules.
      const linked = `/links/${group}-adapter/`;
      const own: OwnModules = {
        packages: [`${linked}node_modules/@taktful/core/`],
        ...(group === 'gsap'
          ? { gsapAdapter: linked }
          : {
              tempoAdapter: linked,
              tempoPackage: `${linked}node_modules/@taktful/tempo/`,
            }),
      };
      expect(groupOf(own, id.replace(adapter, linked))).toBe(expected);
    });
  });

  describe('the tempo adapter', () => {
    const modules = '/p/node_modules/@taktful/';
    const linked: OwnModules = {
      packages: ['/links/core/'],
      core: '/links/core/',
      tempoAdapter: '/links/tempo-adapter/',
      tempoPackage: '/links/tempo/',
    };

    it('its export walk is in tempo-export and no other group', () => {
      expect(tempoAdapterExportModules).toEqual(['src/export.ts']);
      const store =
        '/p/node_modules/.pnpm/@taktful+tempo-adapter@0.0.0/node_modules/@taktful/tempo-adapter/';
      for (const [own, dir] of [
        [none, `${modules}tempo-adapter/`],
        [none, store],
        [linked, '/links/tempo-adapter/'],
      ] as const) {
        for (const path of bothShapes('src/export.ts')) {
          const groups = chunkGroupTests(own);
          const id = `${dir}${path}`;
          expect(groups.tempoExport(id), id).toBe(true);
          for (const other of [
            'runtime',
            'gsap',
            'tempo',
            'runtimeExport',
          ] as const) {
            expect(groups[other](id), `${id} in ${other}`).toBe(false);
          }
          expect(groups.packages(id), `${id} in packages`).toBe(false);
        }
      }
    });

    it.each(
      ['src/index.ts', 'src/tempo.ts', 'src/common.ts'].flatMap(bothShapes)
    )('its %s is in tempo', (path) => {
      expect(groupOf(none, `${modules}tempo-adapter/${path}`)).toBe('tempo');
      expect(groupOf(linked, `/links/tempo-adapter/${path}`)).toBe('tempo');
    });

    it('a module named like its export walk elsewhere is not in tempo-export', () => {
      expect(groupOf(none, `${modules}tempo/src/export.ts`)).toBe('tempo');
      expect(groupOf(none, `${modules}tempo/dist/export.js`)).toBe('tempo');
      expect(groupOf(none, `${modules}tempo-adapter/lib/export.js`)).toBe(
        'tempo'
      );
      expect(groupOf(none, `${modules}core/src/export.ts`)).toBe('runtime');
      expect(groupOf(linked, '/links/tempo/src/export.ts')).toBe('tempo');
      expect(
        groupOf(none, `${modules}tempo-adapter/node_modules/x/src/export.ts`)
      ).toBe('packages');
    });
  });

  describe("core's schedule and planner", () => {
    const modules = '/p/node_modules/@taktful/';
    const linked: OwnModules = {
      packages: ['/links/core/'],
      core: '/links/core/',
    };

    it('are in runtime-export and no other group, by name, by the pnpm store and by a linked folder', () => {
      expect(coreExportModules).toEqual([
        'src/schedule.ts',
        'src/plan.ts',
        'src/plan-entry.ts',
      ]);
      const store =
        '/p/node_modules/.pnpm/@taktful+core@0.0.0/node_modules/@taktful/core/';
      for (const [own, dir] of [
        [none, `${modules}core/`],
        [none, store],
        [linked, '/links/core/'],
      ] as const) {
        for (const path of coreExportModules.flatMap(bothShapes)) {
          const groups = chunkGroupTests(own);
          const id = `${dir}${path}`;
          expect(groups.runtimeExport(id), id).toBe(true);
          for (const other of [
            'runtime',
            'gsap',
            'tempo',
            'tempoExport',
          ] as const) {
            expect(groups[other](id), `${id} in ${other}`).toBe(false);
          }
          expect(groups.packages(id), `${id} in packages`).toBe(false);
        }
      }
      // The rest of core stays in the runtime.
      expect(groupOf(none, `${modules}core/src/controller.ts`)).toBe('runtime');
      expect(groupOf(none, `${modules}core/dist/controller.js`)).toBe(
        'runtime'
      );
      expect(groupOf(linked, '/links/core/src/steps.ts')).toBe('runtime');
      expect(groupOf(linked, '/links/core/dist/steps.js')).toBe('runtime');
      // The declarations beside the published JavaScript are not modules
      // of the planner.
      expect(groupOf(none, `${modules}core/dist/plan.d.ts`)).toBe('runtime');
    });

    it('a module named like them outside core stays where it was', () => {
      expect(groupOf(none, `${modules}tempo/src/plan.ts`)).toBe('tempo');
      expect(groupOf(none, `${modules}tempo/dist/plan.js`)).toBe('tempo');
      expect(groupOf(none, `${modules}schema/dist/schedule.js`)).toBe(
        'runtime'
      );
      expect(groupOf(none, `${modules}schema/src/schedule.ts`)).toBe('runtime');
      expect(groupOf(none, `${modules}gsap-adapter/src/plan-entry.ts`)).toBe(
        'gsap'
      );
      expect(groupOf(none, `${modules}core/node_modules/x/src/plan.ts`)).toBe(
        'packages'
      );
      expect(groupOf(none, '/p/packages/core/src/plan.ts')).toBe('packages');
      expect(groupOf(none, '/p/packages/core/dist/plan.js')).toBe('packages');
      expect(groupOf(linked, '/links/other/src/schedule.ts')).toBe('packages');
    });
  });

  describe('the front package', () => {
    const named = '/p/node_modules/taktful/';
    const store = '/p/node_modules/.pnpm/taktful@0.0.0/node_modules/taktful/';
    const linkedDir = '/links/taktful/';
    const linked: OwnModules = { packages: [], front: linkedDir };
    const places = [
      [none, named],
      [none, store],
      [linked, linkedDir],
    ] as const;
    const groupNames = [
      'runtime',
      'gsap',
      'tempo',
      'runtimeExport',
      'tempoExport',
      'packages',
    ] as const;
    /** The groups chunkGroupTests() puts `id` in, all of them. */
    const groupsOf = (own: OwnModules, id: string) => {
      const groups = chunkGroupTests(own);
      return groupNames.filter((name) => groups[name](id));
    };

    it('its plan.ts is in runtime-export and no other group, by name, by the pnpm store and by a linked folder', () => {
      expect(frontExportModules).toEqual(['src/plan.ts']);
      for (const [own, dir] of places) {
        for (const path of bothShapes('src/plan.ts')) {
          const id = `${dir}${path}`;
          expect(groupsOf(own, id), id).toEqual(['runtimeExport']);
        }
      }
    });

    it('its tempo subpaths are in tempo and no other group', () => {
      expect(frontTempoModules).toEqual([
        'src/split.ts',
        'src/shader.ts',
        'src/path.ts',
        'src/text.ts',
        'src/motion.ts',
        'src/ease.ts',
      ]);
      for (const [own, dir] of places) {
        for (const path of frontTempoModules.flatMap(bothShapes)) {
          const id = `${dir}${path}`;
          expect(groupsOf(own, id), id).toEqual(['tempo']);
        }
      }
    });

    it('its other modules are in no group, by name and by a linked folder', () => {
      for (const [own, dir] of places) {
        for (const path of [
          'src/index.ts',
          'src/schema.ts',
          'src/vite.ts',
          'src/testing.ts',
          'src/conformance.ts',
          'src/soak.ts',
        ].flatMap(bothShapes)) {
          const id = `${dir}${path}`;
          expect(groupsOf(own, id), id).toEqual([]);
        }
      }
      // What it depends on keeps its groups, and a package in its
      // node_modules is that package.
      expect(
        groupOf(none, `${named}node_modules/@taktful/core/src/plan.ts`)
      ).toBe('runtime-export');
      expect(groupOf(none, `${named}node_modules/lit/index.js`)).toBe(
        'packages'
      );
      expect(groupOf(linked, `${linkedDir}node_modules/x/src/plan.ts`)).toBe(
        'packages'
      );
      // A project's own src/plan.ts or dist/plan.js is the project's.
      expect(groupOf(linked, '/p/src/plan.ts')).toBe('packages');
      expect(groupOf(linked, '/p/dist/plan.js')).toBe('packages');
    });
  });

  it("leaves a project's own packages/core to the project", () => {
    expect(groupOf(none, '/p/packages/core/src/index.ts')).toBe('packages');
  });

  it('keeps the pnpm store paths in their groups', () => {
    const store = '/p/node_modules/.pnpm';
    expect(
      groupOf(none, `${store}/gsap@3.15.1/node_modules/gsap/dist/gsap.mjs`)
    ).toBe('gsap');
    expect(
      groupOf(
        none,
        `${store}/@taktful+core@0.0.0/node_modules/@taktful/core/src/index.ts`
      )
    ).toBe('runtime');
    expect(
      groupOf(
        none,
        `${store}/@taktful+tempo-adapter@0.0.0/node_modules/@taktful/tempo-adapter/src/index.ts`
      )
    ).toBe('tempo');
  });
});

describe('findOwnModules', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'taktful-own-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A package `name` in `dir`, whose entry is `dir/index.js`. */
  const pkg = (dir: string, name: string) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name }));
    writeFileSync(join(root, dir, 'index.js'), '');
    return `${join(root, dir)}/`;
  };

  it.each(['gsap', 'tempo', 'waapi'])(
    'finds core through the %s adapter when the project has only that',
    async (adapterName) => {
      const name = `@taktful/${adapterName}-adapter`;
      const adapter = pkg(`node_modules/${name}`, name);
      const core = pkg(
        `node_modules/${name}/node_modules/@taktful/core`,
        '@taktful/core'
      );
      const project = join(root, 'graphic.ts');
      const own = await findOwnModules(async (id, importer = project) => {
        // The project resolves the adapter only; the adapter resolves core.
        if (id === name && importer === project) return `${adapter}index.js`;
        if (id === '@taktful/core' && importer === `${adapter}index.js`) {
          return `${core}index.js`;
        }
        return undefined;
      });
      expect(own.packages).toContain(core);
    }
  );

  /** A resolver that answers `table[importer][id]`, the project's at ''. */
  const resolver =
    (table: Record<string, Record<string, string>>) =>
    async (id: string, importer = '') =>
      table[importer]?.[id];

  it('finds core, the tempo adapter, tempo and schema through taktful when the project has only that, core through taktful before the adapters', async () => {
    const front = pkg('node_modules/taktful', 'taktful');
    const inFront = 'node_modules/taktful/node_modules/@taktful';
    const core = pkg(`${inFront}/core`, '@taktful/core');
    const adapter = pkg(`${inFront}/tempo-adapter`, '@taktful/tempo-adapter');
    const tempo = pkg(`${inFront}/tempo`, '@taktful/tempo');
    const schema = pkg(
      `${inFront}/core/node_modules/@taktful/schema`,
      '@taktful/schema'
    );
    const waapi = pkg(
      'node_modules/@taktful/waapi-adapter',
      '@taktful/waapi-adapter'
    );
    const waapiCore = pkg(
      'node_modules/@taktful/waapi-adapter/node_modules/@taktful/core',
      '@taktful/core'
    );
    const own = await findOwnModules(
      resolver({
        '': {
          taktful: `${front}index.js`,
          '@taktful/waapi-adapter': `${waapi}index.js`,
        },
        [`${front}index.js`]: {
          '@taktful/core': `${core}index.js`,
          '@taktful/tempo-adapter': `${adapter}index.js`,
          '@taktful/tempo': `${tempo}index.js`,
        },
        [`${adapter}index.js`]: { '@taktful/tempo': `${tempo}index.js` },
        [`${core}index.js`]: { '@taktful/schema': `${schema}index.js` },
        [`${waapi}index.js`]: { '@taktful/core': `${waapiCore}index.js` },
      })
    );
    expect(own.front).toBe(front);
    expect(own.core).toBe(core);
    expect(own.tempoAdapter).toBe(adapter);
    expect(own.tempoPackage).toBe(tempo);
    expect(own.schemaPackage).toBe(schema);
    expect(own.packages).toEqual([core, schema, waapi]);
    expect(own.packages).not.toContain(front);
    // The adapter's core is another folder: both are named.
    expect(own.coreFolders).toEqual([core, waapiCore]);
    expect(own.tempoFolders).toEqual([tempo]);
  });

  it("names every folder of core when an adapter's differs from the project's", async () => {
    const core = pkg('node_modules/@taktful/core', '@taktful/core');
    const gsap = pkg(
      'node_modules/@taktful/gsap-adapter',
      '@taktful/gsap-adapter'
    );
    const nested = pkg(
      'node_modules/@taktful/gsap-adapter/node_modules/@taktful/core',
      '@taktful/core'
    );
    const own = await findOwnModules(
      resolver({
        '': {
          '@taktful/core': `${core}index.js`,
          '@taktful/gsap-adapter': `${gsap}index.js`,
        },
        [`${gsap}index.js`]: { '@taktful/core': `${nested}src/index.ts` },
      })
    );
    expect(own.core).toBe(core);
    expect(own.coreFolders).toEqual([core, nested]);
    expect(own.tempoFolders).toEqual([]);
  });

  it("names every folder of tempo when the project's differs from the adapter's", async () => {
    const front = pkg('node_modules/taktful', 'taktful');
    const inFront = 'node_modules/taktful/node_modules/@taktful';
    const adapter = pkg(`${inFront}/tempo-adapter`, '@taktful/tempo-adapter');
    const frontTempo = pkg(`${inFront}/tempo`, '@taktful/tempo');
    const tempo = pkg('node_modules/@taktful/tempo', '@taktful/tempo');
    const own = await findOwnModules(
      resolver({
        '': {
          taktful: `${front}index.js`,
          '@taktful/tempo': `${tempo}index.js`,
        },
        [`${front}index.js`]: {
          '@taktful/tempo-adapter': `${adapter}index.js`,
          '@taktful/tempo': `${frontTempo}index.js`,
        },
        [`${adapter}index.js`]: { '@taktful/tempo': `${frontTempo}index.js` },
      })
    );
    // The project's own tempo groups as tempo; taktful's is the other copy.
    expect(own.tempoPackage).toBe(tempo);
    expect(own.tempoFolders).toEqual([tempo, frontTempo]);
  });
});
