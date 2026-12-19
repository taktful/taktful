import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  createProject,
  nextSteps,
  packageManagerOf,
  packageName,
  cdCommand,
  templateDir,
} from '../src/create.ts';

const here = fileURLToPath(new URL('..', import.meta.url));
const starter = join(here, '../../examples/starter');
const cli = join(here, 'src/index.ts');
const ownVersion = JSON.parse(
  readFileSync(join(here, 'package.json'), 'utf8')
).version;

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).replaceAll('\\', '/'))
    .sort();

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'create-taktful-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('createProject', () => {
  test('copies the starter, without its screenshots, node_modules or dist', () => {
    const dir = join(tmp, 'My Graphics');
    createProject(dir);
    const starterFiles = [
      ...['src', 'tests'].flatMap((d) =>
        filesIn(join(starter, d))
          .filter((f) => !f.includes('-snapshots/'))
          .map((f) => `${d}/${f}`)
      ),
      'vite.config.ts',
      'playwright.config.ts',
    ];
    expect(filesIn(dir)).toEqual(
      [
        ...starterFiles,
        '.gitignore',
        'README.md',
        'package.json',
        'tsconfig.json',
      ].sort()
    );
    for (const f of starterFiles)
      expect(readFileSync(join(dir, f)), f).toEqual(
        readFileSync(join(starter, f))
      );
  });

  test('names the package after the folder and pins taktful at its own version', () => {
    const dir = join(tmp, 'My Graphics');
    createProject(dir);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const starterPkg = JSON.parse(
      readFileSync(join(starter, 'package.json'), 'utf8')
    );
    expect(pkg.name).toBe('my-graphics');
    expect(pkg.private).toBe(true);
    expect(pkg.scripts).toEqual(starterPkg.scripts);
    expect(pkg.devDependencies).toEqual({
      ...starterPkg.devDependencies,
      taktful: ownVersion,
    });
    expect(JSON.stringify(pkg)).not.toContain('workspace:');
  });

  test('the tsconfig stands alone, with the options the starter gets', () => {
    const dir = join(tmp, 'project');
    createProject(dir);
    const tsconfig = JSON.parse(
      readFileSync(join(dir, 'tsconfig.json'), 'utf8')
    );
    const base = JSON.parse(
      readFileSync(join(here, '../../tsconfig.base.json'), 'utf8')
    );
    expect(tsconfig.extends).toBeUndefined();
    expect(tsconfig.compilerOptions).toEqual({
      ...base.compilerOptions,
      types: ['node', 'vite/client'],
    });
    expect(tsconfig.include).toEqual([
      'src',
      'tests',
      'vite.config.ts',
      'playwright.config.ts',
    ]);
  });

  test('goes into an empty folder, not one with files', () => {
    const empty = join(tmp, 'empty');
    mkdirSync(empty);
    createProject(empty);
    expect(filesIn(empty)).toContain('package.json');

    const full = join(tmp, 'full');
    mkdirSync(full);
    writeFileSync(join(full, 'notes.txt'), 'mine');
    expect(() => createProject(full)).toThrow(/not empty/);
    expect(filesIn(full)).toEqual(['notes.txt']);
  });
});

test('packageName', () => {
  expect(packageName('/a/My Graphics!')).toBe('my-graphics');
  expect(packageName('graphics')).toBe('graphics');
  expect(packageName('/a/.hidden')).toBe('hidden');
  expect(packageName('/a/___')).toBe('taktful-project');
});

test('packageManagerOf', () => {
  expect(packageManagerOf('pnpm/12.14.0 npm/? node/v24.22.1')).toBe('pnpm');
  expect(packageManagerOf('yarn/4.9.0 npm/? node/v24.22.1')).toBe('yarn');
  expect(packageManagerOf('npm/11.6.0 node/v24.22.1')).toBe('npm');
  expect(packageManagerOf(undefined)).toBe('npm');
});

test('nextSteps', () => {
  expect(nextSteps('my-graphics', 'npm')).toEqual([
    'cd my-graphics',
    'npm install',
    'npx playwright install chromium',
    'npm run dev',
  ]);
  expect(nextSteps('sub/my_graphics.2', 'pnpm')).toEqual([
    'cd sub/my_graphics.2',
    'pnpm install',
    'pnpm exec playwright install chromium',
    'pnpm dev',
  ]);
  expect(nextSteps('.', 'npm')[0]).toBe('npm install');
  expect(nextSteps('My Graphics', 'npm')[0]).toBe('npm install');
});

test('cdCommand: a plain path, or none', () => {
  // Windows' relative() gives backslashes; every Windows shell takes /.
  expect(cdCommand('sub\\proj', '\\')).toBe('cd sub/proj');
  // Elsewhere a backslash is part of the name: no cd.
  expect(cdCommand('sub\\proj', '/')).toBeUndefined();
  expect(cdCommand('../x')).toBe('cd ../x');
  // What some shell would expand, split or read as an option.
  for (const dir of [
    '.',
    'My Graphics',
    'my$USER',
    'a `x` $(y)',
    "it's",
    '~x~',
    '-P',
    'sub/-P',
    '@acme',
    '%TEMP%',
    'C:\\work\\x',
    'x;y',
  ])
    for (const pathSep of ['/', '\\'] as const)
      expect(cdCommand(dir, pathSep), `${dir} (${pathSep})`).toBeUndefined();
  // What it prints, sh enters as it is.
  for (const dir of ['plain', 'a.b-c_d', '.hidden']) {
    mkdirSync(join(tmp, dir));
    expect(
      execFileSync('sh', ['-c', `${cdCommand(dir)} && pwd`], {
        cwd: tmp,
        encoding: 'utf8',
      }).trim()
    ).toBe(join(realpathSync(tmp), dir));
  }
});

describe('the command', () => {
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: tmp,
      encoding: 'utf8',
      env: { ...process.env, npm_config_user_agent: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  test('makes the project and prints the next steps', () => {
    const result = run(['my-graphics'], {
      npm_config_user_agent: 'pnpm/12.14.0 npm/? node/v24.22.1',
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      'Made a taktful project in my-graphics. Next:\n\n' +
        '  cd my-graphics\n' +
        '  pnpm install\n' +
        '  pnpm exec playwright install chromium\n' +
        '  pnpm dev\n\n'
    );
    expect(filesIn(join(tmp, 'my-graphics'))).toEqual(
      filesIn(templateDir)
        .map((f) => (f === '_gitignore' ? '.gitignore' : f))
        .sort()
    );
  });

  test('names a folder it cannot print a cd for, and leaves the cd out', () => {
    const result = run(['my$USER']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      'Made a taktful project in my$USER. Next, in that folder:\n\n' +
        '  npm install\n' +
        '  npx playwright install chromium\n' +
        '  npm run dev\n\n'
    );
  });

  test('refuses a folder with files, and leaves it as it was', () => {
    writeFileSync(join(tmp, 'notes.txt'), 'mine');
    const result = run(['.']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/is not empty/);
    expect(filesIn(tmp)).toEqual(['notes.txt']);
  });

  test('without a folder and no terminal to ask in, says so', () => {
    const result = run([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^No folder given/);
  });

  test('--help', () => {
    const result = run(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^Usage: npm create taktful \[folder\]/);
    expect(run(['--force', 'x']).stderr).toMatch(/^Unknown option --force/);
  });
});
