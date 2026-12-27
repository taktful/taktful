// Writes template/, the project `npm create taktful` makes, from
// examples/starter: its graphic, tests and configs, with a package.json
// that names this package's version of taktful instead of workspace:*, and
// a tsconfig.json that stands alone instead of extending the repository's.
// Left out: the screenshot baselines, drawn with the fonts of CI's runner,
// which a new project writes on its own machine.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const workspace = join(here, '../..');
const starter = join(workspace, 'examples/starter');
const template = join(here, 'template');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const { version } = readJson(join(here, 'package.json'));

rmSync(template, { recursive: true, force: true });
for (const entry of ['src', 'tests', 'vite.config.ts', 'playwright.config.ts'])
  cpSync(join(starter, entry), join(template, entry), {
    recursive: true,
    filter: (from) => !basename(from).endsWith('-snapshots'),
  });

const starterPkg = readJson(join(starter, 'package.json'));
const pin = (deps) =>
  Object.fromEntries(
    Object.entries(deps ?? {})
      .map(([name, range]) => [
        name,
        range.startsWith('workspace:') ? version : range,
      ])
      .sort(([a], [b]) => a.localeCompare(b))
  );
const pkg = {
  name: 'taktful-project',
  private: true,
  version: '0.0.0',
  type: 'module',
  scripts: starterPkg.scripts,
  ...(starterPkg.dependencies && {
    dependencies: pin(starterPkg.dependencies),
  }),
  devDependencies: pin(starterPkg.devDependencies),
};
writeFileSync(
  join(template, 'package.json'),
  JSON.stringify(pkg, null, 2) + '\n'
);

const base = readJson(join(workspace, 'tsconfig.base.json'));
const own = readJson(join(starter, 'tsconfig.json'));
const tsconfig = {
  compilerOptions: { ...base.compilerOptions, ...own.compilerOptions },
  include: own.include,
};
writeFileSync(
  join(template, 'tsconfig.json'),
  JSON.stringify(tsconfig, null, 2) + '\n'
);

writeFileSync(
  join(template, 'README.md'),
  `# A taktful project

One graphic, \`text-box\` in \`src/text-box/\`: a box of text that slides in.
Every folder under \`src/\` with a \`manifest.ts\` is a graphic.

\`\`\`sh
npm install
npx playwright install chromium  # the browser the tests run in
npm run dev                      # the dev server, http://localhost:4410
npm run build                    # dist/, the folder a renderer opens
npm run test:e2e                 # builds, then runs the tests
\`\`\`

One test compares a screenshot of the graphic on air with
\`tests/text-box.spec.ts-snapshots/\`. The project has none yet: the first
run writes it with this machine's fonts, and that test fails once. Write it
before the first run:

\`\`\`sh
npm run test:e2e -- --update-snapshots=all text-box
\`\`\`

The docs: [Your first graphic](https://taktful.github.io/taktful/#/first-graphic)
goes through the files in this project. Source:
https://github.com/taktful/taktful
`
);

// npm leaves .gitignore files out of a package: the CLI renames this one.
writeFileSync(
  join(template, '_gitignore'),
  ['node_modules', 'dist', 'test-results', 'playwright-report', ''].join('\n')
);
