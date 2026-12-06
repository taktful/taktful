import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  chromium,
  expect,
  test,
  type Browser,
  type Page,
} from '@playwright/test';

// absent removes an inline declaration and an attribute the page had and
// puts them back (issue 1, item 75), removes the style attribute it empties
// (item 132), and alpha: 'straight' draws a gradient's colour as GSAP mixes
// it (item 106), in Chromium and in Chrome 115, which rounds a colour's
// channels as it parses them; with channels: 'whole' (item 128) Chromium
// draws it as Chrome 115 does, and with channels: '8-bit' (item 153) the
// alpha too, which Chrome 115 rounds to a 255th.

type Tempo = typeof import('../src/index.ts');

/** Chrome for Testing 115, where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

async function absentRun(page: Page) {
  return page.evaluate(() => {
    const { absent, createProgram, set } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const host = document.createElement('div');
    host.innerHTML =
      '<div hidden data-n="3" style="opacity: 0.5 !important; color: red"></div>';
    const box = host.firstElementChild as HTMLElement;
    document.getElementById('stage')!.append(box);
    const read = () => ({
      hidden: box.hasAttribute('hidden'),
      n: box.getAttribute('data-n'),
      opacity: box.style.getPropertyValue('opacity'),
      priority: box.style.getPropertyPriority('opacity'),
      color: box.style.color,
      display: getComputedStyle(box).display,
      shown: getComputedStyle(box).opacity,
    });
    const p = createProgram();
    p.place(
      set(box, {
        opacity: absent,
        'attr:hidden': absent,
        'attr:data-n': absent,
      }),
      { at: 0 }
    );
    p.write(0);
    const during = { ...read(), check: p.check().length };
    p.restore();
    const after = read();
    box.remove();
    return { during, after };
  });
}

function checkAbsent(r: Awaited<ReturnType<typeof absentRun>>): void {
  expect(r.during).toEqual({
    hidden: false,
    n: null,
    opacity: '',
    priority: '',
    color: 'red',
    display: 'block',
    shown: '1',
    check: 0,
  });
  expect(r.after).toEqual({
    hidden: true,
    n: '3',
    opacity: '0.5',
    priority: 'important',
    color: 'red',
    display: 'none',
    shown: '0.5',
  });
}

/**
 * absent that removes the last inline declaration (issue 1, item 132): the
 * style attribute while absent wins and after restore() and a reset, as
 * `"<declarations>"` or `none`; and what a bare removeProperty() leaves.
 */
async function styleRun(page: Page) {
  return page.evaluate(() => {
    const { absent, createProgram, fromTo, set } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const stage = document.getElementById('stage')!;
    const make = (html: string) => {
      const host = document.createElement('div');
      host.innerHTML = html;
      const box = host.firstElementChild as HTMLElement;
      stage.append(box);
      return box;
    };
    const style = (e: HTMLElement) =>
      e.hasAttribute('style')
        ? `"${Array.from(e.style)
            .sort()
            .map((n) => `${n}: ${e.style.getPropertyValue(n)};`)
            .join(' ')}"`
        : 'none';
    const bare = make('<div style="opacity:.5"></div>');
    bare.style.removeProperty('opacity');
    const removeProperty = bare.outerHTML;
    bare.remove();
    const out: string[] = [];
    for (const how of ['restore', 'reset'] as const) {
      for (const [html, tween] of [
        ['<div style="opacity:.5"></div>', false],
        ['<div style="opacity:.5; color: red"></div>', false],
        ['<div></div>', true],
        ['<div style=""></div>', true],
        ['<div style=""></div>', false],
      ] as const) {
        const box = make(html);
        const before = style(box);
        const p = createProgram();
        if (tween)
          p.place(fromTo(box, { opacity: 0 }, { opacity: 1, duration: 100 }), {
            at: 0,
          });
        p.place(set(box, { opacity: absent }), { at: 200 });
        p.write(50);
        p.write(200);
        const during = style(box);
        const check = p.check().length;
        if (how === 'restore') p.restore();
        else {
          p.reset({ at: 300 });
          p.write(300);
        }
        out.push(
          `${how} ${html}${tween ? ' tween' : ''}: ${before} -> ${during} (${check}) -> ${style(box)}`
        );
        box.remove();
      }
    }
    return { removeProperty, out };
  });
}

function checkStyle(r: Awaited<ReturnType<typeof styleRun>>): void {
  // Chrome keeps the emptied attribute; tempo removes it.
  expect(r.removeProperty).toBe('<div style=""></div>');
  const rows = (how: string) => [
    `${how} <div style="opacity:.5"></div>: "opacity: 0.5;" -> none (0) -> "opacity: 0.5;"`,
    `${how} <div style="opacity:.5; color: red"></div>: "color: red; opacity: 0.5;" -> "color: red;" (0) -> "color: red; opacity: 0.5;"`,
    `${how} <div></div> tween: none -> none (0) -> none`,
    `${how} <div style=""></div> tween: "" -> none (0) -> ""`,
    `${how} <div style=""></div>: "" -> "" (0) -> ""`,
  ];
  expect(r.out).toEqual([...rows('restore'), ...rows('reset')]);
}

/**
 * A gradient whose two stops are one colour, from rgb(208, 208, 208) to
 * rgba(255, 255, 255, 0) with straight sRGB, written half way: what tempo
 * wrote, what the page reads back, and that read for
 * `rgb(232 232 232 / 0.5)`. `channels` is the property's option.
 */
async function gradientRun(
  page: Page,
  channels: 'fractional' | 'whole' = 'fractional'
) {
  return page.evaluate((channels) => {
    const { createProgram, formatValue, fromTo } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const g = (c: string) => `linear-gradient(${c}, ${c})`;
    document.body.style.background = 'white';
    const box = document.createElement('div');
    box.id = 'grad';
    box.style.cssText =
      'position: fixed; top: 0; left: 0; width: 40px; height: 40px;';
    document.getElementById('stage')!.append(box);
    const shown = document.createElement('div').style;
    shown.backgroundImage = g('rgb(232 232 232 / 0.5)');
    const p = createProgram();
    p.place(
      fromTo(
        box,
        { backgroundImage: g('rgb(208, 208, 208)') },
        {
          backgroundImage: {
            to: g('rgba(255, 255, 255, 0)'),
            space: 'srgb',
            alpha: 'straight',
            channels,
          },
          duration: 100,
          ease: 'linear',
        }
      ),
      { at: 0 }
    );
    const v = p.sample(50).get(box)?.get('background-image');
    const written = v && v !== 'baseline' ? formatValue(v) : String(v);
    p.write(50);
    return {
      written,
      inline: box.style.backgroundImage,
      ref: shown.backgroundImage,
    };
  }, channels);
}

/**
 * The box as drawn with tempo's value, then with each of `colours` in its
 * place: Chromium dithers a gradient by its position, so all are drawn at
 * one place.
 */
async function shots(page: Page, colours: string[]): Promise<Buffer[]> {
  const clip = { x: 10, y: 10, width: 20, height: 20 };
  const out = [await page.screenshot({ clip })];
  for (const c of colours) {
    await page.evaluate((c) => {
      document.getElementById('grad')!.style.backgroundImage =
        `linear-gradient(${c}, ${c})`;
    }, c);
    out.push(await page.screenshot({ clip }));
  }
  return out;
}

/**
 * Half way is written 231.5 and read back as 232. Chrome 115 draws it as
 * 232 (`rounds`); Chromium draws the fraction, neither 231 nor 232.
 */
async function checkGradient(page: Page, rounds: boolean): Promise<void> {
  const r = await gradientRun(page);
  expect(r.written.match(/rgb\(231\.5 231\.5 231\.5 \/ 0\.5\)/g)).toHaveLength(
    2
  );
  expect(r.inline).toBe(r.ref);
  expect(r.inline).toContain('232');
  const [drawn, half, whole, below] = await shots(page, [
    'rgb(231.5 231.5 231.5 / 0.5)',
    'rgb(232 232 232 / 0.5)',
    'rgb(231 231 231 / 0.5)',
  ]);
  expect(drawn!.equals(half!)).toBe(true);
  expect(drawn!.equals(whole!)).toBe(rounds);
  expect(drawn!.equals(below!)).toBe(false);
}

test('absent removes an inline declaration and attributes the page had, and restore puts them back', async ({
  page,
}) => {
  await open(page);
  checkAbsent(await absentRun(page));
});

test('absent that empties the inline style removes the style attribute, and restore and reset put it back', async ({
  page,
}) => {
  await open(page);
  checkStyle(await styleRun(page));
});

test("alpha: 'straight' half way writes a gradient's 231.5, which Chromium draws as it is", async ({
  page,
}) => {
  await open(page);
  await checkGradient(page, false);
});

test("channels: 'whole' half way writes a gradient's 232, which Chromium draws as Chrome 115 draws 231.5", async ({
  page,
}) => {
  await open(page);
  const r = await gradientRun(page, 'whole');
  expect(r.written.match(/rgb\(232 232 232 \/ 0\.5\)/g)).toHaveLength(2);
  expect(r.inline).toBe(r.ref);
  // Chrome 115 draws 231.5 as 232 (checkGradient(page, true)); Chromium
  // draws the fraction otherwise.
  const [drawn, whole, half] = await shots(page, [
    'rgb(232 232 232 / 0.5)',
    'rgb(231.5 231.5 231.5 / 0.5)',
  ]);
  expect(drawn!.equals(whole!)).toBe(true);
  expect(drawn!.equals(half!)).toBe(false);
});

/**
 * A box over black whose gradient tempo writes half way from
 * rgba(232, 232, 232, 0.8) to rgb(232, 232, 232), straight sRGB, with
 * `channels`: alpha 0.9. What tempo wrote, as for gradientRun().
 */
async function alphaRun(page: Page, channels: 'whole' | '8-bit') {
  return page.evaluate((channels) => {
    const { createProgram, formatValue, fromTo } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const g = (c: string) => `linear-gradient(${c}, ${c})`;
    document.body.style.background = 'black';
    document.getElementById('grad')?.remove();
    const box = document.createElement('div');
    box.id = 'grad';
    box.style.cssText =
      'position: fixed; top: 0; left: 0; width: 40px; height: 40px;';
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      fromTo(
        box,
        { backgroundImage: g('rgba(232, 232, 232, 0.8)') },
        {
          backgroundImage: {
            to: g('rgb(232, 232, 232)'),
            space: 'srgb',
            alpha: 'straight',
            channels,
          },
          duration: 100,
          ease: 'linear',
        }
      ),
      { at: 0 }
    );
    const v = p.sample(50).get(box)?.get('background-image');
    p.write(50);
    return v && v !== 'baseline' ? formatValue(v) : String(v);
  }, channels);
}

/** The red of each pixel of `png`, decoded in `page`. */
async function reds(page: Page, png: Buffer): Promise<number[]> {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, img.width, img.height).data;
    return Array.from({ length: data.length / 4 }, (_, i) => data[i * 4]!);
  }, png.toString('base64'));
}

/** The box filled with `background` over black, as reds(). */
async function solid(page: Page, background: string): Promise<number[]> {
  await page.evaluate((background) => {
    const box = document.getElementById('grad')!;
    box.style.backgroundImage = '';
    box.style.background = background;
  }, background);
  return reds(
    page,
    await page.screenshot({ clip: { x: 10, y: 10, width: 20, height: 20 } })
  );
}

test("channels: '8-bit' half way writes a gradient's alpha 0.9 as 230 255ths, which Chromium draws otherwise than 0.9", async ({
  page,
}) => {
  await open(page);
  const written = await alphaRun(page, '8-bit');
  expect(written.match(/rgb\(232 232 232 \/ 0\.901961\)/g)).toHaveLength(2);
  const [drawn, steps, today] = await shots(page, [
    'rgb(232 232 232 / 0.901961)',
    'rgb(232 232 232 / 0.9)',
  ]);
  expect(drawn!.equals(steps!)).toBe(true);
  // Chromium keeps 0.9's fraction (Chrome 115 draws it as 230 255ths: see
  // below).
  expect(await reds(page, drawn!)).not.toEqual(await reds(page, today!));
  // A solid fill draws alike either way: Chromium rounds a solid colour's
  // alpha to a 255th itself.
  expect(await solid(page, 'rgb(232 232 232 / 0.901961)')).toEqual(
    await solid(page, 'rgb(232 232 232 / 0.9)')
  );
});

test.describe('in Chrome 115', () => {
  let browser: Browser | undefined;
  test.beforeAll(async () => {
    if (!existsSync(CHROME_115)) return;
    browser = await chromium.launch({
      executablePath: CHROME_115,
      args: ['--headless=new', '--no-sandbox'],
    });
  });
  test.afterAll(async () => {
    await browser?.close();
  });

  test('absent removes and restore puts back', async ({ baseURL }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    expect(browser!.version()).toMatch(/^115\./);
    const page = await browser!.newPage({ baseURL });
    await open(page);
    checkAbsent(await absentRun(page));
    await page.close();
  });

  test('absent that empties the inline style removes the style attribute', async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({ baseURL });
    await open(page);
    checkStyle(await styleRun(page));
    await page.close();
  });

  test("alpha: 'straight' half way draws 231.5 as 232", async ({ baseURL }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({ baseURL });
    await open(page);
    await checkGradient(page, true);
    await page.close();
  });

  test("channels: '8-bit' draws a gradient in Chromium as Chrome 115 draws it with today's alpha 0.9; a solid fill differs either way", async ({
    page,
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const clip = { x: 10, y: 10, width: 20, height: 20 };
    const old = await browser!.newPage({ baseURL });
    await open(old);
    expect(await alphaRun(old, 'whole')).toContain('rgb(232 232 232 / 0.9)');
    const there = await reds(old, await old.screenshot({ clip }));
    await open(page);
    await alphaRun(page, '8-bit');
    const here = await reds(page, await page.screenshot({ clip }));
    // 232 at 230 255ths over black is 209.25: 209, and 210 where the
    // gradient dithers, in both.
    expect(new Set(there)).toEqual(new Set([209, 210]));
    expect(here).toEqual(there);
    // Without it, Chromium draws 0.9 a step darker in places.
    await alphaRun(page, 'whole');
    expect(await reds(page, await page.screenshot({ clip }))).toContain(208);
    // A solid fill at 0.2, 51 255ths exactly: written the same with
    // channels: '8-bit', yet Chrome 115 draws 47 and Chromium 46. They
    // blend otherwise; no way of writing the alpha changes that.
    expect(new Set(await solid(old, 'rgb(232 232 232 / 0.2)'))).toEqual(
      new Set([47])
    );
    expect(new Set(await solid(page, 'rgb(232 232 232 / 0.2)'))).toEqual(
      new Set([46])
    );
    await old.close();
  });

  test("channels: '8-bit' rounds every alpha to the 255th Chrome 115 reads from today's", async ({
    baseURL,
  }) => {
    test.skip(!browser, `no Chrome for Testing 115 at ${CHROME_115}`);
    const page = await browser!.newPage({
      baseURL,
      viewport: { width: 1000, height: 600 },
    });
    await open(page);
    // Per alpha i / 1000: the alpha tempo writes today (4 decimals) and
    // with channels: '8-bit', and a 4 px box of white at today's alpha
    // over black, whose red is the 255th Chrome 115 read.
    const written = await page.evaluate(() => {
      const { createProgram, formatValue, fromTo } = (
        window as unknown as { tempo: Tempo }
      ).tempo;
      document.body.style.background = 'black';
      const stage = document.getElementById('stage')!;
      const alphaAt = (i: number, channels: 'whole' | '8-bit') => {
        const p = createProgram();
        const box = document.createElement('div');
        p.place(
          fromTo(
            box,
            { color: 'rgba(255, 255, 255, 0)' },
            {
              color: {
                to: 'rgb(255, 255, 255)',
                space: 'srgb',
                alpha: 'straight',
                channels,
              },
              duration: 1000,
              ease: 'linear',
            }
          ),
          { at: 0 }
        );
        const v = p.sample(i).get(box)?.get('color');
        const text = v && v !== 'baseline' ? formatValue(v) : String(v);
        return Number(/\/ ([\d.]+)\)/.exec(text)?.[1] ?? 1);
      };
      return Array.from({ length: 1001 }, (_, i) => {
        const today = alphaAt(i, 'whole');
        const box = document.createElement('div');
        box.style.cssText = `position: fixed; left: ${(i % 200) * 5}px; top: ${Math.floor(i / 200) * 5}px; width: 4px; height: 4px; background: rgb(255 255 255 / ${today})`;
        stage.append(box);
        return { today, steps: alphaAt(i, '8-bit') };
      });
    });
    const shot = await reds(
      page,
      await page.screenshot({ clip: { x: 0, y: 0, width: 1000, height: 30 } })
    );
    const read = written.map(
      (_, i) => shot[(Math.floor(i / 200) * 5 + 2) * 1000 + (i % 200) * 5 + 2]
    );
    expect(written.map(({ steps }) => Math.round(steps * 255))).toEqual(read);
    // The ties among them: 0.1, 0.3, ... 0.9 are 25.5, 76.5, ... 229.5
    // 255ths, rounded up.
    expect([100, 300, 500, 700, 900].map((i) => read[i])).toEqual([
      26, 77, 128, 179, 230,
    ]);
    await page.close();
  });
});
