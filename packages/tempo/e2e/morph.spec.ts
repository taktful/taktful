import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  chromium,
  expect,
  firefox,
  test,
  webkit,
  type Page,
} from '@playwright/test';
import * as tempoSource from '../src/index.ts';
import * as pathSource from '../src/path.ts';
import { checkOf } from '../test/support/morph-helpers.ts';
import { names, SH } from '../test/support/morph-shapes.ts';

// Morph (§5.12) in Chromium: a live player on the real rAF clock writes the
// strings export writes, in shuffled order; partner-less subpaths draw
// nothing at and past their point end with round and square caps;
// clip-path: path() clips with and without a geometry box; stroke icons
// under fillRule 'none' keep their strokes' lengths; the bind reads the
// page's CSS.supports; a plain tween to el.style.clipPath's spelling of a
// path() binds over a morph's held value, an escaped path() string, and one
// with comments around it, is path data, and one with a raw newline is not,
// and a quote in a comment opens no string, in Chromium and Chrome 115; the
// matching gives every engine the plans and frames it gives Node.

type Tempo = typeof import('../src/index.ts');
type PathHelpers = typeof import('../src/path.ts');
type W = { tempo: Tempo; path: PathHelpers };

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

test('a live player writes the strings export writes, in shuffled order', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { tempo, path } = window as unknown as W;
    const { createPlayer, createProgram, fromTo, to } = tempo;
    const { morph } = path;
    const RING =
      'M10 10 L190 10 L190 190 L10 190 Z M60 60 L60 140 L140 140 L140 60 Z';
    const CIRCLE =
      'M20 100 A80 80 0 0 1 100 20 A80 80 0 0 1 180 100 A80 80 0 0 1 100 180 A80 80 0 0 1 20 100 Z';
    const STAR =
      'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z';
    const host = document.createElement('div');
    host.innerHTML =
      '<svg width="200" height="200"><path id="m" d=""/></svg><div id="clip" style="width:200px;height:200px;background:#000"></div>';
    document.getElementById('stage')!.append(host);
    const el = host.querySelector('path')!;
    el.setAttribute('d', RING);
    const clip = host.querySelector('#clip') as HTMLElement;
    const take = () =>
      fromTo(
        [el],
        { 'attr:d': RING },
        {
          'attr:d': { to: CIRCLE, morph: morph() },
          duration: 400,
          ease: 'inOutCubic',
        }
      );
    const clipTake = () =>
      fromTo(
        clip,
        { clipPath: `path("${RING}")` },
        {
          clipPath: { to: `path("${STAR}")`, morph: morph() },
          duration: 400,
          ease: 'outBack',
        }
      );
    const cut = () =>
      to([el], {
        'attr:d': { to: STAR, morph: morph({ fillRule: 'none' }) },
        duration: 300,
        ease: 'outBack',
      });
    const player = createPlayer();
    const frames: { time: number; d: string; clip: string }[] = [];
    player.on('frame', ({ time }) =>
      frames.push({
        time,
        d: el.getAttribute('d')!,
        clip: clip.style.getPropertyValue('clip-path'),
      })
    );
    const a = player.play(take());
    const b = player.play(clipTake());
    await new Promise((r) => setTimeout(r, 200));
    // A cut-in that captures the morph between its ends.
    const c = player.play(cut());
    await Promise.all([a.finished, b.finished, c.finished]);
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    player.dispose();
    // The same program, exported at the painted frame times in a shuffled
    // order.
    el.setAttribute('d', RING);
    clip.style.removeProperty('clip-path');
    const p = createProgram();
    p.place(take(), { at: a.at });
    p.place(clipTake(), { at: b.at });
    p.place(cut(), { at: c.at });
    const order = frames.map((_, i) => i);
    let s = 7;
    for (let i = order.length - 1; i > 0; i--) {
      s = (s * 1103515245 + 12345) % 2147483648;
      const j = s % (i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const mismatches: string[] = [];
    let between = 0;
    for (const i of order) {
      const f = frames[i]!;
      p.write(f.time);
      const d = el.getAttribute('d')!;
      const cl = clip.style.getPropertyValue('clip-path');
      if (d !== f.d || cl !== f.clip)
        mismatches.push(
          `${f.time}: live ${f.d} | ${f.clip}, export ${d} | ${cl}`
        );
      if (/\dC/.test(d)) between++;
    }
    return { frames: frames.length, between, mismatches };
  });
  expect(result.frames).toBeGreaterThan(10);
  expect(result.between).toBeGreaterThan(5);
  expect(result.mismatches).toEqual([]);
});

test('partner-less subpaths draw nothing at and past their point end, with round and square caps', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { tempo, path } = window as unknown as W;
    const { createProgram, fromTo } = tempo;
    const { morph } = path;
    const count = async (d: string, cap: string, join: string) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><path d="${d}" fill="none" stroke="#000" stroke-width="8" stroke-linecap="${cap}" stroke-linejoin="${join}"/></svg>`;
      const img = new Image();
      img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
      await img.decode();
      const c = new OffscreenCanvas(120, 120);
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, 120, 120).data;
      let where = 0;
      for (let y = 50; y <= 90; y++)
        for (let x = 30; x <= 110; x++)
          if (px[(y * 120 + x) * 4 + 3]! > 127) where++;
      return where;
    };
    // Two bars to one, an overshooting ease: eased 1.05 and 1.10 before the end.
    const ease = (p: number) =>
      p === 0 ? 0 : p === 1 ? 1 : p < 0.5 ? 1.05 : 1.1;
    const o = { d: 'M20 30 L100 30 M20 70 L100 70' };
    const p = createProgram();
    p.place(
      fromTo(
        o,
        { d: 'M20 30 L100 30 M20 70 L100 70' },
        {
          d: { to: 'M20 30 L100 30', morph: morph({ fillRule: 'none' }) },
          duration: 1000,
          ease,
        }
      ),
      { at: 0 }
    );
    const out: Record<string, number> = {};
    for (const [T, label] of [
      [100, '1.05'],
      [900, '1.10'],
      [1000, 'end'],
    ] as const) {
      p.write(T);
      for (const [cap, join] of [
        ['round', 'round'],
        ['square', 'miter'],
      ])
        out[`${label} ${cap}`] = await count(o.d, cap!, join!);
    }
    // Before its point end, the shrinking bar does draw (the control).
    const q = createProgram();
    const o2 = { d: 'M20 30 L100 30 M20 70 L100 70' };
    q.place(
      fromTo(
        o2,
        { d: o2.d },
        {
          d: { to: 'M20 30 L100 30', morph: morph({ fillRule: 'none' }) },
          duration: 1000,
          ease: 'linear',
        }
      ),
      { at: 0 }
    );
    q.write(900);
    out['0.9 round'] = await count(o2.d, 'round', 'round');
    return out;
  });
  for (const k of [
    '1.05 round',
    '1.05 square',
    '1.10 round',
    '1.10 square',
    'end round',
    'end square',
  ])
    expect(result[k], k).toBe(0);
  expect(result['0.9 round']).toBeGreaterThan(50);
});

test('clip-path: path() clips with and without a geometry box, and the box stays between the ends', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { tempo, path } = window as unknown as W;
    const { createProgram, fromTo } = tempo;
    const { morph } = path;
    const SQ = 'M0 0 L100 0 L100 100 L0 100 Z';
    const TRI = 'M50 0 L100 100 L0 100 Z';
    const out: Record<string, unknown> = {};
    for (const box of ['', ' content-box']) {
      const el = document.createElement('div');
      el.style.cssText =
        'position:absolute;left:0;top:0;width:100px;height:100px;padding:40px;background:#000';
      document.getElementById('stage')!.append(el);
      const r = el.getBoundingClientRect();
      const p = createProgram();
      p.place(
        fromTo(
          el,
          { clipPath: `path("${SQ}")${box}` },
          {
            clipPath: { to: `path("${TRI}")${box}`, morph: morph() },
            duration: 1000,
            ease: 'linear',
          }
        ),
        { at: 0 }
      );
      p.write(500);
      const off = box ? 40 : 0;
      // Points the written path fills, by the page's own isPointInFill,
      // against what the clip lets hit testing reach.
      const written = el.style.getPropertyValue('clip-path');
      const data = /"([^"]*)"/.exec(written)![1]!;
      const probe = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'path'
      );
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.append(probe);
      document.getElementById('stage')!.append(svg);
      probe.setAttribute('d', data);
      let inside = 0;
      let outside = 0;
      const wrong: string[] = [];
      for (let y = 5; y < 100; y += 10)
        for (let x = 5; x < 100; x += 10) {
          const want = probe.isPointInFill(new DOMPoint(x, y));
          const got =
            document.elementFromPoint(r.left + off + x, r.top + off + y) === el;
          if (want) inside++;
          else outside++;
          if (want !== got) wrong.push(`${x},${y}`);
        }
      svg.remove();
      out[`written${box}`] = written;
      out[`inside${box}`] = inside;
      out[`outside${box}`] = outside;
      out[`wrong${box}`] = wrong;
      el.remove();
    }
    return out;
  });
  expect(result['written']).toMatch(/^path\("M ?16\.6667 16\.6667 /);
  expect(result['written content-box']).toMatch(/^path\(".*"\) content-box$/);
  for (const box of ['', ' content-box']) {
    expect(result[`inside${box}`]).toBeGreaterThan(20);
    expect(result[`outside${box}`]).toBeGreaterThan(5);
    expect(result[`wrong${box}`]).toEqual([]);
  }
});

test("stroke icons under fillRule 'none' keep their strokes' lengths; the bind reads the page", async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { tempo, path } = window as unknown as W;
    const { createProgram, fromTo } = tempo;
    const { morph } = path;
    const host = document.createElement('div');
    host.innerHTML = '<svg width="20" height="20"><path/></svg>';
    document.getElementById('stage')!.append(host);
    const el = host.querySelector('path')!;
    // A cross with one stroke drawn the other way (P-S11): its strokes are
    // not exactly collinear once normalised, so 'nonzero' joins them into a
    // unit and shrinks the reversed one through a point; 'none' keeps it.
    const from = 'M3 7 L11 2 M3 2 L11 7';
    const to_ = 'M3 7 L11 2 M11 7 L3 2';
    const lengths: Record<string, number[]> = {};
    for (const fillRule of ['none', 'nonzero'] as const) {
      const p = createProgram();
      p.place(
        fromTo(
          el,
          { 'attr:d': from },
          {
            'attr:d': { to: to_, morph: morph({ fillRule }) },
            duration: 1000,
            ease: 'linear',
          }
        ),
        { at: 0 }
      );
      lengths[fillRule] = [250, 500, 750].map((T) => {
        p.write(T);
        return el.getTotalLength();
      });
      p.restore();
    }
    const refused: string[] = [];
    const div = document.createElement('div');
    document.getElementById('stage')!.append(div);
    for (const v of ['polygon(0 0, 10px 0, 0 10px)', 'none', 'circle(10px)']) {
      try {
        createProgram().place(
          fromTo(
            div,
            { clipPath: v },
            { clipPath: { to: 'path("M0 0 L10 0 L0 10 Z")', morph: morph() } }
          ),
          { at: 0 }
        );
        refused.push('bound');
      } catch (e) {
        refused.push((e as Error).message);
      }
    }
    return { lengths, refused };
  });
  const full = 2 * Math.hypot(8, 5);
  for (const L of result.lengths.none!) expect(L).toBeCloseTo(full, 2);
  expect(result.lengths.nonzero![1]).toBeLessThan(full - 5);
  for (const m of result.refused) expect(m).toMatch(/is not a path\(\) value/);
});

/** Chrome for Testing 115 (vMix's Chromium), where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: a plain tween to el.style.clipPath's spelling binds over a morph's held value (§5.3.3, #1)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { tempo, path } = window as unknown as W;
        const { createProgram, fromTo, to } = tempo;
        const { morph } = path;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        // The page spells a path() it was given its own way: a space after
        // each command and between numbers, no commas.
        el.style.clipPath = 'path("M-10 50C10,50 20,50 30,50")';
        const spelt = el.style.clipPath;
        el.style.clipPath = '';
        const p = createProgram();
        p.place(
          fromTo(
            el,
            { clipPath: 'path("M-10 0C10 0 20 0 30 0")' },
            {
              clipPath: {
                to: 'path("M-10 20C10 20 20 20 30 20")',
                morph: morph(),
              },
              duration: 1000,
              ease: 'linear',
            }
          ),
          { at: 0 }
        );
        // The held value at 500 is path("M-10 10C10 10 20 10 30 10"): its
        // tokens matched no spelling but the morph's own, a bind error.
        let error = '';
        try {
          p.place(to(el, { clipPath: spelt, duration: 1000, ease: 'linear' }), {
            at: 500,
          });
        } catch (e) {
          error = (e as Error).message;
        }
        p.write(1000);
        const half = el.style.clipPath;
        p.write(1500);
        const end = el.style.clipPath;
        p.restore();
        return { spelt, error, half, end };
      });
      expect(result.spelt).toBe('path("M -10 50 C 10 50 20 50 30 50")');
      expect(result.error).toBe('');
      // Half way from 10 to 50, as the page spells it.
      expect(result.half).toBe('path("M -10 30 C 10 30 20 30 30 30")');
      expect(result.end).toBe(result.spelt);
    } finally {
      await browser?.close();
    }
  });

  test(`${name}: an escaped path() string is path data, as the page reads it (Astra, moot round 1)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo, to } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        const esc = (rest: string) => `path("\\4d 0 0${rest}")`;
        el.style.clipPath = esc('L10 10');
        const spelt = el.style.clipPath;
        el.style.clipPath = '';
        const run = (end: string) => {
          const p = createProgram();
          p.place(
            fromTo(
              el,
              { clipPath: esc('L10 10') },
              { clipPath: end, duration: 1000, ease: 'linear' }
            ),
            { at: 0 }
          );
          // A to() of the escaped spelling over the capture at 500,
          // path("M0 0L15 15").
          p.place(
            to(el, { clipPath: esc('L25 25'), duration: 1000, ease: 'linear' }),
            { at: 500 }
          );
          p.write(250);
          const quarter = el.style.clipPath;
          p.write(1000);
          const half = el.style.clipPath;
          p.restore();
          return [quarter, half];
        };
        // The end with its moveto spelt M was a bind error ("the first is
        // written like path data but does not parse as it").
        let error = '';
        let moveto: string[] = [];
        try {
          moveto = run('path("M0 0L20 20")');
        } catch (e) {
          error = (e as Error).message;
        }
        return { spelt, same: run(esc('L20 20')), moveto, error };
      });
      // The page reads the escape: \4d is M.
      expect(result.spelt).toBe('path("M 0 0 L 10 10")');
      expect(result.error).toBe('');
      // A quarter of the way to L20 20, then half way from the capture,
      // L15 15, to L25 25: no jump to the end at half way.
      expect(result.same).toEqual([
        'path("M 0 0 L 12.5 12.5")',
        'path("M 0 0 L 20 20")',
      ]);
      expect(result.moveto).toEqual(result.same);
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: comments around a path() string, and a raw newline in it, as the page reads them (Astra, Sol, moot round 2)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        const read = (v: string) => {
          el.style.clipPath = '';
          el.style.clipPath = v;
          const r = el.style.clipPath;
          el.style.clipPath = '';
          return r;
        };
        const run = (start: string, end: string) => {
          const p = createProgram();
          try {
            p.place(
              fromTo(
                el,
                { clipPath: start },
                { clipPath: end, duration: 1000, ease: 'linear' }
              ),
              { at: 0 }
            );
          } catch (e) {
            return (e as Error).message;
          }
          p.write(250);
          const quarter = el.style.clipPath;
          p.write(500);
          const half = el.style.clipPath;
          p.restore();
          return [quarter, half];
        };
        const c = (d: string) => `path(/**/"M0 0L${d}"/**/)`;
        const r = (d: string) =>
          `path( /* a */ evenodd /**/ , /* " */ "M0 0L${d}" /* b */ )`;
        return {
          spelt: [read(c('10 10')), read(r('10 10'))],
          commented: run(c('10 10'), c('20 20')),
          ruled: run(r('10 10'), r('20 20')),
          // CSS ends the string at the newline: the page refuses it.
          newline: read('path("M0\n0L10 10")'),
          continued: read('path("M0 0\\\nL10 10")'),
          raw: run('path("M0\n0L10 10")', 'path("M0,0L20,20")'),
        };
      });
      expect(result.spelt).toEqual([
        'path("M 0 0 L 10 10")',
        'path(evenodd, "M 0 0 L 10 10")',
      ]);
      // Path data: L12.5 12.5 a quarter of the way, L15 15 half way; it
      // switched to L20 20 at half way.
      expect(result.commented).toEqual([
        'path("M 0 0 L 12.5 12.5")',
        'path("M 0 0 L 15 15")',
      ]);
      expect(result.ruled).toEqual([
        'path(evenodd, "M 0 0 L 12.5 12.5")',
        'path(evenodd, "M 0 0 L 15 15")',
      ]);
      expect(result.newline).toBe('');
      expect(result.continued).toBe('path("M 0 0 L 10 10")');
      // The page refuses the start, before the ends are matched (on a
      // plain object, where nothing refuses it, it matched path data and
      // wrote path("M0 0L15 15") half way).
      expect(result.raw).toBe(
        '<div> clipPath: unknown property, or the page does not accept "path(\\"M0\\n0L10 10\\")"'
      );
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: a quote in a comment before a path() string opens no string (Sol, Astra, Fable, moot round 3)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        const start = `path(/*'*/"M0 0L10 10")`;
        const end = `path(/*'*/"M0,0 L20,20")`;
        const read = (v: string) => {
          el.style.clipPath = v;
          const r = el.style.clipPath;
          el.style.clipPath = '';
          return r;
        };
        const spelt = [read(start), read(end)];
        const p = createProgram();
        p.place(
          fromTo(
            el,
            { clipPath: start },
            { clipPath: end, duration: 1000, ease: 'linear' }
          ),
          { at: 0 }
        );
        p.write(250);
        const quarter = el.style.clipPath;
        p.write(500);
        const half = el.style.clipPath;
        p.restore();
        return { spelt, tween: [quarter, half] };
      });
      // The page reads both ends as path data, the comment dropped.
      expect(result.spelt).toEqual([
        'path("M 0 0 L 10 10")',
        'path("M 0 0 L 20 20")',
      ]);
      // Path data: it switched to L20 20 half way, the apostrophe read as
      // the start of a string.
      expect(result.tween).toEqual([
        'path("M 0 0 L 12.5 12.5")',
        'path("M 0 0 L 15 15")',
      ]);
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: white space beside a comment, a / before a *, a var() in a comment and éurl( (Sol, Astra, Fable, Opus, moot round 4)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        const read = (prop: string, v: string) => {
          el.style.setProperty(prop, v);
          const r = el.style.getPropertyValue(prop);
          el.style.removeProperty(prop);
          return r;
        };
        // What the page reads from each end and from tempo's value half
        // way, or the bind error.
        const run = (prop: string, a: string, b: string) => {
          const key = prop.startsWith('--')
            ? prop
            : prop.replace(/-(.)/g, (_, c: string) => c.toUpperCase());
          const ends = [read(prop, a), read(prop, b)];
          try {
            const p = createProgram();
            p.place(
              fromTo(
                el,
                { [key]: a },
                { [key]: b, duration: 1000, ease: 'linear' }
              ),
              { at: 0 }
            );
            p.write(500);
            const half = el.style.getPropertyValue(prop);
            p.restore();
            return [...ends, half];
          } catch (e) {
            return [...ends, (e as Error).message];
          }
        };
        return {
          // White space on one side of a comment at one end only.
          filter: run(
            'filter',
            'blur(1px)/**/ contrast(1)',
            'blur(3px)/**/contrast(2)'
          ),
          before: run(
            'clip-path',
            'path(/**/ "M0 0L10 10")',
            'path(/**/"M0,0L20,20")'
          ),
          after: run(
            'clip-path',
            'path("M0 0L10 10"/**/)',
            'path("M0,0L20,20" /**/)'
          ),
          margin: run('margin', '10px /*a*/ 20px', '30px/*a*/40px'),
          calc: run(
            'width',
            'calc(1px /*a*/ + /*b*/ 2px)',
            'calc(3px/*a*/ + /*b*/4px)'
          ),
          calcRead: read('width', 'calc(2px /*a*/ + /*b*/ 3px)'),
          // A / then a *: tempo wrote 2px/* 3px, which the page reads as
          // 2px and a comment.
          slash: run('--slash', '1px / * 2px', '3px / * 4px'),
          slashRead: read('--slash', '2px/* 3px'),
          // A var() in a comment is resolved as on main, which throws for
          // one with no value (round 4 skipped it; out in round 7).
          resolved: run(
            'clip-path',
            'path(/*var(--astra-missing)*/"M0 0L10 10")',
            'path(/*var(--astra-missing)*/"M0,0 L20,20")'
          ),
          // éurl( is a function of its own: the path() in it is not at the
          // top level, so the value holds no number and switches (tempo
          // wrote L15 15 half way).
          eurl: run(
            '--eurl',
            'éurl(a() path("M0 0L10 10"))',
            'éurl(a() path("M0,0 L20,20"))'
          ),
        };
      });
      // The page takes both ends of each, and tempo's value half way.
      expect(result.filter).toEqual([
        'blur(1px) contrast(1)',
        'blur(3px) contrast(2)',
        'blur(2px) contrast(1.5)',
      ]);
      expect(result.before).toEqual([
        'path("M 0 0 L 10 10")',
        'path("M 0 0 L 20 20")',
        'path("M 0 0 L 15 15")',
      ]);
      expect(result.after).toEqual([
        'path("M 0 0 L 10 10")',
        'path("M 0 0 L 20 20")',
        'path("M 0 0 L 15 15")',
      ]);
      expect(result.margin).toEqual(['10px 20px', '30px 40px', '20px 30px']);
      expect(result.calc[2]).toBe(result.calcRead);
      expect(result.calc.every((v) => /^calc\(\d+px\)$/.test(v))).toBe(true);
      expect(result.slash).toEqual([
        '1px / * 2px',
        '3px / * 4px',
        '2px/ * 3px',
      ]);
      expect(result.slashRead).toBe('2px');
      expect(result.resolved).toEqual([
        'path("M 0 0 L 10 10")',
        'path("M 0 0 L 20 20")',
        '<div>: --astra-missing has no value; tempo resolves var() once, as it places the value, so a value that follows a tweened custom property goes in a stylesheet rule that reads it',
      ]);
      expect(result.eurl).toEqual([
        'éurl(a() path("M0 0L10 10"))',
        'éurl(a() path("M0,0 L20,20"))',
        'éurl(a() path("M0,0 L20,20"))',
      ]);
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: #url( and @path( are no functions, and a var() fallback keeps its comment (Opus, Sol, Fable, Astra, moot round 5)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        const read = (prop: string, v: string) => {
          el.style.setProperty(prop, v);
          const r = el.style.getPropertyValue(prop);
          el.style.removeProperty(prop);
          return r;
        };
        // What the page reads from each end and from tempo's value half
        // way, or the bind error.
        const run = (prop: string, a: string, b: string) => {
          const key = prop.startsWith('--')
            ? prop
            : prop.replace(/-(.)/g, (_, c: string) => c.toUpperCase());
          const ends = [read(prop, a), read(prop, b)];
          try {
            const p = createProgram();
            p.place(
              fromTo(
                el,
                { [key]: a },
                { [key]: b, duration: 1000, ease: 'linear' }
              ),
              { at: 0 }
            );
            p.write(500);
            const half = el.style.getPropertyValue(prop);
            p.restore();
            return [...ends, half];
          } catch (e) {
            return [...ends, (e as Error).message];
          }
        };
        return {
          // A hash and an at-keyword before the name: the ( opens a plain
          // block, so the path() is not at the top level and the value
          // holds no number (4a533ff wrote L15 15 half way).
          hash: [
            run(
              '--hash',
              '#url(a() path("M0 0L10 10"))',
              '#url(a() path("M0,0 L20,20"))'
            ),
            run('--hash', '#path("M0 0L10 10")', '#path("M0,0 L20,20")'),
            run('--hash', '@path("M0 0L10 10")', '@path("M0,0 L20,20")'),
          ],
          // The comment that leads the fallback was dropped, so the ends
          // did not match.
          fallback: run(
            'clip-path',
            'path(var(--missing, /**/ "M0 0L10 10"))',
            'path(/**/ "M0,0L20,20")'
          ),
        };
      });
      // The page takes both ends, and tempo's value half way.
      expect(result.fallback[0]).not.toBe('');
      expect(result.fallback.slice(1)).toEqual([
        'path("M 0 0 L 20 20")',
        'path("M 0 0 L 15 15")',
      ]);
      // The page takes both ends; tempo switches.
      expect(result.hash).toEqual([
        [
          '#url(a() path("M0 0L10 10"))',
          '#url(a() path("M0,0 L20,20"))',
          '#url(a() path("M0,0 L20,20"))',
        ],
        ['#path("M0 0L10 10")', '#path("M0,0 L20,20")', '#path("M0,0 L20,20")'],
        ['@path("M0 0L10 10")', '@path("M0,0 L20,20")', '@path("M0,0 L20,20")'],
      ]);
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: a colour function with a comment in it is opaque, and var() is resolved as on main (Astra, Sol, moot round 7)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        el.style.cssText = '--w: 10px; --a: 10px; --b: 2px';
        document.getElementById('stage')!.append(el);
        // What the page reads from each end, and its computed value at
        // tempo's value half way, or the bind error.
        const run = (prop: string, a: string, b: string) => {
          const ends = [a, b].map((v) => {
            el.style.setProperty(prop, v);
            const r = el.style.getPropertyValue(prop);
            el.style.removeProperty(prop);
            return r;
          });
          try {
            const p = createProgram();
            p.place(
              fromTo(
                el,
                { [prop]: a },
                { [prop]: b, duration: 1000, ease: 'linear' }
              ),
              { at: 0 }
            );
            p.write(500);
            const half = getComputedStyle(el).getPropertyValue(prop);
            p.restore();
            return [...ends, half];
          } catch (e) {
            return [...ends, (e as Error).message];
          }
        };
        return {
          // 6b7cc31 wrote purple half way, rgba(128, 0, 128, 0.5), where
          // without the comments it is half-transparent blue; main refused
          // both pairs at bind.
          commented: [
            run(
              'color',
              'rgb(255 /*from*/ 0 0 / 0)',
              'rgb(0 /*to*/ 0 255 / 1)'
            ),
            run(
              'color',
              'rgb(calc(255) /*a*/ 0 0 / 0)',
              'rgb(calc(0) /*b*/ 0 255 / 1)'
            ),
          ],
          // No colour is read from a name after U+00A0, which continues it.
          names: run(
            'animation-name',
            '/**/\u00a0red/**/',
            '/**/\u00a0blue/**/'
          ),
          // 6b7cc31 closed the inner var() at the value's end and threw for
          // --unused; main leaves the value to the page.
          unclosed: run(
            'width',
            'calc(10px + var(--w, var(--unused',
            'calc(30px + var(--w, var(--unused'
          ),
          // 7db1452 resolved the fallback's var()s and threw.
          nested: [
            run('width', 'var(--w, var(--w, calc(1px)) var(--unused))', '20px'),
            run('width', 'var(--a, var(--b) var(--none))', '20px'),
          ],
          // The var()'s ) is in the comment the value ends inside, which
          // CSS closes there.
          open: run('width', 'var(--missing,10px/*)', '20px/*'),
        };
      });
      expect(result.commented).toEqual([
        [
          'rgba(255, 0, 0, 0)',
          'rgb(0, 0, 255)',
          '<div> color: the endpoints do not match ("rgb(255 /*from*/ 0 0 / 0)" and "rgb(0 /*to*/ 0 255 / 1)"); set switch to make it discrete',
        ],
        [
          'rgba(255, 0, 0, 0)',
          'rgb(0, 0, 255)',
          '<div> color: the endpoints do not match ("rgb(calc(255) /*a*/ 0 0 / 0)" and "rgb(calc(0) /*b*/ 0 255 / 1)"); set switch to make it discrete',
        ],
      ]);
      // The page takes both names, and tempo switches.
      expect(result.names).toEqual(['\u00a0red', '\u00a0blue', '\u00a0blue']);
      expect(result.unclosed[2]).toBe('30px');
      expect(result.nested.map((r) => r[2])).toEqual(['15px', '15px']);
      // The page takes both ends, the first as var(--missing,10px.
      expect(result.open).toEqual(['var(--missing,10px', '20px', '15px']);
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: U+00A0 after a comment starts an ident, and the resolver reads an escaped url() as main does (Sol, Astra, moot rounds 5 and 7)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        document.getElementById('stage')!.append(el);
        const read = (prop: string, v: string) => {
          el.style.setProperty(prop, v);
          const r = el.style.getPropertyValue(prop);
          el.style.removeProperty(prop);
          return r;
        };
        // What the page reads from each end and from tempo's value half
        // way, or the bind error.
        const run = (prop: string, a: string, b: string) => {
          const key = prop.startsWith('--')
            ? prop
            : prop.replace(/-(.)/g, (_, c: string) => c.toUpperCase());
          const ends = [read(prop, a), read(prop, b)];
          try {
            const p = createProgram();
            p.place(
              fromTo(
                el,
                { [key]: a },
                { [key]: b, duration: 1000, ease: 'linear' }
              ),
              { at: 0 }
            );
            p.write(500);
            const half = el.style.getPropertyValue(prop);
            p.restore();
            return [...ends, half];
          } catch (e) {
            return [...ends, (e as Error).message];
          }
        };
        return {
          // CSS reads U+00A0 and the digits as one ident: tempo took the
          // space into the comment, tweened 50 and 60, and failed its
          // probe of 52.5.
          name: run('animation-name', '/**/\u00a050', '/**/\u00a060'),
          // The page reads the fragment as #currentColor; tempo puts the
          // element's colour in it, as main does, and refuses the value
          // (round 5 hid it; out in round 7, a follow-up on #1).
          filter: run(
            'filter',
            '\\75 rl(#currentColor) blur(1px)',
            '\\75 rl(#currentColor) blur(3px)'
          ),
        };
      });
      // The page takes both ends, drops the comment and keeps U+00A0 in
      // the name; the names switch.
      expect(result.name).toEqual(['\u00a050', '\u00a060', '\u00a060']);
      expect(result.filter[0]).not.toBe('');
      expect(result.filter[1]).not.toBe('');
      expect(result.filter[2]).toBe(
        '<div> filter: unknown property, or the page does not accept "\\\\75 rl(#currentColor) blur(1px)"'
      );
    } finally {
      await browser?.close();
    }
  });
  test(`${name}: a lone U+00A0 keeps the space after it (Opus, Fable, Sol, Astra, moot round 6)`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      await open(own);
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const result = await own.evaluate(() => {
        const { createProgram, fromTo } = (window as unknown as W).tempo;
        const el = document.createElement('div');
        el.style.display = 'grid';
        document.getElementById('stage')!.append(el);
        // What the page reads from each end and from tempo's value half
        // way, or the bind error.
        const run = (prop: string, a: string, b: string) => {
          const ends = [a, b].map((v) => {
            el.style.setProperty(prop, v);
            const r = el.style.getPropertyValue(prop);
            el.style.removeProperty(prop);
            return r;
          });
          try {
            const p = createProgram();
            p.place(
              fromTo(
                el,
                { [prop]: a },
                { [prop]: b, duration: 1000, ease: 'linear' }
              ),
              { at: 0 }
            );
            p.write(500);
            const half = el.style.getPropertyValue(prop);
            p.restore();
            return [...ends, half];
          } catch (e) {
            return [...ends, (e as Error).message];
          }
        };
        return {
          // Three line names: 1fef77c wrote [a U+00A0b] 20px half way,
          // two.
          grid: run(
            'grid-template-columns',
            '[a \u00a0 b] 10px',
            '[a \u00a0 b] 30px'
          ),
          // Refused at bind, the reason quoting the value glued.
          counter: run('counter-reset', 'a \u00a0 1', 'a \u00a0 3'),
        };
      });
      expect(result.grid).toEqual([
        '[a \u00a0 b] 10px',
        '[a \u00a0 b] 30px',
        '[a \u00a0 b] 20px',
      ]);
      // Refused, as a counter takes no fraction; the value in the reason
      // has its space (1fef77c quoted a U+00A01.6).
      expect(result.counter.slice(0, 2)).toEqual([
        'a 0 \u00a0 1',
        'a 0 \u00a0 3',
      ]);
      expect(result.counter[2]).toContain(
        'does not accept a \u00a0 1.6 between the ends'
      );
    } finally {
      await browser?.close();
    }
  });
}

/**
 * The plan of every pair, at full precision, and frames of the pair and of a
 * morph that captures it half way. It runs in Node and, as text, in a page.
 */
function plansAndFrames(w: W, ends: Record<string, string>): string[] {
  const { createProgram, fromTo, to } = w.tempo;
  const { morph, morphPlan } = w.path;
  const L = Object.keys(ends);
  return L.map((a, i) => {
    const out: string[] = [];
    L.forEach((b, j) => {
      if (a === b) return;
      out.push(JSON.stringify(morphPlan(ends[a]!, ends[b]!)));
      const o = { d: '' };
      const p = createProgram();
      p.place(
        fromTo(
          o,
          { d: ends[a]! },
          {
            d: { to: ends[b]!, morph: morph() },
            duration: 1000,
            ease: 'linear',
          }
        ),
        { at: 0 }
      );
      const c = ends[L[(i + j + 7) % L.length]!]!;
      p.place(
        to(o, {
          d: { to: c, morph: morph() },
          duration: 1000,
          ease: 'linear',
        }),
        { at: 500 }
      );
      for (const t of [370, 770, 1210]) {
        p.write(t);
        out.push(o.d);
      }
    });
    // FNV-1a, so that a page returns one short text per shape.
    let h = 0x811c9dc5;
    for (const c of out.join('\n'))
      h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return `${a} ${out.length} ${h.toString(16)}`;
  });
}

// Curves only: an arc is split with sin and cos, whose last digit an engine
// may choose, so the ends are given as step 1 has them in Node.
const ENDS = Object.fromEntries(
  names.map((n) => {
    const { segs } = checkOf(SH[n]!, SH['square']!).F[0]!;
    return [
      n,
      `M${segs[0]!.slice(0, 2).join(' ')}` +
        segs.map((s) => `C${s.slice(2).join(' ')}`).join('') +
        'Z',
    ];
  })
);

for (const { name, type, executablePath } of [
  { name: 'Chromium', type: chromium, executablePath: undefined },
  {
    name: 'Chrome 115',
    type: chromium,
    executablePath: CHROME_115,
  },
  { name: 'Firefox', type: firefox, executablePath: undefined },
  { name: 'WebKit', type: webkit, executablePath: undefined },
])
  test(`${name}: the plans and frames Node gives`, async ({ baseURL }) => {
    test.setTimeout(120_000);
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    // WebKit needs system libraries that not every machine has. Any other
    // browser that does not start fails the test.
    const browser = await type
      .launch(executablePath ? { executablePath } : {})
      .catch((e: Error) => {
        if (type !== webkit) throw e;
        return null;
      });
    test.skip(!browser, `${name} does not start here`);
    if (!browser) return;
    try {
      const page = await browser.newPage({ baseURL });
      await open(page);
      const got = await page.evaluate(
        `(${plansAndFrames})(window, ${JSON.stringify(ENDS)})`
      );
      expect(got).toEqual(
        plansAndFrames({ tempo: tempoSource, path: pathSource }, ENDS)
      );
    } finally {
      await browser.close();
    }
  });
