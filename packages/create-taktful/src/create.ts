import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The project this package makes: examples/starter, copied into template/
 * by scripts/template.mjs when the package is built.
 */
export const templateDir = fileURLToPath(
  new URL('../template/', import.meta.url)
);

/**
 * A package name from a folder name: lower case, and what npm doesn't
 * allow in a name made a hyphen.
 */
export function packageName(dir: string): string {
  const name = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9._~-]+/g, '-')
    .replace(/^[._-]+|-+$/g, '');
  return name || 'taktful-project';
}

/** Throws when `dir` holds files: a new project goes in an empty folder. */
export function checkEmpty(dir: string): void {
  if (existsSync(dir) && readdirSync(dir).length > 0)
    throw new Error(`${dir} is not empty`);
}

/**
 * Makes a project in `dir` from the template: copies it, names the package
 * and renames _gitignore to .gitignore.
 */
export function createProject(dir: string): void {
  checkEmpty(dir);
  if (!existsSync(join(templateDir, 'package.json')))
    throw new Error(
      `No template in ${templateDir}: run the package's build first`
    );
  cpSync(templateDir, dir, { recursive: true });
  renameSync(join(dir, '_gitignore'), join(dir, '.gitignore'));
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  pkg.name = packageName(dir);
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** The package manager that ran this, from npm_config_user_agent. */
export function packageManagerOf(userAgent = ''): PackageManager {
  const tool = userAgent.split('/')[0];
  return tool === 'pnpm' || tool === 'yarn' || tool === 'bun' ? tool : 'npm';
}

/**
 * `cd <dir>` when every shell a user may paste it into reads `dir` as it
 * is: letters, digits, `_`, `.` and `-` (not first) in parts joined by `/`,
 * which cmd.exe, PowerShell and Git Bash also take for Windows' `\\`. Otherwise
 * undefined: no quoting is literal in all of POSIX shells, cmd.exe and
 * PowerShell, so the message names the folder instead.
 */
export function cdCommand(dir: string, pathSep = sep): string | undefined {
  if (dir === '.') return undefined;
  // On Windows `\\` separates; elsewhere it is part of a name.
  const path = pathSep === '\\' ? dir.replaceAll('\\', '/') : dir;
  return /^[\w.][\w.-]*(\/[\w.][\w.-]*)*$/.test(path)
    ? `cd ${path}`
    : undefined;
}

/** The commands that install, set up and start a new project. */
export function nextSteps(dir: string, pm: PackageManager): string[] {
  const exec = { npm: 'npx', pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx' }[pm];
  const run = pm === 'pnpm' || pm === 'yarn' ? pm : `${pm} run`;
  const cd = cdCommand(dir);
  return [
    ...(cd ? [cd] : []),
    `${pm} install`,
    `${exec} playwright install chromium`,
    `${run} dev`,
  ];
}
