// Run by `pnpm check`: own-element's screenshot baseline must be a copy of
// the starter's, as both draw the same text box. The bytes are compared,
// not decoded pixels: both projects take the same pinned Playwright, whose
// encoder writes the same bytes for the same pixels, and a byte copy is
// what keeping them equal means.
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = (url: string) => fileURLToPath(new URL(url, import.meta.url));
const starter = path(
  '../../starter/tests/text-box.spec.ts-snapshots/text-box-chromium-linux.png'
);
const own = path('own-element.spec.ts-snapshots/text-box-chromium-linux.png');

if (!readFileSync(starter).equals(readFileSync(own))) {
  const [a, b] = [starter, own].map((p) => relative(process.cwd(), p));
  console.error(
    `own-element's screenshot baseline differs from the starter's; both ` +
      `draw the same text box. Copy the one that is right over the ` +
      `other:\n  ${a}\n  ${b}`
  );
  process.exit(1);
}
