// Helpers for the page tests that read pages and files in Node.

import { readdirSync, readFileSync } from 'node:fs';

export const pagesDir = new URL('../pages/', import.meta.url);

export function pageSource(slug: string): string {
  return readFileSync(new URL(`${slug}.html`, pagesDir), 'utf8');
}

export function unescapeHtml(html: string): string {
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** The `<pre><code …>` blocks of a page: their attributes and text. */
export function codeBlocks(html: string): { lang?: string; text: string }[] {
  return [...html.matchAll(/<pre><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g)].map(
    (m) => ({
      lang: m[1]!.match(/data-lang="([^"]*)"/)?.[1],
      text: unescapeHtml(m[2]!.replace(/<[^>]*>/g, '')),
    })
  );
}

// Until the packages are published, no page may tell a reader to install
// one: an unrelated `taktful` is on npm, so the install would succeed and the
// import fail. The path that works is the repository (Your first graphic).

const TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const FLAG_WITH_VALUE = new Set(['--filter', '-F', '-C', '--dir']);

/** The commands of a shell block that install a package. */
export function installCommands(sh: string): string[] {
  const bad: string[] = [];
  for (const command of sh.split(/\n|;|&&|\|\||\|/)) {
    const words = command
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^[^\w@./:-]+|[^\w@./:-]+$/g, ''))
      .filter(Boolean);
    // `NAME=value` words before the command set its environment, and
    // `env` runs what follows them.
    let start = 0;
    while (
      start < words.length &&
      (/^[A-Za-z_]\w*=/.test(words[start]!) || words[start] === 'env')
    )
      start++;
    const [tool, ...rest] = words.slice(start);
    if (!tool) continue;
    if (tool === 'npx' || tool === 'bunx') {
      bad.push(command.trim());
      continue;
    }
    if (!TOOLS.has(tool)) continue;
    let i = 0;
    while (i < rest.length && rest[i]!.startsWith('-')) {
      i += FLAG_WITH_VALUE.has(rest[i]!) ? 2 : 1;
    }
    const sub = rest[i];
    const names = rest.slice(i + 1).filter((w) => !w.startsWith('-'));
    if (sub === 'add' || sub === 'dlx') bad.push(command.trim());
    else if (sub === 'install' || sub === 'i') {
      // `pnpm install` with no name installs the workspace; npm's installs
      // into wherever it is run.
      if (tool === 'npm' || names.length) bad.push(command.trim());
    }
  }
  return bad;
}

const PROSE_INSTALL =
  /\b(npm (install|i|add)|pnpm (add|dlx)|yarn (add|dlx)|npx|bunx)\b/g;

/** Install commands in a page's text outside its shell blocks. */
export function proseInstalls(html: string): string[] {
  const text = unescapeHtml(
    html
      .replace(/<pre><code data-lang="sh">[\s\S]*?<\/code><\/pre>/g, ' ')
      .replace(/<[^>]*>/g, ' ')
  ).replace(/\s+/g, ' ');
  return [...text.matchAll(PROSE_INSTALL)].map((m) => m[0]);
}

// What a page's code imports: the bare specifiers of `import`, `export … from`
// and `import()`. Relative imports, asset imports (`?url`, `?inline`,
// `?raw`) and `node:*` don't count.

const IMPORT_FORMS = [
  /\bimport\s+(?:type\s+)?(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*\s*as\s+[\w$]+)?\s*from\s*(['"])([^'"\n]+)\1/g,
  /\bimport\s*(['"])([^'"\n]+)\1/g,
  /\bexport\s+(?:type\s+)?(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"\n]+)\1/g,
  /\bimport\(\s*(['"])([^'"\n]+)\1/g,
];

/** Every specifier a source imports, relative ones included. */
export function allSpecifiers(src: string): string[] {
  const out = new Set<string>();
  for (const form of IMPORT_FORMS)
    for (const m of src.matchAll(form)) out.add(m[2]!);
  return [...out];
}

/** The specifiers that count for a page's imports line. */
export function bareSpecifiers(src: string): string[] {
  return allSpecifiers(src).filter(
    (s) =>
      !s.startsWith('.') &&
      !s.startsWith('/') &&
      !s.startsWith('node:') &&
      !s.includes('?')
  );
}

/** The names each `import { … } from 'x'` of a source brings in, by `x`. */
export function importedNames(src: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of src.matchAll(
    /\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g
  )) {
    const names = out.get(m[2]!) ?? new Set<string>();
    for (const part of m[1]!.split(',')) {
      const name = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]!;
      if (name) names.add(name);
    }
    out.set(m[2]!, names);
  }
  return out;
}

export const repoRoot = new URL('../../', import.meta.url);

export function repoFile(path: string): string {
  return readFileSync(new URL(path, repoRoot), 'utf8');
}

export interface WorkspacePackage {
  dir: string;
  name: string;
  exports: Record<string, string>;
  publishExports?: Record<string, unknown>;
  peers: string[];
  optionalPeers: string[];
}

/** Every package under packages/, from its package.json. */
export function workspacePackages(): WorkspacePackage[] {
  return readdirSync(new URL('packages/', repoRoot)).map((dir) => {
    const json = JSON.parse(repoFile(`packages/${dir}/package.json`));
    const meta: Record<string, { optional?: boolean }> =
      json.peerDependenciesMeta ?? {};
    const all = Object.keys(json.peerDependencies ?? {});
    return {
      dir,
      name: json.name,
      exports: json.exports,
      publishExports: json.publishConfig?.exports,
      peers: all.filter((p) => !meta[p]?.optional),
      optionalPeers: all.filter((p) => meta[p]?.optional),
    };
  });
}

/** `@taktful/core/plan` → `@taktful/core`; `taktful/vite` → `taktful`. */
export function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

/** Every entry of every workspace package, as a specifier, with its file. */
export function entries(): {
  specifier: string;
  pkg: WorkspacePackage;
  file: string;
}[] {
  return workspacePackages().flatMap((pkg) =>
    Object.entries(pkg.exports).map(([sub, file]) => ({
      specifier: sub === '.' ? pkg.name : `${pkg.name}/${sub.slice(2)}`,
      pkg,
      file: `packages/${pkg.dir}/${file.replace(/^\.\//, '')}`,
    }))
  );
}

/**
 * The bare specifiers a module reaches: its own, and those of the relative
 * modules it imports, followed through.
 */
export function reachedSpecifiers(path: string): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const s of allSpecifiers(repoFile(file))) {
      if (s.startsWith('.'))
        visit(
          new URL(s, new URL(file, repoRoot)).pathname.slice(
            new URL(repoRoot).pathname.length
          )
        );
      else out.add(s);
    }
  };
  visit(path);
  return out;
}

/** The pages that compare or list, with no imports line. */
export const DISPLAY_ONLY = [
  'overview',
  'examples',
  'engines',
  'porting',
  'packages',
];

/** Playwright specs and configs: their imports count on testing pages only. */
export const isTestFile = (path: string) =>
  /\.spec\.ts$|\/playwright[\w.]*\.config\.ts$/.test(path);

/** A tag's data-* attributes, for every tag of a page that has one of them. */
export function hosts(
  html: string,
  attr: 'demo' | 'source' | 'file' | 'region' | 'image'
): { value: string; tag: string }[] {
  return [
    ...html.matchAll(
      new RegExp(`<[a-z]+[^>]*\\sdata-${attr}="([^"]+)"[^>]*>`, 'g')
    ),
  ].map((m) => ({ value: m[1]!, tag: m[0] }));
}

/** `path#name` of a data-region: the lines between its markers. */
export function regionText(region: string): string {
  const [path, name] = region.split('#') as [string, string];
  const src = repoFile(path);
  const start = `// docs:start ${name}\n`;
  const end = `// docs:end ${name}\n`;
  const a = src.indexOf(start);
  const b = src.indexOf(end);
  if (a < 0 || b < a) throw new Error(`no region ${name} in ${path}`);
  return src.slice(src.indexOf('\n', a) + 1, src.lastIndexOf('\n', b));
}

/**
 * What a page's shown code imports, the files its `data-code="none"` demos
 * re-export that the page doesn't show with data-file, and the files and
 * regions it names that aren't there.
 */
export function shownImports(
  slug: string,
  countTests: boolean
): { imports: string[]; unshown: string[]; missing: string[] } {
  const html = pageSource(slug);
  const found = new Set<string>();
  const missing: string[] = [];
  // A file or region that isn't there is listed, and adds nothing.
  const read = (what: string, get: () => string) => {
    try {
      return get();
    } catch (e) {
      missing.push(`${what}: ${(e as Error).message.split('\n')[0]}`);
      return '';
    }
  };
  const add = (src: string) => {
    for (const s of bareSpecifiers(src)) found.add(s);
  };
  const files = new Set(hosts(html, 'file').map((h) => h.value));
  const unshown: string[] = [];
  for (const { value, tag } of hosts(html, 'demo')) {
    const path = `docs/demos/${value}.ts`;
    const src = read(path, () => repoFile(path));
    if (!tag.includes('data-code="none"')) add(src);
    else
      for (const s of allSpecifiers(src).filter((s) => s.startsWith('.'))) {
        const target = new URL(s, new URL(path, repoRoot)).pathname.slice(
          new URL(repoRoot).pathname.length
        );
        if (!files.has(target)) unshown.push(target);
      }
  }
  for (const { value } of hosts(html, 'source')) {
    const path = `docs/demos/${value}.ts`;
    add(read(path, () => repoFile(path)));
  }
  for (const path of files)
    if (countTests || !isTestFile(path)) add(read(path, () => repoFile(path)));
  for (const { value } of hosts(html, 'region'))
    add(read(value, () => regionText(value)));
  for (const block of codeBlocks(html))
    if (!block.lang || block.lang === 'ts') add(block.text);
  return { imports: [...found].sort(), unshown, missing };
}

/** The rows of a section of the Packages page, by data-entry. */
export function packageRows(
  html: string,
  section: string
): { entry: string; names: string[]; re: string[] }[] {
  const body = html.match(
    new RegExp(`<section id="${section}">([\\s\\S]*?)</section>`)
  )?.[1];
  if (!body) throw new Error(`no section ${section}`);
  const codesIn = (cell: string | undefined) =>
    [...(cell ?? '').matchAll(/<code>([^<]+)<\/code>/g)].map((m) => m[1]!);
  return [...body.matchAll(/<tr data-entry="([^"]+)">([\s\S]*?)<\/tr>/g)].map(
    (m) => ({
      entry: m[1]!,
      names: codesIn(m[2]!.match(/<td class="names">([\s\S]*?)<\/td>/)?.[1]),
      re: codesIn(m[2]!.match(/<td class="re">([\s\S]*?)<\/td>/)?.[1]),
    })
  );
}
