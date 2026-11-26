import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';

// A quoted string matches by the string it holds (§5.3.3), in Chromium and
// in Chrome 115 (vMix's Chromium): the page spells a captured 'wght' 400 as
// "wght" 400, and a to() whose end is written 'wght' 700 binds and moves the
// number, as for a url().

type Tempo = typeof import('../src/index.ts');

/** Chrome for Testing 115, where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

/** Property, start set on the page, end authored, and the value half way. */
const CASES: [string, string, string, string][] = [
  ['font-variation-settings', "'wght' 400", "'wght' 700", '"wght" 550'],
  [
    'font-variation-settings',
    "'wght' 400, 'wdth' 75",
    "'wght' 800, 'wdth' 125",
    '"wght" 600, "wdth" 100',
  ],
  // An escape: the page spells "\77ght" as "wght".
  ['font-variation-settings', '"\\77ght" 400', '"\\77ght" 700', '"wght" 550'],
  // A custom property keeps its spelling, so the quote kinds differ at the
  // ends (Fable; `font` is tweened per longhand, its family switching).
  ['--x', "'wght' 400", '"wght" 700', "'wght' 550"],
];

interface Got {
  /** How the page spells the start. */
  spelt: string;
  /** What is written half way, or the bind error. */
  written: string;
  /** `half` as the page shows it. */
  want: string;
}

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

/** Each case's start set on a box, a to() its end, and the value half way. */
function run(page: Page): Promise<Got[]> {
  return page.evaluate((cases) => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    return cases.map(([prop, start, end, half]) => {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      box.style.setProperty(prop, start);
      const spelt = box.style.getPropertyValue(prop);
      const shown = document.createElement('div').style;
      shown.setProperty(prop, half);
      const want = shown.getPropertyValue(prop);
      try {
        const p = createProgram();
        p.place(to(box, { [prop]: end, duration: 100, ease: 'linear' }), {
          at: 0,
        });
        p.write(50);
        return { spelt, written: box.style.getPropertyValue(prop), want };
      } catch (e) {
        return { spelt, written: (e as Error).message, want };
      } finally {
        box.remove();
      }
    });
  }, CASES);
}

function check(got: Got[]): void {
  got.forEach(({ spelt, written, want }, i) => {
    const [, start, end] = CASES[i]!;
    // The ends are spelt differently: the page respells the start, or (a
    // custom property, which keeps its spelling) the end is written with
    // the other quote.
    expect(spelt, start).not.toBe('');
    expect(spelt, start).not.toBe(end);
    expect(want, start).not.toBe('');
    expect(written, start).toBe(want);
  });
}

test('a captured quoted string binds against an end in single quotes', async ({
  page,
}) => {
  await open(page);
  check(await run(page));
});

test('in Chrome 115: a captured quoted string binds against an end in single quotes', async ({
  baseURL,
}) => {
  test.skip(
    !existsSync(CHROME_115),
    `no Chrome for Testing 115 at ${CHROME_115}`
  );
  const browser = await chromium.launch({
    executablePath: CHROME_115,
    args: ['--headless=new', '--no-sandbox'],
  });
  try {
    const page = await browser.newPage({ baseURL });
    await open(page);
    expect(browser.version()).toMatch(/^115\./);
    check(await run(page));
  } finally {
    await browser.close();
  }
});
