// Helpers for the page tests that read pages and files in Node.

import { readFileSync } from 'node:fs';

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
    const [tool, ...rest] = words;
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
