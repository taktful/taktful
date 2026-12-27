// Checks what `pnpm release:publish` would publish, on the packed packages
// rather than the workspace: builds and packs the packages into a folder
// under the system's temporary folder (outside this workspace's
// node_modules ancestry), checks the packed package.json files and what
// they hold, makes a project there with the packed create-taktful, installs
// the tarballs into it, and in it
//
// - loads a vite.config.ts that imports taktful/vite with Node's own loader
//   (Node strips no types under node_modules);
// - checks that the project is examples/starter, with taktful at this
//   version;
// - builds it and compares what its graphic loads in real and in non-real
//   time with the starter's build in the workspace;
// - type-checks it, every entry of every package and the examples in the
//   packages' READMEs against the published .d.ts files. Every package but
//   create-taktful must have one;
// - serves the dev harness;
// - runs the starter's Playwright suite in Chromium. Its screenshots are
//   compared only in CI: the baselines are Linux's, drawn with the fonts
//   of CI's e2e job, so elsewhere the suite runs with --ignore-snapshots.
//
// Third-party packages come from the pnpm store where it has them, else
// from the registry (--prefer-offline). Not --offline: with the store but
// not the registry's metadata for a platform package, pnpm skips the
// optional dependency and succeeds, and Vite then has no Rolldown binding
// (as on CI's runner). TAKTFUL_PORT_OFFSET moves the ports, as in the
// workspace. --keep leaves the folder in place.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspace = dirname(dirname(fileURLToPath(import.meta.url)));
const keep = process.argv.includes('--keep');

/** The published packages, by folder in packages/. */
const packages = readdirSync(join(workspace, 'packages')).filter((name) =>
  existsSync(join(workspace, 'packages', name, 'package.json'))
);

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const manifests = Object.fromEntries(
  packages.map((name) => [
    name,
    readJson(join(workspace, 'packages', name, 'package.json')),
  ])
);
const version = manifests.taktful.version;
/** The packages whose README has no TypeScript example: a command only. */
const withoutExamples = ['create-taktful'];

/**
 * The blocks fenced as ts or typescript in a Markdown text, and those it does
 * not read: one that is tsx, mts or cts, starts on a list item's or a quote's
 * own line, or is never closed.
 */
function typescriptBlocks(markdown) {
  const blocks = [];
  const unread = [];
  let open;
  markdown.split(/\r?\n/).forEach((text, i) => {
    const [, before, mark, info] =
      /^((?:[ \t>*+-]|\d+[.)])*)(`{3,}|~{3,})([^`]*)$/.exec(text) ?? [];
    if (!open) {
      if (mark) {
        const language = info.trim().toLowerCase();
        open = { line: i + 1, before, mark, language, lines: [] };
      }
    } else if (
      mark?.startsWith(open.mark) &&
      info.trim() === '' &&
      /^[ \t>]*$/.test(before)
    ) {
      if (/^(ts|typescript|tsx|mts|cts)\b/.test(open.language)) {
        if (!/^(ts|typescript)\b/.test(open.language) || open.before.trim()) {
          const why = `the check does not read this ${open.language} example`;
          unread.push({ line: open.line, why });
        } else {
          const code = open.lines.map((l) => `${l}\n`).join('');
          blocks.push({ line: open.line, code });
        }
      }
      open = undefined;
    } else {
      // Without the fence's own indentation.
      open.lines.push(
        text.startsWith(open.before) ? text.slice(open.before.length) : text
      );
    }
  });
  if (open) unread.push({ line: open.line, why: 'the fence is not closed' });
  return { blocks, unread };
}

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}`
    );
  }
  return result;
}

const problems = [];
const expect = (ok, message) => {
  if (!ok) problems.push(message);
};
/** Stops the check after a step that found problems, before the next. */
class Stopped extends Error {}
const stopOnProblems = () => {
  if (problems.length > 0) throw new Stopped();
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'taktful-release-')));
const tarballs = join(root, 'tarballs');
const project = join(root, 'project');
console.log(`Release check in ${root}`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!keep) rmSync(root, { recursive: true, force: true });
    process.exit(1);
  });
}

try {
  // 1. Build and pack.
  run('pnpm', ['-r', '--filter', './packages/*', 'build'], { cwd: workspace });
  mkdirSync(tarballs);
  for (const name of packages) {
    run('pnpm', ['pack', '--pack-destination', tarballs], {
      cwd: join(workspace, 'packages', name),
      stdio: ['inherit', 'ignore', 'inherit'],
    });
  }
  const tarball = (name) =>
    join(
      tarballs,
      `${manifests[name].name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
    );

  /** The file a package's packed package.json names for a command. */
  const bin = (name) =>
    (manifests[name].publishConfig?.bin ?? manifests[name].bin)[name];

  // 2. What the tarballs hold.
  console.log('\n## The packed packages');
  const published = new Set(packages.map((name) => manifests[name].name));
  for (const name of packages) {
    const file = tarball(name);
    const unpackedDir = join(root, 'unpacked', name);
    mkdirSync(unpackedDir, { recursive: true });
    run('tar', ['-xzf', file, '-C', unpackedDir], { stdio: 'ignore' });
    const contents = join(unpackedDir, 'package');
    const files = readdirSync(contents, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(contents, join(entry.parentPath, entry.name)).replaceAll(
          '\\',
          '/'
        )
      )
      .sort();
    const sizes = files.map((f) => statSync(join(contents, f)).size);
    const unpacked = sizes.reduce((sum, size) => sum + size, 0);
    const packed = statSync(file).size;
    console.log(
      `${manifests[name].name}@${version}: ${files.length} files, ${packed} B packed, ${unpacked} B unpacked`
    );
    files.forEach((f, i) => console.log(`  ${f} (${sizes[i]} B)`));
    const pkg = readJson(join(contents, 'package.json'));
    const label = manifests[name].name;
    expect(pkg.version === version, `${label}: version ${pkg.version}`);
    expect(pkg.private === undefined, `${label}: private`);
    expect(pkg.license === 'UNLICENSED', `${label}: license ${pkg.license}`);
    for (const field of ['description', 'homepage'])
      expect(
        typeof pkg[field] === 'string' && pkg[field].trim() !== '',
        `${label}: no ${field}`
      );
    expect(files.includes('README.md'), `${label}: no README.md`);
    expect(
      !JSON.stringify(pkg).includes('workspace:'),
      `${label}: a workspace: range in the packed package.json`
    );
    for (const field of ['dependencies', 'peerDependencies']) {
      for (const [dep, range] of Object.entries(pkg[field] ?? {})) {
        if (published.has(dep)) {
          expect(range === version, `${label}: ${field}.${dep} is ${range}`);
        }
      }
    }
    expect(
      same(Object.keys(pkg.exports), Object.keys(manifests[name].exports)),
      `${label}: the packed exports name other entries than the workspace's`
    );
    for (const [entry, target] of Object.entries(pkg.exports)) {
      const paths =
        typeof target === 'string' ? [target] : Object.values(target);
      for (const path of paths) {
        expect(
          files.includes(path.replace(/^\.\//, '')),
          `${label}: exports["${entry}"] names ${path}, not in the tarball`
        );
      }
      if (entry === './package.json') continue;
      // The JavaScript tsc emits from the source the workspace runs.
      const source = manifests[name].exports[entry];
      expect(
        typeof target === 'object' &&
          target.default ===
            source.replace(/^\.\/src\/(.+)\.ts$/, './dist/$1.js') &&
          target.types ===
            source.replace(/^\.\/src\/(.+)\.ts$/, './dist/$1.d.ts'),
        `${label}: exports["${entry}"] is ${JSON.stringify(target)}, not what tsc emits from ${source}`
      );
    }
    const stray = files.filter(
      (f) =>
        !/^(package\.json|README\.md|dist\/.+\.(js|d\.ts|css)|ograf-schemas\/.+)$/.test(
          f
        ) && !(name === 'create-taktful' && f.startsWith('template/'))
    );
    for (const [command, path] of Object.entries(pkg.bin ?? {})) {
      expect(
        files.includes(path.replace(/^\.\//, '')) && path.endsWith('.js'),
        `${label}: bin ${command} is ${path}, not JavaScript in the tarball`
      );
    }
    expect(stray.length === 0, `${label}: ships ${stray.join(', ')}`);
    // What is loaded at run time and is not TypeScript.
    const assets = {
      vite: ['dist/harness/harness.css'],
      schema: ['ograf-schemas/LICENSE', 'ograf-schemas/graphics/schema.json'],
      'create-taktful': [
        'dist/index.js',
        'template/package.json',
        'template/_gitignore',
        'template/src/text-box/manifest.ts',
      ],
    };
    for (const asset of assets[name] ?? []) {
      expect(files.includes(asset), `${label}: no ${asset}`);
    }
  }

  // The tarballs are wrong: installing them would only fail later, less
  // clearly.
  stopOnProblems();

  // 3. A project that create-taktful makes, on only the tarballs.
  console.log('\n## A project from create-taktful, on the tarballs');
  const starter = join(workspace, 'examples/starter');
  const starterPkg = readJson(join(starter, 'package.json'));
  const devVersion = (dep) =>
    starterPkg.devDependencies[dep] ?? manifests.vite.devDependencies[dep];
  run(
    'node',
    [
      join(root, 'unpacked/create-taktful/package', bin('create-taktful')),
      'project',
    ],
    { cwd: root }
  );
  // The starter's files, less its screenshots, and the project's own.
  const filesUnder = (dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
      );
  const made = filesUnder(project).sort();
  const expected = [
    ...['src', 'tests'].flatMap((dir) =>
      filesUnder(join(starter, dir))
        .filter((f) => !f.includes('-snapshots/'))
        .map((f) => `${dir}/${f}`)
    ),
    'vite.config.ts',
    'playwright.config.ts',
    '.gitignore',
    'README.md',
    'package.json',
    'tsconfig.json',
  ].sort();
  expect(
    same(made, expected),
    `create-taktful made ${made.join(', ')}, not ${expected.join(', ')}`
  );
  const madePkg = readJson(join(project, 'package.json'));
  const pinned = Object.fromEntries(
    Object.entries(starterPkg.devDependencies).map(([dep, range]) => [
      dep,
      range.startsWith('workspace:') ? version : range,
    ])
  );
  expect(
    madePkg.name === 'project' &&
      same(madePkg.scripts, starterPkg.scripts) &&
      same(
        Object.entries(madePkg.devDependencies).sort(),
        Object.entries(pinned).sort()
      ) &&
      madePkg.dependencies === undefined,
    `create-taktful's package.json is ${JSON.stringify(madePkg)}`
  );
  stopOnProblems();
  const fileOf = (name) => `file:${tarball(name)}`;
  /**
   * The project in `dir` installed: with a package.json of `dependencies`
   * and the starter's tools, or without, the one in `dir`. The packages
   * it and they depend on come from the tarballs, not the registry (pnpm's
   * overrides; JSON is YAML).
   */
  const installProject = (dir, dependencies) => {
    mkdirSync(dir, { recursive: true });
    if (dependencies)
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify(
          {
            name: `taktful-release-check-${relative(root, dir)}`,
            private: true,
            type: 'module',
            dependencies,
            devDependencies: Object.fromEntries(
              ['vite', '@playwright/test', 'typescript', '@types/node'].map(
                (dep) => [dep, devVersion(dep)]
              )
            ),
          },
          null,
          2
        )
      );
    writeFileSync(
      join(dir, 'pnpm-workspace.yaml'),
      JSON.stringify({
        packages: [],
        overrides: Object.fromEntries(
          packages
            .filter((name) => !(dependencies && name === 'taktful'))
            .map((name) => [manifests[name].name, fileOf(name)])
        ),
      })
    );
    const install = (flag) =>
      spawnSync('pnpm', ['install', flag], {
        cwd: dir,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      }).status === 0;
    if (!install('--prefer-offline')) throw new Error('pnpm install failed');
  };
  // What a project on taktful installs: taktful, Vite and Playwright.
  installProject(project);
  for (const name of ['taktful', '@taktful/core', '@taktful/vite']) {
    const dir = realpathSync(join(project, 'node_modules', '.pnpm'));
    expect(
      readdirSync(dir).some((d) =>
        d.startsWith(`${name.replace('/', '+')}@file`)
      ),
      `${name} is not installed from its tarball`
    );
  }

  const projectRequire = createRequire(join(project, 'package.json'));
  const vite = await import(pathToFileURL(projectRequire.resolve('vite')));

  // 4. Node's own loader: vite.config.ts with its types stripped, then
  // taktful/vite from node_modules, where Node strips none.
  console.log("\n## vite.config.ts with Node's loader");
  const loaded = await vite.loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(project, 'vite.config.ts'),
    project,
    'silent',
    undefined,
    'native'
  );
  const pluginNames = (loaded?.config.plugins ?? []).flat().map((p) => p?.name);
  console.log(`plugins: ${pluginNames.join(', ')}`);
  expect(
    pluginNames.some((n) => n?.startsWith('taktful')),
    'vite.config.ts loaded no taktful plugin'
  );

  // 5. The split, on the tarballs and in the workspace.
  console.log('\n## What text-box loads');
  const outputOf = async (viteModule, dir) =>
    (
      await viteModule.build({
        root: dir,
        logLevel: 'silent',
        build: { write: false },
      })
    ).output.filter((f) => f.type === 'chunk');
  const chunkName = (fileName) =>
    /(?:^|\/)chunks\/([^/]+)\.[^./]+\.mjs$/.exec(fileName)?.[1] ?? fileName;
  const loads = (chunks, entry) => {
    const chunk = (fileName) => chunks.find((c) => c.fileName === fileName);
    const closure = (from) => {
      const seen = new Set();
      const walk = (fileName) => {
        if (seen.has(fileName)) return;
        seen.add(fileName);
        for (const next of chunk(fileName).imports) walk(next);
      };
      from.forEach(walk);
      return seen;
    };
    const statics = closure([entry]);
    const adds = [
      ...closure([...statics].flatMap((f) => chunk(f).dynamicImports)),
    ].filter((f) => !statics.has(f));
    const bytes = (files) =>
      [...files].reduce((sum, f) => sum + Buffer.byteLength(chunk(f).code), 0);
    return {
      realtime: [...statics].map(chunkName).sort(),
      nonRealtimeAdds: adds.map(chunkName).sort(),
      realtimeBytes: bytes(statics),
      addedBytes: bytes(adds),
    };
  };
  const packedChunks = await outputOf(vite, project);
  const workspaceVite = await import(
    pathToFileURL(createRequire(join(starter, 'package.json')).resolve('vite'))
  );
  const workspaceChunks = await outputOf(workspaceVite, starter);
  const packedLoads = loads(packedChunks, 'text-box.mjs');
  const workspaceLoads = loads(workspaceChunks, 'text-box.mjs');
  console.log('tarballs: ', JSON.stringify(packedLoads));
  console.log('workspace:', JSON.stringify(workspaceLoads));
  expect(
    same(packedLoads.realtime, ['runtime', 'tempo', 'text-box.mjs']),
    `a real-time load of text-box loads ${packedLoads.realtime.join(', ')}`
  );
  expect(
    same(packedLoads.nonRealtimeAdds, [
      'rolldown-runtime',
      'runtime-export',
      'tempo-export',
    ]),
    `a non-real-time load of text-box adds ${packedLoads.nonRealtimeAdds.join(', ')}`
  );
  expect(
    same(packedLoads.realtime, workspaceLoads.realtime) &&
      same(packedLoads.nonRealtimeAdds, workspaceLoads.nonRealtimeAdds),
    'text-box loads other chunks on the tarballs than in the workspace'
  );
  // Each group holds the published modules it is for.
  const modulesOf = (name) =>
    Object.keys(
      packedChunks.find((c) => chunkName(c.fileName) === name)?.modules ?? {}
    );
  for (const [group, module] of [
    ['runtime-export', '/@taktful/core/dist/plan.js'],
    ['runtime-export', '/@taktful/core/dist/schedule.js'],
    ['tempo-export', '/@taktful/tempo-adapter/dist/export.js'],
    ['runtime', '/@taktful/core/dist/controller.js'],
    ['tempo', '/@taktful/tempo/dist/index.js'],
  ]) {
    expect(
      modulesOf(group).some((id) => id.endsWith(module)),
      `${group} does not hold ${module}`
    );
  }
  expect(
    !packedChunks.some((c) =>
      Object.keys(c.modules).some((id) =>
        /node_modules\/(@taktful\/[^/]+|taktful)\/src\//.test(id)
      )
    ),
    "the build on the tarballs holds a module from a package's src/"
  );

  // 6. Types, against the published .d.ts files.
  console.log('\n## Types');
  const entries = packages.flatMap((name) =>
    Object.keys(manifests[name].exports)
      .filter((entry) => entry !== './package.json')
      .map((entry) => manifests[name].name + entry.slice(1))
  );
  // The project with the tsconfig.json create-taktful gives it, then as
  // the check sees it: the published .d.ts files checked too.
  run('pnpm', ['run', 'check'], { cwd: project });
  const tsconfig = (include) =>
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          lib: ['ES2023', 'DOM', 'DOM.Iterable'],
          module: 'ESNext',
          moduleResolution: 'bundler',
          allowImportingTsExtensions: true,
          noEmit: true,
          strict: true,
          skipLibCheck: false,
          types: ['node', 'vite/client'],
        },
        include,
      },
      null,
      2
    );
  writeFileSync(
    join(project, 'tsconfig.json'),
    tsconfig(['src', 'tests', 'vite.config.ts', 'playwright.config.ts'])
  );
  run('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json'], { cwd: project });
  // Every entry of every package, from a project that depends on all of them.
  const typesProject = join(root, 'entries');
  installProject(typesProject, {
    ...Object.fromEntries(
      packages.map((name) => [manifests[name].name, fileOf(name)])
    ),
    gsap: manifests['gsap-adapter'].devDependencies.gsap,
  });
  writeFileSync(
    join(typesProject, 'entries.ts'),
    entries
      .map((specifier, i) => `import type * as Entry${i} from '${specifier}';`)
      .join('\n') +
      `\nexport type Entries = [${entries.map((_, i) => `typeof Entry${i}`).join(', ')}];\n`
  );
  // The TypeScript examples in the packed READMEs, a folder per package. A
  // block whose first line is a comment with a path is that file, so one
  // block can import another. They are type-checked, not run, and tempo's and
  // GSAP's tweens take any key, so a misspelt property passes.
  const examples = [];
  for (const name of packages) {
    const readme = `${manifests[name].name}'s README.md`;
    const { blocks, unread } = typescriptBlocks(
      readFileSync(join(root, 'unpacked', name, 'package/README.md'), 'utf8')
    );
    console.log(`${readme}: ${blocks.length} TypeScript examples`);
    for (const { line, why } of unread) {
      problems.push(`${readme}, line ${line}: ${why}`);
    }
    expect(
      blocks.length > 0 || withoutExamples.includes(name),
      `${readme} has no TypeScript example`
    );
    const folder = join(typesProject, 'readmes', name);
    blocks.forEach(({ line, code }, i) => {
      const path =
        code.match(/^\/\/ ([\w./-]+\.ts)[ \t]*\n/)?.[1] ??
        `example-${i + 1}.ts`;
      const file = resolve(folder, path);
      if (!file.startsWith(folder + sep)) {
        problems.push(`${readme}, line ${line}: ${path} is outside its folder`);
      } else if (examples.includes(file)) {
        problems.push(`${readme}, line ${line}: a second ${path}`);
      } else {
        examples.push(file);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, code);
      }
    });
  }
  // Each by its path: a folder would leave out names that start with a dot.
  writeFileSync(
    join(typesProject, 'tsconfig.json'),
    tsconfig([
      'entries.ts',
      ...examples.map((file) => relative(typesProject, file)),
    ])
  );
  run('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json'], { cwd: typesProject });

  // 7. The dev harness, from dist/harness/.
  console.log('\n## The dev harness');
  const server = await vite.createServer({
    root: project,
    logLevel: 'silent',
    server: { port: 0, strictPort: false, hmr: false },
    // No dependency optimizing: it goes on writing node_modules/.vite
    // after the server closes, into a folder the check then removes.
    optimizeDeps: { noDiscovery: true },
  });
  try {
    await server.listen();
    const base = server.resolvedUrls.local[0];
    const page = await (await fetch(base)).text();
    const script = /<script type="module" src="([^"]+harness\/main\.js)"/.exec(
      page
    )?.[1];
    expect(script, 'the dev page loads no harness/main.js');
    if (script) {
      const harness = await fetch(new URL(script, base));
      const code = await harness.text();
      expect(harness.ok, `the harness answers ${harness.status}`);
      const css = /import\s*["']([^"']+harness\.css[^"']*)["']/.exec(code)?.[1];
      expect(css, 'the harness imports no harness.css');
      if (css) {
        const style = await fetch(new URL(css, new URL(script, base)));
        expect(style.ok, `harness.css answers ${style.status}`);
      }
      console.log(`${script}: ${harness.status}, ${code.length} B`);
    }
  } finally {
    await server.close();
  }

  // 8. The starter's specs in Chromium, on the tarballs.
  console.log("\n## The starter's Playwright suite");
  run('pnpm', ['exec', 'vite', 'build'], { cwd: project });
  // create-taktful leaves the baselines out: a new project draws its own.
  cpSync(
    join(starter, 'tests/text-box.spec.ts-snapshots'),
    join(project, 'tests/text-box.spec.ts-snapshots'),
    { recursive: true }
  );
  const snapshots = process.env.CI ? [] : ['--ignore-snapshots'];
  if (snapshots.length > 0) {
    console.log(
      "Not in CI: screenshots not compared (the baselines are Linux's, with CI's fonts)."
    );
  }
  run('pnpm', ['exec', 'playwright', 'test', ...snapshots], { cwd: project });
} catch (error) {
  // A step that threw: say so, then what the steps before it found.
  if (!(error instanceof Stopped)) {
    console.error(error);
    problems.push(`stopped by an error: ${error.message ?? error}`);
  }
} finally {
  if (keep) console.log(`\nKept ${root}`);
  else rmSync(root, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(`\nThe release check failed:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('\nThe release check passed.');
