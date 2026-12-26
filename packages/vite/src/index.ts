import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  descriptorModule,
  toManifest,
  type GraphicDescriptor,
} from '@taktful/schema';
import { validateManifest } from '@taktful/schema/validate';
import {
  normalizePath,
  runnerImport,
  transformWithOxc,
  type Plugin,
  type UserConfig,
} from 'vite';
import {
  NOT_LISTED_EVENT,
  NOT_LISTED_PATH,
  PLACEHOLDER_MAX,
  PLACEHOLDER_PATH,
  PROBLEMS_EVENT,
  PROBLEMS_PATH,
  type Checked,
  type NotListed,
  type ProblemsEvent,
  type ProblemsSnapshot,
} from './dev-paths.ts';
import { chunkFileName } from './chunk-name.ts';
import { graphicProblems, graphicWarnings } from './problems.ts';
import { findGraphicDirs } from './graphic-dirs.ts';
import {
  changedSince,
  fileTimes,
  findGraphics,
  importGraphic,
  ImportError,
  ImportTimeoutError,
  isMissingModule,
  sameTimes,
  stampsNow,
  type GraphicEntry,
  type LeftOut,
} from './graphics.ts';
import { GRAPHIC_LIST, type GraphicList } from './graphic-list.ts';
import { findThumbnails } from './thumbnails.ts';
import { placeholderSize, placeholderSvg } from './placeholder.ts';

export interface TaktfulOptions {
  /**
   * Directories, relative to the Vite root, each holding a graphic:
   * `manifest.ts`, whose default export is the result of `defineGraphic()`,
   * and `graphic.ts`, whose default export is the graphic's element class.
   * Thumbnails are image files next to them: `thumbnail.png`, or
   * `thumbnail-<label>.png` for more than one (or .jpg, .gif, .webp).
   * Default: every directory under `src/` with a `manifest.ts`, at any
   * depth (`src/news/lower-third`); the search does not go inside a
   * graphic's directory, nor into `node_modules` or a directory whose name
   * starts with a dot. The dev server finds them again when one is added
   * or removed. With a list given here it looks in these directories only;
   * one whose graphic it can't list yet is listed once it is mended.
   */
  graphics?: string[];
  /** How the build splits npm packages into chunks. */
  chunks?: ChunkOptions;
}

export interface ChunkOptions {
  /**
   * Lists of npm packages, each built into one chunk named after its first
   * package, rather than a chunk per package:
   * `[['marked', 'dompurify']]` gives `chunks/marked.<hash>.mjs`. A
   * renderer then fetches one file for them, and a graphic that uses any
   * of them loads them all. A package's chunk already takes along the
   * packages it imports that no other group takes (`lit` takes `lit-html`
   * and `@lit/reactive-element`), so list packages that do not import each
   * other. taktful's packages and GSAP
   * (`gsap`) keep chunks of their own, which the
   * instances of a graphic share, and are refused here.
   * Default: none.
   */
  merge?: string[][];
}

/**
 * The packages chunks.merge cannot take: taktful's own (the front package
 * `taktful` and `@taktful/*`) and the animation libraries, which the groups
 * before the package group take.
 */
const GUARDED_PACKAGES = /^(gsap|taktful|@taktful\/.+)$/;

/**
 * Per package in `merge`, the chunk it goes into: the chunk of the first
 * package of its list. Throws for a list that is empty, a package listed
 * twice, or one GUARDED_PACKAGES refuses.
 */
function mergedChunks(merge: string[][]): Map<string, string> {
  const chunks = new Map<string, string>();
  for (const list of merge) {
    const [first] = list;
    if (first === undefined) {
      throw new Error('taktful: chunks.merge holds an empty list');
    }
    for (const name of list) {
      if (typeof name !== 'string' || !name) {
        throw new Error(
          `taktful: chunks.merge holds ${JSON.stringify(name)}, not a package name`
        );
      }
      if (GUARDED_PACKAGES.test(name)) {
        throw new Error(
          `taktful: chunks.merge cannot take ${name}: taktful's packages and GSAP keep chunks of their own, which the instances of a graphic share`
        );
      }
      if (chunks.has(name)) {
        throw new Error(`taktful: chunks.merge lists ${name} twice`);
      }
      chunks.set(name, packageChunkName(first));
    }
  }
  return chunks;
}

const VIRTUAL_GRAPHICS = 'virtual:taktful/graphics';

/**
 * taktful's packages and animators as the build resolves them, so the
 * chunk groups match them wherever they are: this repository's
 * `packages/gsap-adapter/`, a published build's
 * `node_modules/@taktful/gsap-adapter/`, or wherever a link points.
 */
export interface OwnModules {
  /**
   * The folders of the core, html, schema and Web Animations adapter
   * packages, each ending in `/`.
   */
  packages: string[];
  /** The folder of `@taktful/core`, ending in `/`. */
  core?: string;
  /** The folder of `@taktful/schema`, ending in `/`. */
  schemaPackage?: string;
  /** The folder of `@taktful/tempo`, ending in `/`. */
  tempoPackage?: string;
  /** The folders of `@taktful/gsap-adapter` and `/tempo-adapter`. */
  gsapAdapter?: string;
  tempoAdapter?: string;
  /**
   * The folder of the front package `taktful`, ending in `/`. Not in
   * `packages`: its modules re-export, and in the runtime group they would
   * take tempo with them.
   */
  front?: string;
  /**
   * The folders `@taktful/core` resolves to from the project, from
   * `taktful` and from each adapter, and those `@taktful/tempo` resolves to
   * from the project, from `taktful` and from the tempo adapter: more than
   * one is two copies in the build.
   */
  coreFolders?: string[];
  tempoFolders?: string[];
}

/** The folder, ending in `/`, of the package `name` that holds `file`. */
function packageFolder(file: string, name: string): string | undefined {
  let dir = dirname(file);
  for (;;) {
    try {
      const json = JSON.parse(
        readFileSync(resolve(dir, 'package.json'), 'utf8')
      ) as { name?: unknown };
      if (json.name === name) return `${normalizePath(dir)}/`;
    } catch {
      // No package.json here, or not one that can be read.
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Whether `id` is a module of the package in the folder `dir` (ending in
 * `/`), and not of a package installed in that folder's node_modules.
 */
function inPackage(id: string, dir: string | undefined): boolean {
  if (dir === undefined) return false;
  const path = normalizePath(id);
  return (
    path.startsWith(dir) &&
    !path.slice(dir.length).split('/').includes('node_modules')
  );
}

/**
 * Core's modules that only a non-real-time load imports (the schedule, the
 * planner and the planner's entry, `@taktful/core/plan`), by path in core:
 * the `runtime-export` group, for every engine. The lists of modules here
 * name the sources; the published packages' dist/*.js match them too (see
 * sourcePath()). Exported for tests.
 */
export const coreExportModules = [
  'src/schedule.ts',
  'src/plan.ts',
  'src/plan-entry.ts',
];

/**
 * The tempo adapter's module that only a non-real-time load imports (its
 * export walk), by path in the adapter: the `tempo-export` group too
 * (docs/pages/tempo-graphics.html, "What loads when"). Exported for tests.
 */
export const tempoAdapterExportModules = ['src/export.ts'];

/**
 * The front package's module that re-exports core's planner entry
 * (`taktful/plan`), by path in `taktful`: `runtime-export` with what it
 * re-exports, so `import('taktful/plan')` is not a chunk of its own.
 * Exported for tests.
 */
export const frontExportModules = ['src/plan.ts'];

/**
 * The front package's modules that re-export tempo's subpaths
 * (`taktful/split`, …), by path in `taktful`: `tempo` with what they
 * re-export, for the same reason. Its other modules (the main entry, the
 * manifest helpers, the plugin's) hold no code and are in no group.
 * Exported for tests.
 */
export const frontTempoModules = [
  'src/split.ts',
  'src/shader.ts',
  'src/path.ts',
  'src/text.ts',
  'src/motion.ts',
  'src/ease.ts',
];

/**
 * The source a path in one of taktful's packages comes from: the
 * workspace's packages run from `src/*.ts`, the published ones hold what
 * tsc emits from them, `dist/*.js`, module by module. Exported for tests.
 */
export function sourcePath(path: string): string {
  const emitted = /^dist\/(.+)\.js$/.exec(path);
  return emitted ? `src/${emitted[1]}.ts` : path;
}

/**
 * The path of `id` in the package `name`, by the folder `dir` gives or
 * after the last `node_modules/<name>/`, as the source it comes from
 * (sourcePath()); undefined outside the package.
 */
function pathInPackage(
  id: string,
  dir: string | undefined,
  name: string
): string | undefined {
  const path = normalizePath(id).split('?')[0]!;
  if (dir !== undefined && inPackage(path, dir)) {
    return sourcePath(path.slice(dir.length));
  }
  const marker = `node_modules/${name}/`;
  const at = path.lastIndexOf(marker);
  if (at < 0) return undefined;
  const rest = path.slice(at + marker.length);
  return rest.split('/').includes('node_modules')
    ? undefined
    : sourcePath(rest);
}

/**
 * The tests of the chunk groups for taktful's runtime and the animation
 * libraries, each library with its taktful adapter. A module goes by its
 * innermost package: the one after the last node_modules/ in its path, or
 * a folder `own` gives that holds it with no node_modules between, so a
 * core installed inside an adapter's node_modules is core, not the
 * adapter. The libraries and adapters are matched by their name or the
 * folder `own` gives, taktful's other packages by the folders `own` gives
 * and by the scope `@taktful/`, so a project's own `packages/core` is not
 * taken for taktful's. The front package `taktful` by its name or folder:
 * its planner and tempo modules in the groups of what they re-export, the
 * rest in no group. Exported for tests.
 */
export function chunkGroupTests(own: OwnModules) {
  const named = (id: string, names: string[]) => {
    const name = innermostPackage(id);
    return name !== undefined && names.includes(name);
  };
  const gsap = (id: string) =>
    named(id, ['gsap', '@taktful/gsap-adapter']) ||
    inPackage(id, own.gsapAdapter);
  const front = (id: string) =>
    named(id, ['taktful']) || inPackage(id, own.front);
  const inFront = (id: string, modules: string[]) => {
    const path = pathInPackage(id, own.front, 'taktful');
    return path !== undefined && modules.includes(path);
  };
  // The tempo adapter's export-only module, which a real-time graphic does
  // not load: a group of its own below tempo, so it takes only it (a group
  // takes its modules' static imports, which tempo holds already).
  const tempoExport = (id: string) => {
    const inAdapter = pathInPackage(
      id,
      own.tempoAdapter,
      '@taktful/tempo-adapter'
    );
    return (
      inAdapter !== undefined && tempoAdapterExportModules.includes(inAdapter)
    );
  };
  const tempo = (id: string) =>
    ((named(id, ['@taktful/tempo', '@taktful/tempo-adapter']) ||
      inPackage(id, own.tempoPackage) ||
      inPackage(id, own.tempoAdapter)) &&
      !tempoExport(id)) ||
    inFront(id, frontTempoModules);
  // Core's export-only modules (the schedule and the planner), which a
  // real-time graphic does not load: a group of their own below gsap and
  // tempo and above tempo-export. Above the runtime it would take the
  // protocol and the steps, which they import, and the runtime would import
  // it; below tempo-export, the walk's group would take them (the walk
  // imports statesFrom), and a GSAP or Web Animations non-real-time load
  // would fetch tempo-export and, through it, tempo.
  const runtimeExport = (id: string) => {
    const inCore = pathInPackage(id, own.core, '@taktful/core');
    return (
      (inCore !== undefined && coreExportModules.includes(inCore)) ||
      inFront(id, frontExportModules)
    );
  };
  const animationLibrary = (id: string) =>
    gsap(id) || tempo(id) || tempoExport(id);
  const taktful = (id: string) =>
    innermostPackage(id)?.startsWith('@taktful/') === true ||
    own.packages.some((dir) => inPackage(id, dir));
  return {
    runtime: (id: string) =>
      taktful(id) && !animationLibrary(id) && !runtimeExport(id),
    gsap,
    tempo,
    runtimeExport,
    tempoExport,
    packages: (id: string) =>
      !animationLibrary(id) && !taktful(id) && !runtimeExport(id) && !front(id),
  };
}

/**
 * Finds taktful's packages and adapters by resolving them with
 * `resolveId`, from the project unless given another importer: the front
 * package `taktful`, the adapters (the tempo adapter from `taktful` too),
 * core (from `taktful`, then from an adapter, too), html and schema (from
 * core too), and tempo from `taktful` and from tempo's adapter too, whose
 * peer it is. A package the project does not have is left out. Exported
 * for tests.
 */
export async function findOwnModules(
  resolveId: (id: string, importer?: string) => Promise<string | undefined>
): Promise<OwnModules> {
  const found = async (id: string, importer?: string) => {
    const module = await resolveId(id, importer);
    return module && !module.startsWith('\0') && !module.includes('?')
      ? normalizePath(module)
      : undefined;
  };
  /** `id` resolved from the project and from each of `importers`. */
  const foundFrom = async (id: string, importers: (string | undefined)[]) => {
    const all = [await found(id)];
    for (const importer of importers) {
      all.push(importer && (await found(id, importer)));
    }
    return all.filter((module): module is string => module !== undefined);
  };
  const front = await found('taktful');
  const gsapAdapter = await found('@taktful/gsap-adapter');
  const tempoAdapter =
    (await found('@taktful/tempo-adapter')) ??
    (front && (await found('@taktful/tempo-adapter', front)));
  const waapiAdapter = await found('@taktful/waapi-adapter');
  // The project's core, else taktful's, else an adapter's.
  const cores = await foundFrom('@taktful/core', [
    front,
    gsapAdapter,
    tempoAdapter,
    waapiAdapter,
  ]);
  const core = cores[0];
  const html =
    (await found('@taktful/html')) ??
    (core && (await found('@taktful/html', core)));
  const schema =
    (await found('@taktful/schema')) ??
    (core && (await found('@taktful/schema', core)));
  const tempos = await foundFrom('@taktful/tempo', [front, tempoAdapter]);
  const tempoEntry = tempos[0];
  /** The folders of `name` that `modules` are in, each once. */
  const folders = (modules: string[], name: string) => [
    ...new Set(
      modules
        .map((module) => packageFolder(module, name))
        .filter((dir): dir is string => dir !== undefined)
    ),
  ];
  const htmlPackage = html && packageFolder(html, '@taktful/html');
  const schemaPackage = schema && packageFolder(schema, '@taktful/schema');
  const corePackage = core && packageFolder(core, '@taktful/core');
  const packages = [
    corePackage,
    htmlPackage,
    schemaPackage,
    waapiAdapter && packageFolder(waapiAdapter, '@taktful/waapi-adapter'),
  ].filter((dir): dir is string => dir !== undefined);
  return {
    packages,
    core: corePackage,
    schemaPackage,
    tempoPackage: tempoEntry && packageFolder(tempoEntry, '@taktful/tempo'),
    gsapAdapter:
      gsapAdapter && packageFolder(gsapAdapter, '@taktful/gsap-adapter'),
    tempoAdapter:
      tempoAdapter && packageFolder(tempoAdapter, '@taktful/tempo-adapter'),
    front: front && packageFolder(front, 'taktful'),
    coreFolders: folders(cores, '@taktful/core'),
    tempoFolders: folders(tempos, '@taktful/tempo'),
  };
}

/**
 * The npm package a module comes from, as a chunk name: the folder after
 * the last node_modules/, so pnpm's nested store and Windows paths give the
 * same name. A scoped one joins its parts with `+`, which a package name
 * cannot hold (`@lit/x` is `lit+x`, apart from a package `lit-x`), and a
 * package named like one of the other groups gets a `+` before it, which
 * neither kind of name can start with (`runtime` is `+runtime`, apart from
 * `npm-runtime` and `@npm/runtime`, which is `npm+runtime`). Rolldown
 * writes a `+` as `_` in the file name; the names above keep the groups
 * apart, and each file has a hash.
 * Undefined for a module that is not in a package, or that carries a query
 * (a file's `?url`), which stays with what imports it.
 */
export function packageChunk(id: string): string | undefined {
  const name = packageName(id);
  return name === undefined ? undefined : packageChunkName(name);
}

/**
 * The npm package a module comes from (`@lit/reactive-element`), as
 * packageChunk() finds it, or undefined.
 */
function packageName(id: string): string | undefined {
  return id.includes('?') ? undefined : innermostPackage(id);
}

/**
 * The package after the last whole node_modules folder in `id`, not the
 * text inside a name, or undefined.
 */
function innermostPackage(id: string): string | undefined {
  const parts = id.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0) return undefined;
  const [first, second] = parts.slice(at + 1);
  if (!first || first.startsWith('.')) return undefined;
  return first.startsWith('@') && second ? `${first}/${second}` : first;
}

/** The chunk name of the package `name`, see packageChunk(). */
function packageChunkName(name: string): string {
  const chunk = name.replace(/^@/, '').replace('/', '+');
  return [
    'runtime',
    'runtime-export',
    'gsap',
    'tempo',
    'tempo-export',
  ].includes(chunk)
    ? `+${chunk}`
    : chunk;
}

const contentTypes: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};
const RESOLVED_VIRTUAL_GRAPHICS = '\0' + VIRTUAL_GRAPHICS;

// The plugin's own modules beside this one: the TypeScript sources in the
// workspace, the JavaScript tsc emits in the published package.
const ownExtension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';

const harnessEntry = fileURLToPath(
  new URL(`./harness/main${ownExtension}`, import.meta.url)
);

const rendererSource = fileURLToPath(
  new URL(`./renderer${ownExtension}`, import.meta.url)
);
/** Where `vite preview` serves renderer.ts, for tests of built graphics. */
export const PREVIEW_RENDERER_PATH = '/__taktful/renderer.mjs';

const harnessHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>taktful harness</title>
  </head>
  <body>
    <script type="module" src="/@fs${harnessEntry}"></script>
  </body>
</html>
`;

/**
 * A blank 1920x1080 page at the root of `vite preview`, so tests can load
 * the built graphics from the same origin, as a renderer would.
 */
const previewHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>taktful renderer</title>
    <style>
      html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: transparent; }
      #renderer { position: relative; width: 1920px; height: 1080px; }
    </style>
  </head>
  <body><div id="renderer"></div></body>
</html>
`;

/** A graphic's name; its id for a descriptor written by hand without one. */
const nameOf = ({ id, descriptor }: GraphicEntry): string =>
  typeof descriptor.name === 'string' ? descriptor.name : id;

const listed = (problems: string[]) =>
  problems
    .map((problem) => `\n  - ${problem.replaceAll('\n', '\n    ')}`)
    .join('');

/**
 * Everything the build refuses in the graphics found and the folders left
 * out, imports, collisions and checks apart; undefined when nothing is. A
 * graphic left out for a collision is checked too.
 */
function refusal(
  root: string,
  graphics: readonly GraphicEntry[],
  leftOut: readonly LeftOut[]
): string | undefined {
  const parts: string[] = [];
  const failed = leftOut.filter((left) => left.kind === 'import');
  if (failed.length > 0) {
    parts.push(
      `graphics that could not be imported:${listed(failed.map((left) => `${left.folder}: ${left.why}`))}`
    );
  }
  const collisions = leftOut.filter((left) => left.kind === 'collision');
  if (collisions.length > 0) {
    // Each names both folders.
    parts.push(
      `graphics that cannot be built together:${listed(collisions.map((left) => left.why))}`
    );
  }
  for (const g of [...graphics, ...leftOut.flatMap((l) => l.entry ?? [])]) {
    const problems = graphicProblems(g.descriptor, g.dir);
    if (problems.length === 0) continue;
    const folder = normalizePath(relative(root, g.dir));
    parts.push(`${folder}: "${g.id}" cannot be built:${listed(problems)}`);
  }
  return parts.length > 0 ? `taktful: ${parts.join('\n\n')}` : undefined;
}

/**
 * Builds OGraf graphics into one folder that DevTool or any OGraf renderer
 * can open, and serves a harness for developing them at the root of
 * `vite dev`.
 *
 * Output of `vite build`:
 *
 *   <name>.ograf.json one manifest per graphic, validated
 *   <name>.mjs        the graphic's module, default export the element class
 *
 * where <name> is the graphic's id made safe as a file name, see
 * outputName(); the manifest keeps the id.
 *   chunks/           code shared by the graphics (GSAP, tempo, taktful),
 *                     as <name>.<hash>.mjs, see chunkName()
 *   assets/           fonts and images, loaded relative to the modules, and
 *                     the thumbnails the manifests list
 *   taktful-graphics.json
 *                     each graphic's id and its folder in the project, for
 *                     ografThumbnail(), see graphic-list.ts
 */
export function taktful(options: TaktfulOptions = {}): Plugin {
  /** Per package in chunks.merge, its chunk. */
  const merged = mergedChunks(options.chunks?.merge ?? []);
  /** A module's package chunk: its package's, or the merged one. */
  const chunkOf = (id: string): string | undefined => {
    const name = packageName(id);
    if (name === undefined) return undefined;
    return merged.get(name) ?? packageChunkName(name);
  };
  let graphics: GraphicEntry[] = [];
  /**
   * Per folder, absolute, that should hold a graphic and can't be listed,
   * why, and what its import had read. Filled at start by config(), then
   * kept by the dev server's discovery.
   */
  let leftOut = new Map<string, LeftOut>();
  /**
   * The folders to look in, relative to `root` as the project names them:
   * the `graphics` option's, each once, or every graphic folder under src/.
   */
  const folders = (root: string): string[] =>
    options.graphics
      ? [
          ...new Map(
            options.graphics.map((dir) => [resolve(root, dir), dir])
          ).values(),
        ]
      : findGraphicDirs(root);
  let building = false;
  /** taktful's modules, found in buildStart. */
  let own: OwnModules = { packages: [] };
  /** The chunk groups' tests, made from `own`. */
  let groups = chunkGroupTests(own);
  /** Per graphic id, each thumbnail's emitted file and its size. */
  let thumbnails = new Map<
    string,
    { ref: string; resolution: { width: number; height: number } }[]
  >();

  return {
    name: 'taktful',

    async config(config, { command }): Promise<UserConfig> {
      const root = resolve(config.root ?? process.cwd());
      const result = await findGraphics(root, folders(root));
      graphics = result.found;
      leftOut = new Map(result.leftOut.map((left) => [left.dir, left]));
      building = command === 'build';
      if (building) {
        const refused = refusal(root, graphics, result.leftOut);
        if (refused) throw new Error(refused);
      } else {
        // The harness imports the graphics dynamically, so Vite's scan of
        // index.html would miss their dependencies (GSAP) and optimize them
        // only once a page asks, after the page has started loading them.
        return {
          optimizeDeps: {
            entries: [
              relative(root, harnessEntry),
              ...graphics.flatMap((g) => [
                relative(root, g.main),
                relative(root, g.manifest),
              ]),
            ],
          },
        };
      }
      return {
        base: './',
        build: {
          // The oldest Chromium among common broadcast renderers: vMix 27-29
          // render through CEF 115. Raise it when that is retired. Only a
          // default: a project's own build.target wins.
          ...(config.build?.target === undefined && { target: 'chrome115' }),
          modulePreload: false,
          // Fonts and images stay files next to the modules.
          assetsInlineLimit: 0,
          rolldownOptions: {
            input: Object.fromEntries(graphics.map((g) => [g.name, g.main])),
            // Keep the default export of each entry.
            preserveEntrySignatures: 'strict',
            output: {
              format: 'es',
              entryFileNames: '[name].mjs',
              chunkFileNames: (chunk) => chunkFileName(chunk.name),
              assetFileNames: 'assets/[name]-[hash][extname]',
              // The libraries in chunks of their own, even for a single
              // graphic. A renderer imports the entry again for each
              // instance (DevTool adds `?componentId=N`); a shared chunk is
              // imported once, so the instances share one GSAP and ticker.
              // taktful's runtime (with the Web Animations adapter), GSAP
              // and tempo each with its adapter, and each other npm package
              // apart, so a graphic does not load a library it does not use
              // (a Lit graphic's Lit, beside GSAP ones). Core's schedule and
              // planner below gsap and tempo, in runtime-export, and the
              // tempo adapter's export walk below that, in tempo-export:
              // only a non-real-time load imports either. In that order: a group takes the modules its own
              // import, so GSAP first would take the protocol with it,
              // runtime-export above the runtime would take the protocol,
              // and tempo-export above tempo or runtime-export would take
              // tempo or the planner.
              // chunks.merge only renames package chunks, so it cannot take
              // a module from the groups before.
              codeSplitting: {
                groups: [
                  {
                    name: 'runtime',
                    test: (id) => groups.runtime(id),
                    priority: 5,
                  },
                  { name: 'gsap', test: (id) => groups.gsap(id), priority: 4 },
                  {
                    name: 'tempo',
                    test: (id) => groups.tempo(id),
                    priority: 4,
                  },
                  {
                    name: 'runtime-export',
                    test: (id) => groups.runtimeExport(id),
                    priority: 3,
                  },
                  {
                    name: 'tempo-export',
                    test: (id) => groups.tempoExport(id),
                    priority: 2,
                  },
                  {
                    name: (id) => chunkOf(id) ?? null,
                    debugName: 'npm packages',
                    test: (id) => groups.packages(id),
                    priority: 1,
                  },
                ],
              },
            },
          },
        },
      };
    },

    async buildStart() {
      if (!building) return;
      // As a graphic in the project would import them.
      const importer = resolve(this.environment.config.root, 'graphic.ts');
      own = await findOwnModules(
        async (id, from = importer) => (await this.resolve(id, from))?.id
      );
      groups = chunkGroupTests(own);
      // Folders as Vite resolves them: one folder behind several links is
      // one copy, but under resolve.preserveSymlinks two links are two.
      for (const [name, folders] of [
        ['@taktful/core', own.coreFolders],
        ['@taktful/tempo', own.tempoFolders],
      ] as const) {
        if (folders && folders.length > 1) {
          this.warn(
            `taktful: the build has ${folders.length} copies of ${name}, in ${folders.join(', ')}. ` +
              'A graphic and its adapter can each get a different one, and each is in the bundle; ' +
              'install taktful and the @taktful/* packages at one version.'
          );
        }
      }
      for (const g of graphics) {
        for (const warning of graphicWarnings(g.descriptor)) {
          this.warn(`taktful: "${g.id}": ${warning}`);
        }
      }
      // Read here rather than in config, so a rebuild in watch mode sees
      // thumbnails added or changed since.
      thumbnails = new Map();
      for (const g of graphics) {
        let found;
        try {
          found = findThumbnails(g.dir);
        } catch (error) {
          this.error(
            `taktful: "${g.id}" has a thumbnail it cannot use: ${(error as Error).message}`
          );
        }
        thumbnails.set(
          g.id,
          found.map((t) => {
            this.addWatchFile(t.path);
            return {
              // Hashed like the other assets, named after the graphic, as
              // several graphics share the output folder.
              ref: this.emitFile({
                type: 'asset',
                name: `${g.name}-${t.name}`,
                source: t.source,
              }),
              resolution: { width: t.width, height: t.height },
            };
          })
        );
      }
    },

    resolveId(id) {
      if (id === VIRTUAL_GRAPHICS) return RESOLVED_VIRTUAL_GRAPHICS;
    },

    async load(id) {
      // A built graphic gets its descriptor as plain JSON, so neither TypeBox
      // nor the schema helpers end up in its module.
      const manifestOf = building && graphics.find((g) => g.manifest === id);
      if (manifestOf) {
        return descriptorModule(manifestOf.descriptor);
      }
      // So does any other manifest.ts a graphic imports, such as one shared
      // with another project, when its only export is the descriptor.
      if (building && /[\\/]manifest\.ts$/.test(id)) {
        const { module } = await runnerImport<Record<string, unknown>>(id, {
          root: this.environment.config.root,
          configFile: false,
          logLevel: 'error',
        });
        const descriptor = module.default as GraphicDescriptor | undefined;
        const onlyDefault = Object.keys(module).every((k) => k === 'default');
        if (descriptor?.id && descriptor.schema && onlyDefault) {
          return descriptorModule(descriptor);
        }
        return;
      }
      if (id !== RESOLVED_VIRTUAL_GRAPHICS) return;
      // The harness's picker, by id: nested sets would order it by folder.
      // By code unit, the same on every system.
      const byId = [...graphics].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      );
      const { root } = this.environment.config;
      const items = byId.map(
        (g) => `  {
    id: ${JSON.stringify(g.id)},
    name: ${JSON.stringify(nameOf(g))},
    folder: ${JSON.stringify(normalizePath(relative(root, g.dir)) || '.')},
    descriptor: () => import(${JSON.stringify(g.manifest)}).then((m) => m.default),
    main: () => import(${JSON.stringify(g.main)}).then((m) => m.default),
  }`
      );
      return `export default [\n${items.join(',\n')}\n];\n`;
    },

    configureServer(server) {
      const { root, publicDir, logger } = server.config;

      // Closing, for a close or a restart, starts by closing the watcher.
      // From then a check or a discovery pass queued before does nothing:
      // no log, no watched file, no message to the page (issue 1, item 120).
      let closed = false;
      const closeWatcher = server.watcher.close.bind(server.watcher);
      server.watcher.close = () => {
        closed = true;
        return closeWatcher();
      };

      // The checks the build makes, run at start and again after an edit to
      // a manifest, a file it imports, or a file next to it (a thumbnail).
      // What they find goes to the terminal and the harness; the server
      // carries on.
      const results = new Map<string, Checked>();
      /** Counts the results sent, so the page can tell which is newer. */
      let revision = 0;
      /** Per graphic, the check running, so results land in order. */
      const checks = new Map<string, Promise<void>>();
      /**
       * Per graphic, its check queued and not started, with the stamps of
       * its files as last queued: an edit meanwhile updates them rather than
       * queue one more, so a burst of edits makes one check after the one
       * running, not one each (issue 1, item 131).
       */
      const queuedChecks = new WeakMap<
        GraphicEntry,
        { queued: Map<string, string> | undefined }
      >();
      /**
       * Per graphic, the stamps queued for its last check whose import did
       * not finish in time. A check queued with the same stamps isn't made:
       * its files are as that import found them, and it would wait as long
       * once more (issue 1, item 131; for discovery, `hung`, item 127).
       */
      const hungChecks = new WeakMap<GraphicEntry, Map<string, string>>();
      /**
       * The graphics whose last check failed on a module that was not there:
       * any file added, or a page load, checks them again, as it does a
       * folder left out for that (LeftOut.missing).
       */
      const missingChecks = new WeakSet<GraphicEntry>();
      /** Per graphic, the warnings last logged. */
      const warned = new Map<string, string>();
      const warn = (g: GraphicEntry, warnings: string[]) => {
        const text = warnings.join('\n');
        if (text && text !== warned.get(g.id)) {
          logger.warn(`taktful: "${g.id}":${listed(warnings)}`, {
            timestamp: true,
          });
        }
        warned.set(g.id, text);
      };
      /** Has the next page load build the harness's list again. */
      const dropList = () => {
        const list = server.moduleGraph.getModuleById(
          RESOLVED_VIRTUAL_GRAPHICS
        );
        if (list) server.moduleGraph.invalidateModule(list);
      };
      const report = (g: GraphicEntry, found: string[], warnings: string[]) => {
        const before = results.get(g.id)?.problems ?? [];
        results.set(g.id, { problems: found, warnings });
        if (found.length > 0) {
          if (found.join('\n') !== before.join('\n')) {
            logger.warn(`taktful: "${g.id}" would not build:${listed(found)}`, {
              timestamp: true,
            });
          }
        } else if (before.length > 0) {
          logger.info(`taktful: "${g.id}" builds again`, {
            timestamp: true,
          });
        }
        server.ws.send(PROBLEMS_EVENT, {
          revision: ++revision,
          id: g.id,
          name: nameOf(g),
          problems: found,
          warnings,
        } satisfies ProblemsEvent);
      };
      /** Checks a graphic just imported. */
      const check = (g: GraphicEntry) => {
        const warnings = graphicWarnings(g.descriptor);
        report(g, graphicProblems(g.descriptor, g.dir), warnings);
        warn(g, warnings);
      };
      const recheck = (g: GraphicEntry) => {
        // As queued, so edited() doesn't queue it again; an edit between
        // now and the import makes one check more, never one less.
        let times: Map<string, string> | undefined;
        try {
          times = fileTimes(g.dir, g.dependencies);
          g.seen = times;
        } catch {
          // The folder is gone: the check says so, and discovery drops it.
        }
        const waiting = queuedChecks.get(g);
        if (waiting) {
          waiting.queued = times;
          return;
        }
        const job = { queued: times };
        queuedChecks.set(g, job);
        const run = async () => {
          queuedChecks.delete(g);
          const { queued } = job;
          // Removed since (rescan()).
          if (closed || !graphics.includes(g)) return;
          const hung = hungChecks.get(g);
          // Queued while the import that hung ran, `queued` lacks the files
          // that import read for the first time: those as they are now.
          if (
            hung &&
            queued &&
            sameTimes(hung, new Map([...stampsNow(hung.keys()), ...queued]))
          ) {
            return;
          }
          hungChecks.delete(g);
          let found: string[];
          // None when the import fails: the last ones may not hold.
          let warnings: string[] = [];
          try {
            const fresh = await importGraphic(root, g.dir);
            if (closed) return;
            missingChecks.delete(g);
            if (fresh.id !== g.id) {
              // Another graphic to the page, and its old id may be what
              // kept a folder out: discovery finds both again.
              renamed.add(g);
              rescan();
              return;
            }
            const name = nameOf(g);
            g.descriptor = fresh.descriptor;
            if (nameOf(g) !== name) dropList();
            g.dependencies = fresh.dependencies;
            // The import's own stamps, but a file's stamp as queued where
            // both have it: the import marks each file it imports outside
            // the folder as unknown, as it can't know their stamps from
            // before it; those it imported last time have them here, so
            // only a file it imports for the first time is checked once
            // more. Unless a later check is queued, which set its own.
            if (queued && g.seen === queued) {
              for (const [file, stamp] of queued) {
                if (fresh.seen.has(file)) fresh.seen.set(file, stamp);
              }
              g.seen = fresh.seen;
            }
            for (const file of g.dependencies) server.watcher.add(file);
            found = graphicProblems(fresh.descriptor, g.dir);
            warnings = graphicWarnings(fresh.descriptor);
            warn(g, warnings);
          } catch (error) {
            if (isMissingModule(error)) missingChecks.add(g);
            else missingChecks.delete(g);
            if (error instanceof ImportError && queued) {
              // The files the import had read, the one it hung in or failed
              // in perhaps among them, imported for the first time: an edit
              // to one checks it again, as to any file it imports (issue 1,
              // items 141 and 145). Stamped as read, so a page load imports
              // it again only once one changes.
              for (const [file, stamp] of error.loaded) {
                if (!g.dependencies.has(file)) {
                  g.dependencies.add(file);
                  server.watcher.add(file);
                }
                if (!queued.has(file)) queued.set(file, stamp);
              }
              if (error instanceof ImportTimeoutError)
                hungChecks.set(g, queued);
            }
            found = [(error as Error).message.replace(/^taktful: /, '')];
          }
          if (!closed && graphics.includes(g)) report(g, found, warnings);
        };
        checks.set(g.id, (checks.get(g.id) ?? Promise.resolve()).then(run));
      };
      for (const g of graphics) {
        for (const file of g.dependencies) server.watcher.add(file);
        check(g);
      }
      // Graphics added, removed or mended while the server runs: found again
      // as at start after a manifest.ts or graphic.ts under src/ (or in a
      // folder the `graphics` option lists) is added or removed, a folder
      // there is removed, a file changes anywhere under a folder left out,
      // or one outside it that its import had read, or a listed graphic gets
      // another id. A new graphic is checked as at start; one that can't be
      // listed is logged and left out, and one without its graphic.ts yet
      // waits for it. The harness's list is built again and the page
      // reloaded.
      //
      // A folder left out because its manifest's import did not finish in
      // time isn't imported again until a file under it, or one outside it
      // the import had read, changes (changedSince()): the import would most
      // likely hang again, keeping the page waiting as long once more and
      // one more Vite environment for good (importGraphic()). It stays left
      // out with its message meanwhile.
      const absRoot = normalizePath(resolve(root));
      const srcDir = `${absRoot}/src/`;
      /** The folders to look in, absolute, as each GraphicEntry has it. */
      const absolute = (dirs: string[]) =>
        dirs.map((dir) => normalizePath(resolve(root, dir)));
      /** Listed graphics whose manifest gives another id now. */
      const renamed = new Set<GraphicEntry>();
      /**
       * Has the watcher report what may mend a folder left out: the files
       * outside it that its import had read, and the folder itself when it
       * is outside the project. Watched until the server closes, as Vite
       * keeps watching the files the page loads: the watcher keeps one watch
       * per path, so letting go could close one a plugin or the page still
       * needs.
       */
      const watch = (left: LeftOut) => {
        for (const file of left.outside.keys()) server.watcher.add(file);
        if (!left.dir.startsWith(absRoot + '/') && left.dir !== absRoot) {
          server.watcher.add(left.dir);
        }
      };
      const warnNotListed = (left: LeftOut) =>
        logger.warn(`taktful: ${left.folder} not listed: ${left.why}`, {
          timestamp: true,
        });
      const notListed = (): NotListed[] =>
        [...leftOut.values()]
          .map(({ folder, kind, why }) => ({ folder, kind, why }))
          // By code unit, the same on every system.
          .sort((a, b) =>
            a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0
          );
      for (const left of leftOut.values()) {
        watch(left);
        warnNotListed(left);
      }
      let scanning = Promise.resolve();
      /**
       * A pass is queued and has not started: it will see what a later
       * event saw, so a burst of events makes one pass after the one
       * running, not one each (issue 1, item 122).
       */
      let waiting = false;
      const rescan = () => {
        if (waiting) return;
        waiting = true;
        scanning = scanning.then(async () => {
          waiting = false;
          if (closed) return;
          const before = JSON.stringify(notListed());
          // Relative, as at start, so messages name the folder as the
          // project does.
          const found = folders(root);
          const dirs = absolute(found);
          let listChanged = false;
          for (const g of [...graphics]) {
            // A folder the option lists stays in `dirs` without its files.
            const there = dirs.includes(g.dir) && existsSync(g.manifest);
            if (there && !renamed.has(g)) continue;
            renamed.delete(g);
            graphics.splice(graphics.indexOf(g), 1);
            results.delete(g.id);
            warned.delete(g.id);
            checks.delete(g.id);
            listChanged = true;
            logger.info(
              there
                ? `taktful: "${g.id}" has another id now`
                : `taktful: "${g.id}" is gone`,
              { timestamp: true }
            );
          }
          for (const dir of leftOut.keys()) {
            if (!dirs.includes(dir)) leftOut.delete(dir);
          }
          const tried = found.filter((_, i) => {
            const dir = dirs[i]!;
            if (graphics.some((g) => g.dir === dir)) return false;
            const left = leftOut.get(dir);
            return !left?.hung || changedSince(left);
          });
          const result = await findGraphics(root, tried, graphics, leftOut);
          if (closed) return;
          for (const left of result.leftOut) {
            // No warning for a manifest.ts without its graphic.ts, as there
            // is at start: here it is most likely a graphic being added, its
            // graphic.ts saved next (issue 1, item 110).
            if (!left.waiting && leftOut.get(left.dir)?.why !== left.why) {
              warnNotListed(left);
            }
            leftOut.set(left.dir, left);
            watch(left);
          }
          for (const g of result.found) {
            leftOut.delete(g.dir);
            graphics.push(g);
            for (const file of g.dependencies) server.watcher.add(file);
            logger.info(
              `taktful: found "${g.id}" in ${normalizePath(relative(root, g.dir))}`,
              { timestamp: true }
            );
            check(g);
            listChanged = true;
          }
          const now = notListed();
          if (JSON.stringify(now) !== before) {
            server.ws.send(NOT_LISTED_EVENT, now);
          }
          if (!listChanged) return;
          dropList();
          server.ws.send({ type: 'full-reload' });
        });
        // A folder removed while it was read: the next event finds again.
        scanning = scanning.catch((error: unknown) => {
          if (closed) return;
          logger.warn(
            `taktful: could not find the graphics again: ${(error as Error).message}`,
            { timestamp: true }
          );
        });
      };
      /**
       * Whether a file event can change which graphics there are: one under
       * a folder left out, or outside it that its import had read, a file
       * added where an import failed on one that was not there, or a graphic
       * folder added or removed.
       */
      const mayFind = (path: string, event: string) => {
        for (const left of leftOut.values()) {
          // Any file under it: a file its manifest imports, in a folder of
          // its own, may be what was broken.
          if (path.startsWith(left.dir + '/')) return true;
          if (left.outside.has(path)) return true;
          if (left.missing && event === 'add') return true;
        }
        const graphicFile =
          event !== 'change' && /\/(manifest|graphic)\.ts$/.test(path);
        if (options.graphics) {
          return absolute(options.graphics).some(
            (dir) =>
              (graphicFile && dirname(path) === dir) ||
              (event === 'unlinkDir' && `${dir}/`.startsWith(path + '/'))
          );
        }
        return (
          path.startsWith(srcDir) && (graphicFile || event === 'unlinkDir')
        );
      };
      const changed = (file: string, event: string) => {
        const path = normalizePath(resolve(file));
        for (const g of graphics) {
          const inDir =
            path.startsWith(g.dir + '/') &&
            !path.slice(g.dir.length + 1).includes('/');
          const mayMend = event === 'add' && missingChecks.has(g);
          if (inDir || g.dependencies.has(path) || mayMend) recheck(g);
        }
        if (mayFind(path, event)) rescan();
      };
      for (const event of ['change', 'add', 'unlink', 'unlinkDir'] as const) {
        server.watcher.on(event, (file: string) => changed(file, event));
      }
      /**
       * Whether the folders to look in differ from what discovery last saw:
       * a graphic folder neither listed nor left out, a listed one gone, or
       * one left out with a file under it, or one outside it that its import
       * had read, changed since (one changed while that import ran gets no
       * event that finds it again when it was new), or whose import failed
       * on a file that was not there. While a folder has failed so, each page
       * load imports it again, and each file added starts a new search
       * (mayFind()), until the folder is mended.
       * Vite's watcher reports nothing written into src/ in the first
       * milliseconds after the server listens, before it watches src/, so
       * a folder copied in then gets no event at all; each watcher.add()
       * fires its own "ready", so no event marks when that ends (issue 1,
       * item 121).
       */
      const unseen = () => {
        let dirs: string[];
        try {
          dirs = absolute(folders(root));
        } catch {
          // A folder removed while it was read: discovery says so.
          return true;
        }
        return (
          graphics.some(
            (g) => !dirs.includes(g.dir) || !existsSync(g.manifest)
          ) ||
          [...leftOut.values()].some(
            (left) => left.missing || changedSince(left)
          ) ||
          dirs.some(
            (dir) => !leftOut.has(dir) && !graphics.some((g) => g.dir === dir)
          )
        );
      };
      /**
       * Whether a file whose edit has `g` checked again (one in its folder
       * or one its manifest imports) was added, removed or changed since its
       * last check was queued: an edit Vite's watcher reported nothing for,
       * made in the first milliseconds after the server listens (see
       * unseen(); issue 1, item 123).
       */
      const edited = (g: GraphicEntry, stats: Map<string, string | null>) => {
        let now: Map<string, string>;
        try {
          now = fileTimes(g.dir, g.dependencies, stats);
        } catch {
          // The folder is gone: unseen() finds that.
          return false;
        }
        return !sameTimes(now, g.seen);
      };
      /**
       * Once the checks and the pass running or queued are done, and what
       * they started: a check that finds another id queues a pass.
       */
      const settled = async () => {
        let pass;
        do {
          pass = scanning;
          await pass;
          await Promise.all(checks.values());
        } while (pass !== scanning);
      };
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path !== PROBLEMS_PATH && path !== NOT_LISTED_PATH) return next();
        // The harness asks on every load, so a page load checks too. Each
        // file once, though graphics share it. One that failed on a missing
        // module at one of its two requests only: that import runs each time.
        const stats = new Map<string, string | null>();
        for (const g of graphics) {
          const mayMend = path === PROBLEMS_PATH && missingChecks.has(g);
          if (mayMend || edited(g, stats)) recheck(g);
        }
        // After the checks started by an edit, which also reloads the page.
        await settled();
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(
            path === PROBLEMS_PATH
              ? ({
                  revision,
                  graphics: Object.fromEntries(results),
                } satisfies ProblemsSnapshot)
              : notListed()
          )
        );
      });

      // Placeholder pictures for the image-paths in the harness's data form,
      // drawn here so they work offline and from any host the harness is
      // opened from. Dev only: not in the build, nor in `vite preview`.
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0] ?? '';
        if (!path.startsWith(PLACEHOLDER_PATH)) return next();
        const size = placeholderSize(path);
        if (!size) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(
            `taktful: a placeholder is ${PLACEHOLDER_PATH}<width>x<height>.svg, each 1 to ${PLACEHOLDER_MAX}\n`
          );
          return;
        }
        res.setHeader('Content-Type', 'image/svg+xml');
        // For a graphic that loads it with crossorigin (a canvas, WebGL).
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(placeholderSvg(size.width, size.height));
      });

      // The build puts public/ next to the graphics' modules, so a relative
      // path in the data (a GDD image-path) resolves against the module to a
      // file from public/. In dev the module is in the graphic's directory:
      // serve public/ under each graphic's directory too.
      const prefixes = () =>
        graphics.map((g) => '/' + normalizePath(relative(root, g.dir)) + '/');
      server.middlewares.use((req, res, next) => {
        if (!publicDir) return next();
        // A malformed escape is not a file here; Vite answers it.
        let url: string;
        try {
          url = decodeURIComponent(req.url?.split('?')[0] ?? '');
        } catch {
          return next();
        }
        const prefix = prefixes().find((p) => url.startsWith(p));
        if (!prefix) return next();
        if (existsSync(resolve(root, url.slice(1)))) return next();
        // Compared with forward slashes: resolve() gives backslashes on
        // Windows, where publicDir has forward ones.
        const file = normalizePath(
          resolve(publicDir, url.slice(prefix.length))
        );
        if (!file.startsWith(normalizePath(publicDir) + '/')) return next();
        if (!existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader(
          'Content-Type',
          contentTypes[extname(file).toLowerCase()] ??
            'application/octet-stream'
        );
        createReadStream(file).pipe(res);
      });

      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0];
        if (url !== '/' && url !== '/index.html') return next();
        // The page lists what discovery found: find again first if the
        // folders differ from what it saw, and wait for a pass running or
        // queued, so the page doesn't load the list a pass is changing.
        if (unseen()) rescan();
        await scanning;
        const html = await server.transformIndexHtml(
          req.url ?? '/',
          harnessHtml
        );
        res.setHeader('Content-Type', 'text/html');
        res.end(html);
      });
    },

    configurePreviewServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0];
        if (url === PREVIEW_RENDERER_PATH) {
          const { code } = await transformWithOxc(
            readFileSync(rendererSource, 'utf8'),
            rendererSource
          );
          res.setHeader('Content-Type', 'text/javascript');
          res.end(code);
          return;
        }
        if (url !== '/' && url !== '/index.html') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end(previewHtml);
      });
    },

    generateBundle(_options, bundle) {
      // TypeBox in the output means a graphic imports the schema helpers
      // some other way than through a manifest.ts replaced above.
      const typebox = /[\\/]node_modules[\\/](\.pnpm[\\/])?typebox[@\\/]/;
      // Modules not the project's: npm packages, and @taktful/schema and
      // taktful (whose taktful/schema re-exports it) as the build resolves
      // them, so a published build or a linked one is passed through and a
      // project's own packages/schema is not.
      const notTheProjects = (id: string) =>
        /[\\/]node_modules[\\/]/.test(id) ||
        [own.schemaPackage, own.front].some(
          (dir) => dir !== undefined && normalizePath(id).startsWith(dir)
        );
      const heavy = Object.values(bundle).filter(
        (file) =>
          file.type === 'chunk' &&
          Object.keys(file.modules).some((m) => typebox.test(m))
      );
      if (heavy.length > 0) {
        // The project's modules that lead to TypeBox.
        const through = new Set<string>();
        const seen = new Set<string>();
        const walk = (id: string) => {
          if (seen.has(id)) return;
          seen.add(id);
          if (!notTheProjects(id)) {
            through.add(
              normalizePath(relative(this.environment.config.root, id))
            );
            return;
          }
          for (const importer of this.getModuleInfo(id)?.importers ?? []) {
            walk(importer);
          }
        };
        for (const file of heavy) {
          if (file.type !== 'chunk') continue;
          for (const m of Object.keys(file.modules)) {
            if (typebox.test(m)) walk(m);
          }
        }
        this.warn(
          `taktful: TypeBox is in ${heavy.map((f) => f.fileName).join(', ')}, imported through ${[...through].sort().join(', ')}. ` +
            'A manifest.ts whose only export is the descriptor is replaced by it as JSON; ' +
            'import the schema helpers only there.'
        );
      }
      for (const g of graphics) {
        const chunk = Object.values(bundle).find(
          (file) =>
            file.type === 'chunk' &&
            file.isEntry &&
            file.facadeModuleId !== null &&
            normalizePath(file.facadeModuleId) === g.main
        );
        if (!chunk) this.error(`taktful: no entry chunk for "${g.id}"`);
        const manifest = toManifest(g.descriptor, {
          main: chunk.fileName,
          thumbnails: (thumbnails.get(g.id) ?? []).map((t) => ({
            file: this.getFileName(t.ref),
            resolution: t.resolution,
          })),
        });
        const problems = validateManifest(manifest);
        if (problems.length > 0) {
          this.error(
            `taktful: ${g.name}.ograf.json is not a valid OGraf manifest:\n  ${problems.join('\n  ')}`
          );
        }
        this.emitFile({
          type: 'asset',
          fileName: `${g.name}.ograf.json`,
          source: JSON.stringify(manifest, null, 2) + '\n',
        });
      }
      const root = this.environment.config.root;
      const list: GraphicList = {
        graphics: graphics
          .map((g) => ({
            id: g.id,
            folder: normalizePath(relative(root, g.dir)),
          }))
          // By code unit, the same on every system.
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      };
      this.emitFile({
        type: 'asset',
        fileName: GRAPHIC_LIST,
        source: JSON.stringify(list, null, 2) + '\n',
      });
    },
  };
}

export default taktful;
