import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

// §8 decision 4: masks and lines() in Chromium, which lays out. lines()
// groups by offsetTop, so a running entrance does not change the grouping;
// the mask clips a word rising from below, and its 0.25em margin keeps the
// accents and descenders at rest.

type Tempo = typeof import('../src/index.ts');
type Split = typeof import('../src/split.ts');
type W = { tempo: Tempo; split: Split['split']; lines: Split['lines'] };

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
  // Monospace, so where the lines break does not depend on the font's
  // widths: words of four letters, two to a line in 10ch.
  await page.addStyleTag({
    content: `
      .lines { font: 20px/1.5 monospace; width: 10ch; margin: 0; }
      .lines.block .word { display: inline-block; }
      .ink { font: 48px/1 sans-serif; margin: 0; padding: 40px; width: max-content;
             background: white; color: black; }
      .ink .char, .ink .word { display: inline-block; }
    `,
  });
}

test('lines() groups words on two and three lines', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const out: Record<string, string[][]> = {};
    for (const display of ['inline', 'block']) {
      for (const text of [
        'aaaa bbbb cccc dddd',
        'aaaa bbbb cccc dddd eeee ffff',
        'aaaa bbbb cccc dddd eeee',
      ]) {
        const el = document.createElement('p');
        el.className = `lines ${display === 'block' ? 'block' : ''}`;
        el.textContent = text;
        document.getElementById('stage')!.append(el);
        const groups = w.lines(w.split(el, { by: 'words' }));
        out[`${display} ${text}`] = groups.map((g) =>
          g.map((s) => s.textContent!)
        );
        el.remove();
      }
    }
    return out;
  });
  for (const display of ['inline', 'block']) {
    expect(result[`${display} aaaa bbbb cccc dddd`]).toEqual([
      ['aaaa', 'bbbb'],
      ['cccc', 'dddd'],
    ]);
    expect(result[`${display} aaaa bbbb cccc dddd eeee ffff`]).toEqual([
      ['aaaa', 'bbbb'],
      ['cccc', 'dddd'],
      ['eeee', 'ffff'],
    ]);
    expect(result[`${display} aaaa bbbb cccc dddd eeee`]).toEqual([
      ['aaaa', 'bbbb'],
      ['cccc', 'dddd'],
      ['eeee'],
    ]);
  }
});

test('lines() keeps its grouping while an entrance moves the words', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const { createProgram, fromTo } = w.tempo;
    // By their boxes' tops, with the same half-height rule: what a helper
    // reading getBoundingClientRect() would give.
    const byRects = (spans: HTMLElement[]) => {
      let n = 0;
      let prev: DOMRect | null = null;
      for (const s of spans) {
        const r = s.getBoundingClientRect();
        if (!prev || r.top >= prev.top + prev.height / 2) n++;
        prev = r;
      }
      return n;
    };
    const run = (mask: boolean) => {
      const el = document.createElement('p');
      el.className = 'lines block';
      // Seven words on two lines: four, then three.
      el.style.width = '20ch';
      el.textContent = 'aaaa bbbb cccc dddd eeee ffff gggg';
      document.getElementById('stage')!.append(el);
      const spans = mask
        ? w.split(el, { by: 'words', mask: true })
        : w.split(el, { by: 'words' });
      const atRest = w.lines(spans).map((g) => g.length);
      // Every other word halfway through an entrance to 120%: at 60%.
      const p = createProgram();
      p.place(
        fromTo(
          spans.filter((_, i) => i % 2 === 1),
          { y: '0%' },
          { y: '120%', duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      p.write(50);
      const moved = w.lines(spans).map((g) => g.length);
      const translate = spans[1]!.style.translate;
      const rects = byRects(spans);
      p.restore();
      el.remove();
      return { atRest, moved, translate, rects };
    };
    return { plain: run(false), masked: run(true) };
  });
  for (const r of [result.plain, result.masked]) {
    expect(r.atRest).toEqual([4, 3]);
    expect(r.translate).toBe('0px 60%');
    expect(r.moved).toEqual([4, 3]);
    // The boxes would have split them into more lines.
    expect(r.rects).toBeGreaterThan(2);
  }
});

test('lines() measures masks: inner spans moved a full line down', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const el = document.createElement('p');
    el.className = 'lines block';
    el.textContent = 'aaaa bbbb cccc dddd eeee';
    document.getElementById('stage')!.append(el);
    const spans = w.split(el, { by: 'words', mask: true });
    // A positioned inner span: its own offsetTop moves, its mask's does not.
    spans[1]!.style.position = 'relative';
    spans[1]!.style.top = '1.5em';
    const p = w.tempo.createProgram();
    p.place(w.tempo.from(spans, { y: '100%', duration: 100 }), { at: 0 });
    p.write(0);
    const groups = w.lines(spans);
    const ownTop = spans[1]!.offsetTop;
    const maskTop = spans[1]!.parentElement!.offsetTop;
    el.remove();
    return {
      groups: groups.map((g) => g.map((s) => s.textContent!)),
      ownTop,
      maskTop,
    };
  });
  expect(result.groups).toEqual([['aaaa', 'bbbb'], ['cccc', 'dddd'], ['eeee']]);
  expect(result.ownTop).toBeGreaterThan(result.maskTop);
});

test('lines() under a scaled parent', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const out: string[][][] = [];
    for (const transform of ['scale(0.5)', 'scale(2.5)', 'scale(1, 0.3)']) {
      const outer = document.createElement('div');
      outer.style.transform = transform;
      outer.style.transformOrigin = '0 0';
      const el = document.createElement('p');
      el.className = 'lines block';
      el.textContent = 'aaaa bbbb cccc dddd eeee ffff';
      outer.append(el);
      document.getElementById('stage')!.append(outer);
      for (const mask of [false, true]) {
        const spans = w.split(el, { by: 'words', mask });
        out.push(w.lines(spans).map((g) => g.map((s) => s.textContent!)));
      }
      outer.remove();
    }
    return out;
  });
  for (const groups of result) {
    expect(groups).toEqual([
      ['aaaa', 'bbbb'],
      ['cccc', 'dddd'],
      ['eeee', 'ffff'],
    ]);
  }
});

test('lines() throws for spans with different offset parents', async ({
  page,
}) => {
  await open(page);
  const messages = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const a = document.createElement('p');
    a.textContent = 'one';
    const b = document.createElement('p');
    b.style.position = 'relative';
    b.textContent = 'two';
    stage.append(a, b);
    const spans = [
      ...w.split(a, { by: 'words' }),
      ...w.split(b, { by: 'words' }),
    ];
    const caught = (f: () => unknown) => {
      try {
        f();
        return 'no error';
      } catch (e) {
        return (e as Error).message;
      }
    };
    const shared = caught(() => w.lines(spans));
    const detached = document.createElement('p');
    detached.textContent = 'three';
    const none = caught(() => w.lines(w.split(detached, { by: 'words' })));
    a.remove();
    b.remove();
    return { shared, none };
  });
  expect(messages.shared).toMatch(/share an offset parent/);
  expect(messages.none).toMatch(/no offset parent/);
});

test('maskMargin is refused unless the margin takes it as a length', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const out: Record<string, string> = {};
    for (const margin of [
      '-1px',
      '10%',
      'content-box',
      'auto',
      '0',
      '2px',
      'calc(1px + 0.1em)',
      'initial',
      'inherit',
      'unset',
      'revert',
      'revert-layer',
      'var(--m)',
      // Round 2 (Sol, Astra, Fable): other spellings Chromium takes.
      '/**/initial',
      'initial/**/',
      '/**/inherit',
      '\\69 nitial',
      'v\\61r(--m)',
      'v\\61 r(--m)',
      'VAR(--m)',
      'var/**/(--m)',
      'if(style(--x: 1): 2px; else: 9px)',
      '--f()',
      '--f(1px)',
      'sibling-index()',
      'calc(1px * sibling-index())',
      'max(1px, 2px)',
      'anchor-size(width)',
      'random(1px, 2px)',
      '1px/**/',
      '/**/1px',
      '1px;',
      '1px}',
      'var(--m',
      'content-box 2px',
      '-0px',
      '1p\\78',
      // A single dimension, which the grammar takes.
      '+1px',
      '1e1px',
      ' 2px ',
      '.5em',
      '1Q',
      '1lh',
    ]) {
      const el = document.createElement('p');
      el.textContent = 'a';
      el.style.setProperty('--m', '-10px');
      try {
        const [span] = w.split(el, { mask: true, maskMargin: margin });
        out[margin] = span!.parentElement!.style.getPropertyValue(
          'overflow-clip-margin'
        );
      } catch (e) {
        out[margin] = `error ${(e as { code: string }).code}`;
      }
    }
    return out;
  });
  expect(result['-1px']).toBe('error state');
  expect(result['10%']).toBe('error state');
  expect(result['content-box']).toBe('error state');
  expect(result['auto']).toBe('error state');
  expect(result['2px']).toBe('2px');
  // Chromium 158 takes neither a unitless 0 nor calc() for the margin.
  expect(result['0']).toBe('error state');
  expect(result['calc(1px + 0.1em)']).toBe('error state');
  // Chromium takes these for both properties, but they are no length, and
  // a var() cannot be checked (--m is -10px here).
  for (const m of ['initial', 'inherit', 'unset', 'revert', 'revert-layer'])
    expect(result[m], m).toBe('error state');
  expect(result['var(--m)']).toBe('error state');
  // Only one non-negative number with a unit reaches the page.
  for (const m of [
    '/**/initial',
    'initial/**/',
    '/**/inherit',
    '\\69 nitial',
    'v\\61r(--m)',
    'v\\61 r(--m)',
    'VAR(--m)',
    'var/**/(--m)',
    'if(style(--x: 1): 2px; else: 9px)',
    '--f()',
    '--f(1px)',
    'sibling-index()',
    'calc(1px * sibling-index())',
    'max(1px, 2px)',
    'anchor-size(width)',
    'random(1px, 2px)',
    '1px/**/',
    '/**/1px',
    '1px;',
    '1px}',
    'var(--m',
    'content-box 2px',
    '-0px',
    '1p\\78',
  ])
    expect(result[m], m).toBe('error state');
  expect(result['+1px']).toBe('1px');
  expect(result['1e1px']).toBe('10px');
  expect(result[' 2px ']).toBe('2px');
  expect(result['.5em']).toBe('0.5em');
  expect(result['1Q']).toBe('1q');
  expect(result['1lh']).toBe('1lh');
});

test('a split, masked or not, breaks lines where the unsplit text does', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const make = (text: string, width: string) => {
      const el = document.createElement('p');
      el.style.cssText = `font: 20px/1.5 monospace; margin: 0; width: ${width}`;
      el.textContent = text;
      stage.append(el);
      return el;
    };
    const rows: {
      key: string;
      unsplit: number;
      plain: string[];
      masked: string[];
      maskedHeight: number;
    }[] = [];
    const cases: ['chars' | 'words', string, string][] = [
      // Opus: a line broke inside a word.
      ['chars', 'abcdefghij klm', '6ch'],
      // Fable.
      ['chars', 'aaaa bbbb cccc', '11.5ch'],
      ['chars', 'aaaa bbbb cccc', '12.5ch'],
      ['chars', 'aaaa bbbb cccc', '7.5ch'],
      ['chars', 'aaaa bbbb, cc', '9.5ch'],
      ['words', 'aaaa (bbbb) cc', '9.5ch'],
      ['words', 'aaaa 100% cc', '8.5ch'],
      ['words', 'aaaa bbbb, cc', '9.5ch'],
      ['words', 'Mål: 2–1 (straffe)', '9.5ch'],
      ['words', 'aa «bbbb» cc', '7.5ch'],
    ];
    for (const [by, text, width] of cases) {
      const u = make(text, width);
      const unsplit = u.offsetHeight;
      u.remove();
      // Unmasked spans, inline-block in their wrappers, break lines where
      // the unsplit text does.
      const p = make(text, width);
      const plain = w
        .lines(w.split(p, { by }))
        .map((g) => g.map((s) => s.textContent).join(''));
      p.remove();
      const m = make(text, width);
      const masked = w
        .lines(w.split(m, { by, mask: true }))
        .map((g) => g.map((s) => s.textContent).join(''));
      const maskedHeight = m.offsetHeight;
      m.remove();
      rows.push({
        key: `${by} ${text} @${width}`,
        unsplit,
        plain,
        masked,
        maskedHeight,
      });
    }
    return rows;
  });
  for (const r of result) {
    expect(r.masked, r.key).toEqual(r.plain);
    // As many lines as the unsplit text, at 30px each.
    expect(Math.round(r.unsplit / 30), r.key).toBe(r.plain.length);
    expect(Math.round(r.maskedHeight / 30), r.key).toBe(r.plain.length);
  }
  const byKey = Object.fromEntries(result.map((r) => [r.key, r.masked]));
  expect(byKey['chars abcdefghij klm @6ch']).toEqual(['abcdefghij', 'klm']);
  expect(byKey['words aaaa bbbb, cc @9.5ch']).toEqual(['aaaa', 'bbbb,cc']);
});

/**
 * In the page: the rows of the unsplit text, by a Range per character, and
 * the rows lines() gives for the split, at a width; white space left out,
 * no-break spaces shown as `~`, but at a row's edge, where lines() cannot
 * place a no-break space outside the spans, and thin spaces as `_`. A
 * split's row is also wrong where the element is not as tall as lines()
 * says (Opus, round 4).
 */
async function rowsAt(
  page: Page,
  cases: { text: string; widths: number[]; style?: string }[],
  modes: { by: 'chars' | 'words'; mask: boolean }[],
  /** Split without Intl.Segmenter. */
  fallback = false
): Promise<string[]> {
  return page.evaluate(
    ({ cases, modes, fallback }) => {
      const w = window as unknown as W;
      const I = Intl as { Segmenter?: unknown };
      const Segmenter = I.Segmenter;
      const stage = document.getElementById('stage')!;
      const make = (text: string, width: number, style: string) => {
        const el = document.createElement('p');
        el.style.cssText = `font: 20px/1.5 monospace; margin: 0; width: ${width}ch; ${style}`;
        el.textContent = text;
        stage.append(el);
        return el;
      };
      const show = (t: string) =>
        t
          .replace(/[\u00A0\u2007\u202F]/g, '~')
          .replace(/[\u1680\u2000-\u2006\u2008-\u200A\u205F]/g, '_')
          .replace(/[\s\u2060\uFEFF\u00AD\u200B\u200E]/g, '');
      const edge = (row: string) => row.replace(/^~+|~+$/g, '');
      const natural = (text: string, width: number, style: string) => {
        const el = make(text, width, style);
        const node = el.firstChild!;
        const rows: string[] = [];
        let top: number | null = null;
        const r = document.createRange();
        for (let k = 0; k < text.length; k++) {
          if (show(text[k]!) === '') continue;
          r.setStart(node, k);
          r.setEnd(node, k + 1);
          const rect = r.getClientRects()[0];
          if (!rect) continue;
          if (top === null || rect.top > top + 15) {
            rows.push('');
            top = rect.top;
          }
          rows[rows.length - 1] += show(text[k]!);
        }
        el.remove();
        return rows.map(edge).join(' | ');
      };
      const out: string[] = [];
      for (const { text, widths, style = '' } of cases) {
        for (const width of widths) {
          const nat = natural(text, width, style);
          for (const { by, mask } of modes) {
            const el = make(text, width, style);
            if (fallback) I.Segmenter = undefined;
            let spans: HTMLElement[];
            try {
              spans = w.split(el, mask ? { by, mask } : { by });
            } finally {
              I.Segmenter = Segmenter;
            }
            // The text between spans counts too: a no-break space.
            const rows = w.lines(spans).map((g) => {
              const range = document.createRange();
              range.setStartBefore(g[0]!);
              range.setEndAfter(g[g.length - 1]!);
              return edge(show(range.toString()));
            });
            const height = el.offsetHeight;
            const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
            el.remove();
            const got = rows.join(' | ');
            const tall = height === rows.length * lineHeight;
            if (got !== nat || !tall) {
              out.push(
                `${JSON.stringify(text)} @${width}ch ${style} ${by}${mask ? ' masked' : ''}: unsplit ${nat}, split ${got}${tall ? '' : `, ${height}px for ${rows.length} lines`}`
              );
            }
          }
        }
      }
      return out;
    },
    { cases, modes, fallback }
  );
}

/** Widths from a little past the longest word to the whole text, by 1ch. */
function widthsFor(text: string): number[] {
  const longest = Math.max(...text.split(/[ ]+/).map((w) => [...w].length));
  const out: number[] = [];
  for (let w = longest + 0.5; w <= [...text].length + 1; w += 1) out.push(w);
  return out;
}

const MASKED = [
  { by: 'words', mask: true },
  { by: 'chars', mask: true },
] as const;

const UNMASKED = [
  { by: 'words', mask: false },
  { by: 'chars', mask: false },
] as const;

const ALL = [...MASKED, ...UNMASKED];

/**
 * Punctuation inside a word. Round 2 (Opus, Fable, Sol, Astra): at every
 * width from the longest word to the whole text, the masked lines are the
 * unsplit text's.
 */
const PUNCTUATION = [
  // Fable's 43.
  'Brann-Molde 2-1',
  'Stilling 2-1 etter pause',
  'kl. 19:30 i kveld',
  'aaaa bb,cc dd',
  'aaaa f(x) bb',
  'sjanse 50/50 no',
  'ja/nei eller',
  'COVID-19 i Norge',
  'U-21 vant',
  'dato 2026-11-17 her',
  'aaaa 10:30-11:00 bb',
  'well-known fact',
  'aaaa a--b cc',
  'aaaa R&D cc',
  'aaaa C++ cc',
  'aaaa a=b cc',
  'hei!du der',
  'aaaa (H) bb',
  'pris 3,5 % opp',
  'aaa 1 000 kr b',
  'NRK.no/sport i dag',
  'Hva?Nei takk',
  'aaaa a…b cc',
  'aaaa a—b cc',
  'aaaa 5–0 cc',
  "aaaa rock'n'roll b",
  'aaaa «bb»,cc d',
  'aaaa bb/cc/dd ee',
  'tlf. 815-49-300 no',
  'aaaa a:b cc',
  'aaaa x;y cc',
  'aaaa a.b cc',
  'aaaa #1 cc',
  'aaaa @nrk cc',
  'aaaa a_b cc',
  'aaaa 1/2 cc',
  'aaaa a|b cc',
  'aaaa a*b cc',
  'aaaa a+b cc',
  'aaaa $5 cc',
  'aaaa 5$ cc',
  'aaaa a"b"c dd',
  'aaaa (a)(b) cc',
  // Opus.
  'aaaa well-known',
  'aaaa and/or bb',
  'kl. 10:30',
  'Score 2-1',
  '„Wort“, sagte',
  'see e.g. this',
  // Astra.
  'aaa a--b ccc',
  'aaa ("bbbb") cc',
  // Round 1's.
  'aaaa bbbb cccc',
  'aaaa bbbb, cc',
  'aaaa (bbbb) cc',
  'aaaa 100% cc',
  'Mål: 2–1 (straffe)',
  'aa «bbbb» cc',
  // The measured break table: hyphen-minus pairs, quotes, em dashes,
  // closing before opening, leading marks, CJK punctuation.
  'x a?-b a-"b" a-\'b a-«b a-(b',
  'x a—(b a»—b a——b a—"b ab—',
  'x a.(b) a,(b) a:(b) a;(b) a!(b) a/(b) a»(b)',
  'x -ab -12 …og ?x —x –x (-ab)',
  'x a‐b a‒b a―b a‑b a⸺b',
  'x ab「cd」ef ab、cd',
  // Round 3 (Fable): a hyphen-minus before a digit breaks only after an
  // ASCII letter or digit, a leading one only before an ASCII letter.
  'aaaa 8.-10. trinn',
  'fra 17.-19. mai',
  'aaaa 1.-3. plass',
  'opp 50%-70% i dag',
  'aaaa 5°-10° ute',
  'aaaa Bodø-2 vant',
  'aaaa (a)-1 bb',
  'aaaa kr.-5 bb',
  'aaaa é-1 bb',
  'inn- og -økonomi her',
  'aaaa -Åse bb',
  'x U-21 a1-2 1,5-2,5 §2-1',
  // A second hyphen-minus before a digit, and an em dash after opening
  // punctuation.
  'x 12--34 12?-34',
  'x a(—b a„—b a[—b a¿—b',
  'x a\u2011\u2013b a\u2011\u2010b a\u2011\u2012b',
  // Round 3 (Opus, Fable): a zero-width space is a break.
  'aaaa a\u200Bb cc',
  'Lang URL nrk.no/\u200Bsport/\u200Bfotball her',
  // A space then a format character (Fable).
  'x \u200Eab y',
  // Round 4 (Fable): a hyphen-minus breaks before an ASCII digit only.
  'aaaa 12-\u0663\u0664 bb',
  'x a-\u0663 1-\u0663 a-\u0969',
];
test('a split, masked or not, breaks lines where the unsplit text does: punctuation inside a word', async ({
  page,
}) => {
  await open(page);
  const bad = await rowsAt(
    page,
    // At 0.1ch, every break opportunity is taken.
    PUNCTUATION.map((text) => ({ text, widths: [0.1, ...widthsFor(text)] })),
    ALL
  );
  expect(bad).toEqual([]);
});

const N = '\u00A0';

/**
 * Words joined by a no-break space. Sol, Astra, Fable: U+00A0 became text
 * between two masks, and a line broke there.
 */
const NO_BREAK = [
  `aaa 1${N}000${N}kr b`,
  `pris 3,5${N}% opp`,
  `aaaa kl.${N}19 bb`,
  `aaa 17.${N}mai bb`,
  `aaaa H.${N}M. Kongen`,
  `a${N}b c`,
  `ab${N}cd ef`,
  `aaa 1${N}000 kr`,
  `aaa 1 000 kr`,
  `aaa 1 000 kr`,
  `aaaa a⁠b cc`,
  `aaaa a/⁠b cc`,
  `aaaa e‑post bb`,
  `aaaa 2‑1 bb`,
  // Round 3 (all four): no-break spaces in a row, which the segmenter
  // gives one token each.
  `a${N}${N}b c`,
  `aaaa 1${N}${N}000 kr bb`,
  `aaa kl.${N}${N}19 bb`,
  `pris kr${N}${N}50 nå`,
  `aaaa 1${N}\u2007000 bb`,
];
/** The no-break cases at their widths. */
function noBreakCases(): { text: string; widths: number[] }[] {
  return NO_BREAK.map((text) => ({
    text,
    widths: [
      ...widthsFor(text.replace(/[\u00A0\u2007\u202F]/g, 'x')),
      2,
      4,
      6.5,
      7.5,
      8.5,
      9.5,
    ],
  }));
}

test('a split, masked or not, keeps words joined by a no-break space on one line', async ({
  page,
}) => {
  await open(page);
  const all = noBreakCases();
  expect(await rowsAt(page, all, ALL)).toEqual([]);
  // Without Intl.Segmenter too.
  expect(await rowsAt(page, all, ALL, true)).toEqual([]);
});

const T = '\u2009';
const Z = '\u200B';
const THIN = '\u1680\u2000-\u2006\u2008-\u200A\u205F';
/** A thin space inside a run, which the fallback keeps in one word. */
const THIN_RUN = new RegExp(`\\S[${THIN}]|[${THIN}]\\S`);

/** Zero-width spaces, thin spaces and no-break spaces at a gap's edge. */
const GAPS = [
  // Round 4 (Opus): by words, a zero-width space after a word wider than
  // the line got a line of its own.
  `aa b${Z}c dd`,
  `Lang URL nrk.no/${Z}sport/${Z}fotball her`,
  `aaaa b${Z}${Z}c dd`,
  `aaaa b${Z} c dd`,
  // Round 4 (Opus): spaces that do not collapse (UAX #14 class BA): no
  // break before them, and after them not before closing punctuation.
  `Åpent kl. 10${T}–${T}12 hver dag`,
  `Han sa${T}: «nei» til det`,
  `aaaa bbbb${T}! cc`,
  `aa bb${T}cc dd ee${T}${T}ff`,
  `Pris 12${T}500 kr i dag`,
  `Tid 1${T}t 30${T}min igjen`,
  `aaaa bbbb${T}? cc`,
  `aaaa bbbb${T}% cc`,
  `aaaa bbbb${T}/ cc`,
  `aaaa bbbb${T}- cc`,
  `aaaa bbbb${T}) cc`,
  `aaaa bb${T}(cc) dd`,
  `aaaa bb${T}«cc» dd`,
  `aaaa ${T}bb cc`,
  `aaaa bb ${T} cc`,
  `${T}aaaa bb cc`,
  `aaaa bbbb${T} cc dd`,
  `aaaa ${T}(bb) cc`,
  `aaaa bb${T}—cc dd`,
  ...['\u2002', '\u2003', '\u2006', '\u200A', '\u205F', '\u1680'].map(
    (s) => `aa bb${s}cc dd${s}: ee${s}${s}ff`
  ),
  // Round 4 (Fable): a no-break space next to a space or at the text's
  // edge was text beside a mask, which a line broke at.
  `Dette er${N} viktig nå`,
  `aaaa ${N}bbb cc`,
  `${N}aaaa bbb cc`,
  `aaaa bbb cc${N}`,
  `aa${N} ${N}bb cc`,
  `aaaa bb${N}${Z}cc dd`,
];
test('a split, masked or not, keeps a zero-width space, a thin space or an edge no-break space where the unsplit text has it', async ({
  page,
}) => {
  await open(page);
  const cases = GAPS.map((text) => ({
    text,
    widths: [
      0.1,
      1.1,
      ...widthsFor(text),
      2.5,
      3.5,
      4.5,
      5.5,
      6.5,
      7.5,
      8.5,
      13.5,
    ],
  }));
  expect(await rowsAt(page, cases, ALL)).toEqual([]);
  // Without Intl.Segmenter a run with a thin space is one word, the safe
  // side; the rest holds.
  const fallback = cases.filter((c) => !THIN_RUN.test(c.text));
  expect(fallback.length).toBe(11);
  expect(await rowsAt(page, fallback, ALL, true)).toEqual([]);
  // A line breaks after a thin space before a no-break space. By words the
  // no-break space goes with the word after, masked or not; by characters
  // the word stays whole there, the safe side.
  const thinNoBreak = [`aaaa bb${T}${N}cc dd`, `aaaa bb${T}${N}${N}cc dd`];
  const thin = thinNoBreak.map((text) => ({
    text,
    widths: [0.1, ...widthsFor(text), 5.5, 8.5],
  }));
  const byWords = [MASKED[0], UNMASKED[0]];
  expect(await rowsAt(page, thin, byWords)).toEqual([]);
  expect(await rowsAt(page, thin, byWords, true)).toEqual([]);
});

test('what a split cannot follow: breaks inside a word', async ({ page }) => {
  await open(page);
  // SPEC §8.4: a mask never breaks inside, so CJK between ideographs (at
  // 0.1ch, every break is taken), overflow-wrap, word-break, soft hyphens
  // and a break inside a word do not reach a masked word (Sol, Astra, Opus,
  // Fable). The masked lines differ from the unsplit text's here. So do the
  // unmasked ones, whose spans are inline-block: by words a span does not
  // wrap, by characters its word wrapper.
  const cases = [
    { text: '東京都に住んでいます。', widths: [0.1], wide: true },
    { text: '東京都に住んでいます。', widths: [3], wide: true },
    { text: '日本語のテキストです', widths: [0.1], wide: true },
    {
      text: 'aaaa fotballandslaget',
      widths: [10.5],
      style: 'overflow-wrap: anywhere',
      wide: true,
    },
    {
      text: 'aaaa bbbb cccc',
      widths: [7],
      style: 'word-break: break-all',
      wide: false,
    },
    // Round 3 (Opus, Sol, Fable): words that wrapped inside their masks.
    {
      text: 'aaaa fot\u00ADball\u00ADlands\u00ADlaget',
      widths: [8],
      wide: true,
    },
    { text: 'Pris $3–$5 per stk', widths: [4.5], wide: true },
  ];
  for (const c of cases) {
    for (const { by, mask } of ALL) {
      const bad = await rowsAt(page, [c], [{ by, mask }]);
      expect(bad, `${by} ${mask} ${c.text} @${c.widths[0]}ch`).toHaveLength(1);
    }
  }
  // Every mask, and every unmasked span, is one line tall, and by
  // characters every word wrapper is on one line: a word wider than the
  // line overflows it in all four modes, and lines() counts each line once.
  const result = await page.evaluate(
    ({ cases, all }) => {
      const w = window as unknown as W;
      const stage = document.getElementById('stage')!;
      const out: Record<
        string,
        {
          intact: boolean;
          heights: number[];
          wrappers: number[];
          overflows: boolean;
          lines: number;
          height: number;
        }
      > = {};
      for (const { text, widths, style = '' } of cases) {
        for (const { by, mask } of all) {
          const el = document.createElement('p');
          el.style.cssText = `font: 20px/1.5 monospace; margin: 0; width: ${widths[0]}ch; ${style}`;
          el.textContent = text;
          stage.append(el);
          const spans = w.split(el, mask ? { by, mask } : { by });
          const masks = mask ? spans.map((s) => s.parentElement!) : spans;
          const wrappers = [
            ...new Set(masks.map((m) => m.parentElement!)),
          ].filter((p) => p !== el);
          out[`${by} ${mask} ${text} @${widths[0]}ch`] = {
            intact: el.textContent === text,
            heights: [...new Set(masks.map((m) => m.offsetHeight))],
            wrappers: [
              ...new Set(wrappers.map((p) => p.getClientRects().length)),
            ],
            overflows: el.scrollWidth > el.clientWidth,
            lines: w.lines(spans).length,
            height: el.offsetHeight,
          };
          el.remove();
        }
      }
      return out;
    },
    { cases, all: ALL }
  );
  for (const c of cases) {
    for (const { by, mask } of ALL) {
      const key = `${by} ${mask} ${c.text} @${c.widths[0]}ch`;
      const r = result[key]!;
      expect(r.intact, key).toBe(true);
      expect(r.heights, key).toEqual([30]);
      if (by === 'chars') expect(r.wrappers, key).toEqual([1]);
      expect(r.overflows, key).toBe(c.wide);
      expect(r.lines * 30, key).toBe(r.height);
    }
  }
  // By words and by characters, masked or not, the same lines.
  for (const c of cases) {
    const at = `${c.text} @${c.widths[0]}ch`;
    const heights = ALL.map(({ by, mask }) => result[`${by} ${mask} ${at}`]!);
    for (const r of heights) expect(r.height, at).toBe(heights[0]!.height);
  }
});

test('a split drops kerning and ligatures across its spans’ edges, masked or not, so a split text can be wider', async ({
  page,
}) => {
  await open(page);
  // Round 3 (Fable): kerning and ligatures stop at an atomic inline's edge,
  // by characters between all letters, by words at the spaces in a font
  // that kerns against them. Unmasked spans are inline-block, atomic
  // inlines too, and drop them as masks do.
  // Without kerning and ligatures on the element, every split has the
  // unsplit width. Round 4 (Sol, Astra, Opus, Fable): the font is named, and
  // no threshold depends on it.
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const out: Record<string, number> = {};
    const cases = [
      [
        'kerned',
        'AVATAR To TV Team',
        "48px 'Liberation Sans', Arial, sans-serif",
      ],
      ['ligatures', 'office affair fjord', "48px 'DejaVu Sans', sans-serif"],
    ];
    const styles = [
      ['auto', ''],
      ['no kerning', 'font-kerning: none'],
      ['neither', 'font-kerning: none; font-variant-ligatures: none'],
    ];
    for (const [name, text, font] of cases) {
      for (const [style, css] of styles) {
        const width = (options?: { by: 'chars' | 'words'; mask?: boolean }) => {
          const el = document.createElement('p');
          el.style.cssText = `font: ${font}; margin: 0; width: max-content; ${css}`;
          el.textContent = text!;
          stage.append(el);
          if (options) w.split(el, options);
          const px = el.getBoundingClientRect().width;
          el.remove();
          return px;
        };
        const unsplit = width();
        const key = `${name} ${style}`;
        out[key] = unsplit;
        out[`${key} chars`] = width({ by: 'chars' }) - unsplit;
        out[`${key} words`] = width({ by: 'words' }) - unsplit;
        out[`${key} chars masked`] =
          width({ by: 'chars', mask: true }) - unsplit;
        out[`${key} words masked`] =
          width({ by: 'words', mask: true }) - unsplit;
      }
    }
    return out;
  });
  const near = (key: string) =>
    expect(Math.abs(result[key]!), key).toBeLessThan(0.5);
  // Unmasked spans have the masked width: what follows for masks holds
  // for them.
  for (const name of ['kerned', 'ligatures']) {
    for (const style of ['auto', 'no kerning', 'neither']) {
      for (const by of ['chars', 'words']) {
        const key = `${name} ${style} ${by}`;
        expect(
          Math.abs(result[key]! - result[`${key} masked`]!),
          key
        ).toBeLessThan(0.5);
      }
    }
  }
  // Kerned, masks widen the text, by characters more than by words, which
  // lose only the kerning against the spaces (Liberation Sans: +27.6 and
  // +2.6 px; DejaVu Sans: +30.0 and +0.03 px).
  const chars = result['kerned auto chars masked']!;
  const words = result['kerned auto words masked']!;
  expect(chars).toBeGreaterThan(words);
  expect(words).toBeGreaterThan(-0.5);
  // Without kerning a ligature still breaks at a character's mask, in a
  // font that makes ligatures here (DejaVu Sans: +1.56 px).
  near('kerned no kerning chars masked');
  near('kerned no kerning words masked');
  if (
    Math.abs(result['ligatures no kerning']! - result['ligatures neither']!) >
    0.5
  ) {
    expect(result['ligatures no kerning chars masked']).toBeGreaterThan(0.5);
  }
  // Without either, every split has the unsplit width.
  for (const name of ['kerned', 'ligatures']) {
    for (const k of ['chars', 'words', 'chars masked', 'words masked']) {
      near(`${name} neither ${k}`);
    }
  }
});

test('a masked inner span moves by its own height with no stylesheet', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const out: Record<string, number> = {};
    for (const by of ['words', 'chars'] as const) {
      const el = document.createElement('p');
      el.style.cssText = 'font: 20px/1.5 monospace; margin: 0';
      el.textContent = 'ab cd';
      document.getElementById('stage')!.append(el);
      const spans = w.split(el, { by, mask: true });
      const p = w.tempo.createProgram();
      p.place(
        w.tempo.fromTo(
          spans,
          { y: '100%' },
          { y: '0%', duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      p.write(0);
      const s = spans[0]!;
      const moved = s.getBoundingClientRect().top;
      const mask = s.parentElement!.getBoundingClientRect().top;
      out[by] = (moved - mask) / s.getBoundingClientRect().height;
      el.remove();
    }
    return out;
  });
  expect(result.words).toBeCloseTo(1, 2);
  expect(result.chars).toBeCloseTo(1, 2);
});

test('an unmasked span moves by x, y and rotate with no stylesheet', async ({
  page,
}) => {
  await open(page);
  // Inline, a span ignores translate and rotate, so the spans are
  // inline-block (#1).
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const out: Record<string, { dx: number; dy: number; turned: number }> = {};
    for (const by of ['words', 'chars'] as const) {
      const el = document.createElement('p');
      el.style.cssText = 'font: 20px/1.5 monospace; margin: 0';
      el.textContent = 'abc de';
      document.getElementById('stage')!.append(el);
      const spans = w.split(el, { by });
      const s = spans[0]!;
      const rest = s.getBoundingClientRect();
      const p = w.tempo.createProgram();
      p.place(
        w.tempo.fromTo(
          spans,
          { x: 10, y: '100%' },
          { x: 0, y: '0%', duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      p.write(0);
      const moved = s.getBoundingClientRect();
      p.restore();
      const q = w.tempo.createProgram();
      q.place(w.tempo.to(spans, { rotate: 90, duration: 100 }), { at: 0 });
      q.write(100);
      const turned = s.getBoundingClientRect();
      q.restore();
      out[by] = {
        dx: moved.left - rest.left,
        dy: (moved.top - rest.top) / rest.height,
        // A quarter turn swaps the box's width and height.
        turned: turned.width / rest.height,
      };
      el.remove();
    }
    return out;
  });
  for (const by of ['words', 'chars']) {
    expect(result[by]!.dx, by).toBeCloseTo(10, 1);
    expect(result[by]!.dy, by).toBeCloseTo(1, 2);
    expect(result[by]!.turned, by).toBeCloseTo(1, 2);
  }
});

/**
 * The lines lines() gives, as each span's index, for an unmasked split at
 * each width, with the spans inline-block in their wrappers and with every
 * style split() set taken off: an inline span in a wrapper with no style
 * breaks lines as the unsplit text does, which is what split() made before
 * the spans were inline-block. The cases where the two differ.
 */
async function changedLines(
  page: Page,
  cases: { text: string; widths: number[] }[],
  /** Split without Intl.Segmenter. */
  fallback = false
): Promise<string[]> {
  return page.evaluate(
    ({ cases, fallback }) => {
      const w = window as unknown as W;
      const I = Intl as { Segmenter?: unknown };
      const Segmenter = I.Segmenter;
      const stage = document.getElementById('stage')!;
      const out: string[] = [];
      for (const { text, widths } of cases) {
        for (const by of ['words', 'chars'] as const) {
          for (const width of widths) {
            const el = document.createElement('p');
            el.style.cssText = `font: 20px/1.5 monospace; margin: 0; width: ${width}ch`;
            el.textContent = text;
            stage.append(el);
            if (fallback) I.Segmenter = undefined;
            let spans: HTMLElement[];
            try {
              spans = w.split(el, { by });
            } finally {
              I.Segmenter = Segmenter;
            }
            const index = new Map(spans.map((s, i) => [s, i]));
            const rows = () =>
              w
                .lines(spans)
                .map((g) => g.map((s) => index.get(s)).join(','))
                .join(' | ');
            const now = rows();
            const styled = Array.from(el.querySelectorAll('[style]'));
            for (const e of styled) e.removeAttribute('style');
            const before = rows();
            el.remove();
            if (styled.length === 0) {
              out.push(`${JSON.stringify(text)} ${by}: no style to take off`);
            } else if (now !== before) {
              out.push(
                `${JSON.stringify(text)} @${width}ch ${by}: inline ${before}, inline-block ${now}`
              );
            }
          }
        }
      }
      return out;
    },
    { cases, fallback }
  );
}

test('unmasked spans break lines where they did inline, span by span', async ({
  page,
}) => {
  await open(page);
  // Fable: an inline-block span is an atomic inline, which a line may
  // break around, so the word and no-break group wrappers come with it.
  // Every case of the line tests above, each span on the same line as
  // when it was inline, but those with Arabic digits, which keep inline
  // spans unmasked (below).
  const gaps = GAPS.map((text) => ({
    text,
    widths: [0.1, 1.1, ...widthsFor(text), 2.5, 4.5, 6.5, 8.5, 13.5],
  }));
  const cases = [
    ...PUNCTUATION.filter((text) => !/[\u0660-\u0669]/u.test(text)).map(
      (text) => ({ text, widths: [0.1, ...widthsFor(text)] })
    ),
    ...noBreakCases(),
    ...gaps,
    // CJK on one line.
    ...['東京都に住んでいます。', '日本語のテキストです', 'ab「cd」ef、gh'].map(
      (text) => ({ text, widths: [30] })
    ),
  ];
  expect(await changedLines(page, cases)).toEqual([]);
  // Without Intl.Segmenter, as the line tests: a run is one word, so
  // where Chromium breaks inside one (punctuation, a thin space) the safe
  // side holds it together.
  const fallback = [
    ...noBreakCases(),
    ...gaps.filter((c) => !THIN_RUN.test(c.text)),
  ];
  expect(await changedLines(page, fallback, true)).toEqual([]);
  // Where the inline spans broke inside a word, they differ, as the masked
  // ones do (the test above): CJK between its ideographs, which are 2ch
  // wide here, at 0.1ch and where a line ends inside a word. By words at
  // 0.1ch each word has a line both ways: an inline one that wraps counts
  // where it starts.
  const cjk = await changedLines(page, [
    { text: '東京都に住んでいます。', widths: [0.1, 11.5] },
    { text: '日本語のテキストです', widths: [10.5] },
  ]);
  expect(cjk.map((r) => r.slice(0, r.indexOf(':')))).toEqual([
    '"東京都に住んでいます。" @11.5ch words',
    '"東京都に住んでいます。" @0.1ch chars',
    '"東京都に住んでいます。" @11.5ch chars',
    '"日本語のテキストです" @10.5ch words',
    '"日本語のテキストです" @10.5ch chars',
  ]);
});

/**
 * Ink in a screenshot of an element: for each row, the number of pixels
 * darker than mid grey.
 */
async function inkRows(page: Page, selector: string): Promise<number[]> {
  const png = await page.locator(selector).screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: 'image/png' })
    );
    const c = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const rows: number[] = [];
    for (let y = 0; y < c.height; y++) {
      let n = 0;
      for (let x = 0; x < c.width; x++) {
        if (data[(y * c.width + x) * 4]! < 128) n++;
      }
      rows.push(n);
    }
    return rows;
  }, png.toString('base64'));
}

const sum = (rows: number[]) => rows.reduce((a, b) => a + b, 0);

test('a masked entrance is clipped by the mask; the margin keeps accents and descenders', async ({
  page,
}) => {
  await open(page);
  // Three copies of one title: plain, masked, masked with a 0 margin.
  const box = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const make = (id: string) => {
      const el = document.createElement('p');
      el.id = id;
      el.className = 'ink';
      el.textContent = 'Åsgård jpg';
      stage.append(el);
      return el;
    };
    const plain = w.split(make('plain'), { by: 'chars' });
    const masked = w.split(make('masked'), { by: 'chars', mask: true });
    const zero = w.split(make('zero'), {
      by: 'chars',
      mask: true,
      maskMargin: '0px',
    });
    const p = w.tempo.createProgram();
    p.place(
      w.tempo.from([...plain, ...masked, ...zero], {
        y: '100%',
        duration: 400,
        ease: 'linear',
      }),
      { at: 0 }
    );
    (window as unknown as { p: typeof p }).p = p;
    p.write(0);
    const mask = masked[0]!.parentElement!.getBoundingClientRect();
    const el = document.getElementById('masked')!.getBoundingClientRect();
    return {
      maskTop: mask.top - el.top,
      maskBottom: mask.bottom - el.top,
      em: 48,
    };
  });
  const write = (t: number) =>
    page.evaluate(
      (t) =>
        (window as unknown as { p: { write(t: number): void } }).p.write(t),
      t
    );

  // At the start, every character is a full line below its mask. Only ink
  // that rises above a character's box (Å's ring) can show inside the mask;
  // below it, the 0 margin shows nothing and the 0.25em margin only its
  // strip, while the plain characters show in full.
  const dpr = await page.evaluate(() => devicePixelRatio);
  const below = (rows: number[], from: number) =>
    sum(rows.slice(Math.ceil(from * dpr) + 1));
  const zeroStart = await inkRows(page, '#zero');
  const maskedStart = await inkRows(page, '#masked');
  const plainStart = await inkRows(page, '#plain');
  expect(below(zeroStart, box.maskBottom)).toBe(0);
  expect(below(maskedStart, box.maskBottom)).toBeGreaterThan(0);
  expect(below(maskedStart, box.maskBottom + 0.25 * box.em)).toBe(0);
  expect(below(plainStart, box.maskBottom + 0.25 * box.em)).toBeGreaterThan(0);

  // Halfway, the masked title shows less than the plain one.
  await write(200);
  const plainMid = await inkRows(page, '#plain');
  const maskedMid = await inkRows(page, '#masked');
  expect(sum(maskedMid)).toBeGreaterThan(0);
  expect(sum(maskedMid)).toBeLessThan(sum(plainMid));

  // At rest, the 0.25em margin keeps every pixel of Å's ring, the accent
  // and the descenders; a 0 margin cuts them.
  await write(400);
  const plainEnd = await inkRows(page, '#plain');
  const maskedEnd = await inkRows(page, '#masked');
  const zeroEnd = await inkRows(page, '#zero');
  expect(maskedEnd).toEqual(plainEnd);
  expect(sum(zeroEnd)).toBeLessThan(sum(plainEnd));
  // The ink reaches outside the mask's box, above and below.
  const firstInk = plainEnd.findIndex((n) => n > 0);
  const lastInk =
    plainEnd.length - 1 - [...plainEnd].reverse().findIndex((n) => n > 0);
  expect(firstInk).toBeLessThan(box.maskTop * dpr);
  expect(lastInk).toBeGreaterThan(box.maskBottom * dpr);
});

test('unmasked right-to-left and Arabic text keep the unsplit order and width', async ({
  page,
}) => {
  await open(page);
  // Sol, Fable: an inline-block is neutral in bidi ordering and stops
  // shaping at its edge, so inline-block spans showed Hebrew letters and
  // words reversed in an ltr element, `321` for `(123)` in rtl, `fedcba`
  // for `abc def` in rtl, and Arabic in isolated forms, about 40% wider.
  // Such text keeps the inline spans unmasked: every character where the
  // unsplit text has it, and the same width.
  const cases: [string, 'ltr' | 'rtl'][] = [
    ['שלום עולם', 'ltr'],
    ['שלום עולם', 'rtl'],
    ['Hello שלום world', 'ltr'],
    ['Hello שלום world', 'rtl'],
    ['שלום (123) עולם', 'rtl'],
    ['abc def', 'rtl'],
    ['مرحبا بالعالم', 'ltr'],
    ['مرحبا بالعالم', 'rtl'],
    // Arabic numbers: a neutral between two of them takes right-to-left,
    // so inline-block spans showed `٣ - ٢` for the unsplit `٢ - ٣` (Fable).
    ['٣ - ٢', 'ltr'],
    ['aaaa ٣٤ ٥٦ bb', 'ltr'],
    ['Score ٣ ٢', 'ltr'],
    ['aaaa 12-٣٤ bb', 'ltr'],
    // The Arabic comma and per-mille sign reorder nothing: inline-block
    // spans keep their order (Sol).
    ['hello، world', 'ltr'],
    ['a؉ b', 'ltr'],
  ];
  const result = await page.evaluate((cases) => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const make = (text: string, dir: string) => {
      const el = document.createElement('p');
      el.dir = dir;
      el.style.cssText =
        "font: 32px 'DejaVu Sans', sans-serif; margin: 0; width: max-content";
      el.textContent = text;
      stage.append(el);
      return el;
    };
    /** Each character's left and right edges, in text order. */
    const edges = (el: HTMLElement) => {
      const out: string[] = [];
      const left = el.getBoundingClientRect().left;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const r = document.createRange();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent!;
        for (let k = 0; k < t.length; k++) {
          if (/\s/.test(t[k]!)) continue;
          r.setStart(n, k);
          r.setEnd(n, k + 1);
          const rect = r.getBoundingClientRect();
          out.push(
            `${t[k]} ${Math.round(rect.left - left)}-${Math.round(rect.right - left)}`
          );
        }
      }
      return out;
    };
    const out: Record<
      string,
      { unsplit: string[]; split: string[]; width: number; inline: boolean }
    > = {};
    for (const [text, dir] of cases) {
      const u = make(text, dir);
      const unsplit = edges(u);
      const width = u.getBoundingClientRect().width;
      u.remove();
      for (const by of ['chars', 'words'] as const) {
        const el = make(text, dir);
        const spans = w.split(el, { by });
        out[`${by} ${dir} ${text}`] = {
          unsplit,
          split: edges(el),
          width: el.getBoundingClientRect().width - width,
          inline: spans.every((s) => getComputedStyle(s).display === 'inline'),
        };
        el.remove();
      }
    }
    return out;
  }, cases);
  const bad: string[] = [];
  for (const [key, r] of Object.entries(result)) {
    if (r.split.join() !== r.unsplit.join()) {
      bad.push(`${key}: order ${r.unsplit.join()} split ${r.split.join()}`);
    }
    if (key.endsWith('، world') || key.endsWith('؉ b')) {
      if (r.inline) bad.push(`${key}: inline`);
      continue;
    }
    if (Math.abs(r.width) >= 0.5) bad.push(`${key}: ${r.width}px wider`);
    if (!r.inline) bad.push(`${key}: not inline`);
  }
  expect(bad).toEqual([]);
});

/**
 * In the page: each case's root, unsplit and then with its element `#t`
 * split, each character's left and right edges in text order, the width,
 * and whether the spans are inline. A case is the HTML of a root put in
 * the stage, or a function that builds it out of the document.
 */
async function orders(
  page: Page,
  cases: Record<string, string>,
  build?: 'detached'
): Promise<
  Record<
    string,
    { unsplit: string; split: string; width: number; inline: boolean }
  >
> {
  return page.evaluate(
    ([cases, build]) => {
      const w = window as unknown as W;
      const stage = document.getElementById('stage')!;
      const css =
        "font: 32px 'DejaVu Sans', sans-serif; margin: 0; width: max-content";
      const edges = (root: Element) => {
        const out: string[] = [];
        const left = root.getBoundingClientRect().left;
        // A split element moved into a shadow root is measured there, and
        // a data-shadow element's shadow text after the light text.
        const scopes: Node[] = [
          root.querySelector('[data-host]')?.shadowRoot ?? root,
        ];
        const shadow = root.querySelector('[data-shadow]')?.shadowRoot;
        if (shadow) scopes.push(shadow);
        const r = document.createRange();
        for (const scope of scopes) {
          const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const t = n.textContent!;
            for (let k = 0; k < t.length; k++) {
              if (/\s/.test(t[k]!)) continue;
              r.setStart(n, k);
              r.setEnd(n, k + 1);
              const rect = r.getBoundingClientRect();
              out.push(
                `${t[k]} ${Math.round(rect.left - left)}-${Math.round(rect.right - left)}`
              );
            }
          }
        }
        return out.join();
      };
      const make = (html: string) => {
        const root = document.createElement('div');
        root.style.cssText = css;
        root.innerHTML = html;
        // An element with data-shadow gets that markup as its open shadow
        // root.
        for (const host of root.querySelectorAll('[data-shadow]')) {
          host.attachShadow({ mode: 'open' }).innerHTML =
            host.getAttribute('data-shadow')!;
        }
        return root;
      };
      const out: Record<
        string,
        { unsplit: string; split: string; width: number; inline: boolean }
      > = {};
      for (const [key, html] of Object.entries(cases)) {
        const u = make(html);
        stage.append(u);
        const unsplit = edges(u);
        const width = u.getBoundingClientRect().width;
        u.remove();
        for (const by of ['chars', 'words'] as const) {
          const root = make(html);
          const t =
            root.querySelector<HTMLElement>('#t') ??
            root
              .querySelector('[data-shadow]')!
              .shadowRoot!.querySelector<HTMLElement>('#t')!;
          // Out of the document, split before attaching.
          if (build === 'detached') {
            root
              .querySelector('[data-host]')
              ?.attachShadow({ mode: 'open' })
              .append(t);
          } else {
            stage.append(root);
          }
          const spans = w.split(t, { by });
          stage.append(root);
          out[`${by} ${key}`] = {
            unsplit,
            split: edges(root),
            width: root.getBoundingClientRect().width - width,
            inline: spans.every(
              (s) => getComputedStyle(s).display === 'inline'
            ),
          };
          root.remove();
        }
      }
      return out;
    },
    [cases, build] as const
  );
}

test('a span edge after a virama: by characters such text keeps inline spans', async ({
  page,
}) => {
  await open(page);
  // Fable: a span edge after a virama stops shaping, so a conjunct the
  // grapheme segmenter does not hold together falls apart (Kannada 196px to
  // 277px with Noto Sans Kannada). By characters such text keeps inline
  // spans, in Chromium 158 and 115, whose segmenters differ (Khmer,
  // Myanmar, Balinese and Javanese split only in 115); by words only a
  // word's edges count, and these words end in no virama, but those below
  // under `both` do. Without the fonts on the test machine the widths are
  // tofu, so the test checks the spans: inline, or none ending in a virama
  // before a letter.
  const split = {
    Kannada: 'ಕನ್ನಡ ಕ್ಷಮಿಸಿ',
    Tamil: 'ஸ்ரீ பக்ஷி',
    Sinhala: 'ශ්‍රී ලංකා',
    Gurmukhi: 'ਪ੍ਰਕਾਸ਼',
    // A grapheme that starts with a mark, which the segmenter splits off
    // its letter (Myanmar's vowel sign aa and visarga), shaped alone on a
    // dotted circle (Fable: 215px to 331px).
    'Myanmar sports': 'အားကစား',
    'Myanmar football': 'ဘောလုံး',
    'Myanmar weather': 'ရာသီဥတု',
    // By words, words that end in the asat, which joins nothing, keep
    // inline-block spans (253px either way).
    'Myanmar words ending in the asat': 'ကျွန်တော်သွားမယ်',
    // A virama before something most scripts don't join across, which
    // these do: a reph on a dotted circle, a Myanmar stack across a
    // zero-width space, a kinzi on punctuation (Fable, Sol).
    'Devanagari reph on a dotted circle': 'र्◌',
    'Myanmar kinzi on a full stop': 'အင်္။',
    // A Myanmar stack across U+FEFF, which \s takes for white space
    // (ဒ္ U+FEFF ဓ 20px unsplit, 42px cut).
    'Myanmar stack across U+FEFF': 'ဒ္\uFEFFဓ',
    // A virama and a zero-width joiner change the font a following symbol
    // falls back to (Fable).
    'Sinhala zero-width joiner, full stop': 'ශ්\u200D.',
  };
  // By words too: a word that ends in Myanmar's virama before a zero-width
  // space (72px cut, 36px unsplit), and a word the word segmenter cuts
  // inside a grapheme, after the kinzi (55px to 74px at 32px in 158).
  // And a mark after a no-break space, which sits on it unsplit (मात्रा
  // U+00A0 ा 69px, 85px cut), or after a zero-width space, which the
  // grapheme segmenter splits off.
  const both = {
    'Myanmar stack across a zero-width space': 'က္\u200Bက',
    'Myanmar kinzi cut by the word segmenter': 'အင်္ဂ',
    'Devanagari matra after a no-break space': 'मात्रा\u00A0ा',
    'Devanagari matra after a zero-width space': 'क\u200Bा',
  };
  const maybe = {
    Khmer: 'ភាសាខ្មែរ',
    Myanmar: 'ဗုဒ္ဓ',
    Balinese: 'ᬧ᭄ᬭ',
    Javanese: 'ꦏ꧀ꦱ',
    Devanagari: 'क्षमा',
    Bengali: 'ক্ষমা',
    Malayalam: 'ക്ഷമ',
  };
  // Fable: a virama before punctuation, a symbol or a zero-width space
  // joins nothing, so such text keeps inline-block spans: in Noto Sans
  // Gurmukhi `ਪ੍\u200Bਰ` is as wide unsplit as cut (47px, the conjunct 24px)
  // in 158 and 115. A zero-width non-joiner stays in the virama's grapheme.
  const free = {
    'Kannada full stop': 'ಕ್.',
    'Kannada comma': 'ಕ್,x',
    'Kannada symbol': 'ಕ್₹ ಕ್+',
    'Tamil exclamation mark': 'ஸ்! ஸ்?',
    'Kannada zero-width space': 'ಕ್\u200Bಷ',
    'Gurmukhi zero-width space': 'ਪ੍\u200Bਰ',
    'Kannada zero-width non-joiner': 'ಕ್\u200Cಷ',
    // Nor do an ASCII digit, a Latin letter or a word joiner start a
    // conjunct: as wide cut as unsplit in Noto Sans Kannada.
    'Kannada digit': 'ಕ್1',
    'Kannada Latin letter': 'ಕ್x',
    'Kannada word joiner': 'ಕ್\u2060ಷ',
    // Nor do Myanmar's asat and the Thai and Lao phinthu, killers (94px,
    // 509px and 76px either way).
    'Myanmar asat': 'မယ်က',
    'Thai phinthu': 'นโม ตสฺส ภควโต อรหโต สมฺมาสมฺพุทฺธสฺส',
    'Lao phinthu': 'ພຸທ຺ທໍ',
    // A mark after white space, one grapheme with it, shows on a dotted
    // circle unsplit too (Fable: मात्रा ा और ि 171px either way).
    'Devanagari matra after a space': 'मात्रा ा और ि',
    'Latin accent after a space': 'the acute \u0301 accent',
    'Myanmar asat after a space': 'အသတ် ်',
    'Thai tone mark after a space': 'ไม้เอก ่',
  };
  const result = await page.evaluate(
    ([split, both, maybe, free]) => {
      const w = window as unknown as W;
      const stage = document.getElementById('stage')!;
      const virama =
        /[\u0A4D\u0BCD\u0CCD\u0DCA\u17D2\u1039\u1B44\uA9C0\u094D\u09CD\u0D4D]\u200D?$/u;
      const out: Record<string, string> = {};
      const all = { ...split, ...both, ...maybe, ...free };
      for (const [name, text] of Object.entries(all)) {
        const u = document.createElement('p');
        u.style.cssText = 'font: 32px sans-serif; width: max-content';
        u.textContent = text;
        stage.append(u);
        const width = u.getBoundingClientRect().width;
        for (const by of ['chars', 'words'] as const) {
          const el = u.cloneNode(true) as HTMLElement;
          stage.append(el);
          const spans = w.split(el, { by });
          const inline = spans.every(
            (s) => getComputedStyle(s).display === 'inline'
          );
          // A span that ends in a virama before a letter (not a Latin
          // one) or a mark.
          const cut = spans.some(
            (s) =>
              virama.test(s.textContent!) &&
              /^(?!\p{sc=Latin})[\p{L}\p{M}]/u.test(
                s.nextSibling?.textContent ?? ''
              )
          );
          const dw = el.getBoundingClientRect().width - width;
          out[`${by} ${name}`] = inline
            ? Math.abs(dw) < 0.5
              ? 'inline'
              : `inline ${dw}px wider`
            : cut
              ? 'inline-block, cut after a virama'
              : 'inline-block';
          el.remove();
        }
        u.remove();
      }
      return out;
    },
    [split, both, maybe, free] as const
  );
  for (const name of Object.keys(split)) {
    expect(result[`chars ${name}`], name).toBe('inline');
    expect(result[`words ${name}`], name).toBe('inline-block');
  }
  for (const name of Object.keys(both)) {
    expect(result[`chars ${name}`], name).toBe('inline');
    expect(result[`words ${name}`], name).toBe('inline');
  }
  for (const name of Object.keys(maybe)) {
    expect(['inline', 'inline-block'], name).toContain(result[`chars ${name}`]);
    expect(result[`words ${name}`], name).toBe('inline-block');
  }
  for (const name of ['Devanagari', 'Bengali', 'Malayalam']) {
    expect(result[`chars ${name}`], name).toBe('inline-block');
  }
  for (const name of Object.keys(free)) {
    expect(result[`chars ${name}`], name).toBe('inline-block');
    expect(result[`words ${name}`], name).toBe('inline-block');
  }
});

test('a Myanmar stack across a soft hyphen: inline spans in a span that does not wrap', async ({
  page,
}) => {
  await open(page);
  // Fable: the stack forms in inline spans, but with a span edge beside
  // the soft hyphen Chromium sizes and breaks the line as if it did not
  // (ဒ္ U+00AD ဓ 30px at max-content in 158, not 20, and two lines in
  // 115, with Noto Sans Myanmar); in a nowrap span it is one line at the
  // unsplit width in both. Without the font the test checks the spans and
  // that the line does not wrap.
  const texts = ['ဒ္\u00ADဓ', 'ဗုဒ္\u00ADဓ ဘာ\u00ADသာ', 'က ဒ္\u00ADဓ'];
  const result = await page.evaluate((texts) => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    return texts.map((text) => {
      const u = document.createElement('p');
      u.style.cssText = 'font: 32px sans-serif; width: max-content; margin: 0';
      u.textContent = text;
      stage.append(u);
      const height = u.getBoundingClientRect().height;
      const el = u.cloneNode(true) as HTMLElement;
      stage.append(el);
      const spans = w.split(el);
      const out = {
        inline: spans.every((s) => getComputedStyle(s).display === 'inline'),
        wraps: Array.from(el.children)
          .filter((c) => (c as HTMLElement).style.whiteSpace === 'nowrap')
          .map((c) => c.textContent),
        lines: w.lines(spans).length,
        taller: el.getBoundingClientRect().height - height,
        text: el.textContent,
      };
      u.remove();
      el.remove();
      return out;
    });
  }, texts);
  expect(result).toEqual([
    { inline: true, wraps: ['ဒ္\u00ADဓ'], lines: 1, taller: 0, text: texts[0] },
    { inline: true, wraps: ['ဒ္\u00ADဓ'], lines: 1, taller: 0, text: texts[1] },
    { inline: true, wraps: ['ဒ္\u00ADဓ'], lines: 1, taller: 0, text: texts[2] },
  ]);
  // White space after the hyphen is outside any wrapper: a newline under
  // pre-wrap and pre-line keeps its line, and a space keeps its break at
  // 50px (Sol, Opus).
  const ws = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const rows: [string, string, string][] = [
      ['ဒ္\u00AD\nက', 'pre-wrap', '200px'],
      ['ဒ္\u00AD\nက', 'pre-line', '200px'],
      ['ဒ္\u00AD\n\nက', 'pre-wrap', '200px'],
      ['ဒ္\u00AD က', 'normal', '50px'],
    ];
    return rows.map(([text, whiteSpace, width]) => {
      const make = () => {
        const p = document.createElement('p');
        p.style.cssText = `font: 32px sans-serif; margin: 0; width: ${width}; white-space: ${whiteSpace}`;
        p.textContent = text;
        stage.append(p);
        return p;
      };
      const u = make();
      const el = make();
      const spans = w.split(el);
      const out = {
        wraps: Array.from(el.children).filter(
          (c) => (c as HTMLElement).style.whiteSpace === 'nowrap'
        ).length,
        sameHeight:
          el.getBoundingClientRect().height ===
          u.getBoundingClientRect().height,
        text: el.textContent === text,
        lines: w.lines(spans).length,
      };
      u.remove();
      el.remove();
      return out;
    });
  });
  for (const r of ws) {
    expect(r).toMatchObject({ wraps: 0, sameHeight: true, text: true });
  }
});

test('direction from CSS in the document, and from dir out of it, keeps the order', async ({
  page,
}) => {
  await open(page);
  await page.addStyleTag({ content: '.rtl-class { direction: rtl; }' });
  // Sol: in the document, the computed direction, from a stylesheet class
  // or an ancestor's style. Out of it, only dir attributes: the nearest
  // valid one (an invalid dir is skipped), through a shadow root to its
  // host (Fable). Each split shows the unsplit order once attached.
  const attached = await orders(page, {
    'ancestor style': '<div style="direction: rtl"><p id="t">abc def</p></div>',
    'stylesheet class': '<div class="rtl-class"><p id="t">abc def</p></div>',
    'own class': '<p id="t" class="rtl-class">abc def</p>',
  });
  const detached = await orders(
    page,
    {
      'ancestor dir': '<div dir="rtl"><p id="t">abc def</p></div>',
      'dir="" between':
        '<div dir="rtl"><section dir=""><p id="t">abc def</p></section></div>',
      'dir=foo between':
        '<div dir="rtl"><section dir="foo"><p id="t">abc def</p></section></div>',
      'shadow host dir': '<div dir="rtl" data-host><p id="t">abc def</p></div>',
      'nearer dir=ltr':
        '<div dir="rtl"><section dir="ltr"><p id="t">abc def</p></section></div>',
      // dir=auto with right-to-left text anywhere: inline spans, which keep
      // the order whatever HTML's rule decides (Sol, Fable).
      'dir=auto, a bdi first':
        '<div dir="auto"><bdi>skip</bdi>שלום<p id="t">abc def</p></div>',
      'dir=auto, a style first':
        '<div dir="auto"><style>.a{}</style>שלום <p id="t">abc def</p></div>',
      'dir=auto, a strong non-letter first':
        '<div dir="auto">\u02B9שלום <p id="t">abc def</p></div>',
    },
    'detached'
  );
  const bad: string[] = [];
  for (const [key, r] of Object.entries({ ...attached, ...detached })) {
    if (r.split !== r.unsplit) {
      bad.push(`${key}: order ${r.unsplit} split ${r.split}`);
    }
    if (r.inline !== !key.endsWith('nearer dir=ltr')) {
      bad.push(`${key}: inline ${r.inline}`);
    }
  }
  expect(bad).toEqual([]);
});

test('an inline element keeps the order the text around it gives', async ({
  page,
}) => {
  await open(page);
  // Fable: an inline element's spans are ordered in its containing block's
  // paragraph, so `abc def` between Hebrew words, or a direction: ltr span
  // (which does not isolate) in an rtl paragraph, showed `fedcba`, and
  // `12 34` after a Hebrew word `1234` for `3412`. An inline element whose
  // containing block's text or direction would reorder it keeps inline
  // spans; one that isolates (a dir attribute) or sits in Latin text
  // gets inline-block spans, in the unsplit order too.
  const result = await orders(page, {
    'between Hebrew': '<p>שלום <span id="t">abc def</span> עולם</p>',
    'digits after Hebrew': '<p>שלום <span id="t">12 34</span></p>',
    'direction: ltr in rtl':
      '<p dir="rtl">שלום <span id="t" style="direction: ltr">abc def</span></p>',
    'in an ltr inline in rtl':
      '<p dir="rtl"><b style="direction: ltr">x <span id="t" style="direction: ltr">abc def</span></b></p>',
    'dir=ltr in rtl, isolated':
      '<p dir="rtl">שלום <span id="t" dir="ltr">abc def</span></p>',
    'in Latin text': '<p>Hello <span id="t">abc def</span> world</p>',
    // display: contents has no box and isolates nothing, even with dir or
    // unicode-bidi: isolate (Sol, Fable).
    'in a display: contents dir=ltr span':
      '<p>שלום <span dir="ltr" style="display: contents"><span id="t">abc def</span></span> עולם</p>',
    'itself display: contents with dir=ltr':
      '<p>שלום <span id="t" dir="ltr" style="display: contents">abc def</span> עולם</p>',
    'in a contents isolate span in rtl':
      '<p dir="rtl">שלום <span style="display: contents; direction: ltr; unicode-bidi: isolate"><span id="t">abc def</span></span></p>',
    // Hebrew around it in a shadow root, and around the slot it is
    // assigned to (Sol, Fable).
    'in a shadow root between Hebrew':
      '<div data-shadow="שלום <span id=t>abc def</span> עולם"></div>',
    'slotted between Hebrew':
      '<div data-shadow="<p>שלום <slot></slot> עולם</p>"><span id="t">abc def</span></div>',
  });
  const bad: string[] = [];
  for (const [key, r] of Object.entries(result)) {
    if (r.split !== r.unsplit) {
      bad.push(`${key}: order ${r.unsplit} split ${r.split}`);
    }
    const block = key.endsWith('isolated') || key.endsWith('Latin text');
    if (r.inline === block) bad.push(`${key}: inline ${r.inline}`);
  }
  expect(bad).toEqual([]);
});

test('text-decoration stops at the spans; on .char or .word it reaches them', async ({
  page,
}) => {
  await open(page);
  // Fable: a decoration does not propagate into an inline-block, so an
  // underlined title lost most of its underline (2,274 underline pixels
  // to 288). Set on the spans, it is back. The text is transparent: only
  // the underline is ink.
  await page.addStyleTag({
    content: `
      .under { font: 48px/1 'Liberation Sans', Arial, sans-serif; margin: 0;
               padding: 40px; width: max-content; background: white;
               text-decoration: underline 3px black; color: transparent; }
      .under.fixed .char, .under.fixed .word {
        text-decoration: underline 3px black;
      }
    `,
  });
  await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    for (const [id, by, fixed] of [
      ['unsplit', null, false],
      ['chars', 'chars', false],
      ['words', 'words', false],
      ['chars-fixed', 'chars', true],
      ['words-fixed', 'words', true],
    ] as const) {
      const el = document.createElement('p');
      el.id = id;
      el.className = `under${fixed ? ' fixed' : ''}`;
      el.textContent = 'Underlined title';
      stage.append(el);
      if (by) w.split(el, { by });
    }
  });
  const ink: Record<string, number> = {};
  for (const id of [
    'unsplit',
    'chars',
    'words',
    'chars-fixed',
    'words-fixed',
  ]) {
    ink[id] = sum(await inkRows(page, `#${id}`));
  }
  expect(ink.unsplit).toBeGreaterThan(0);
  // Only the spaces between the spans are underlined.
  expect(ink.chars).toBeLessThan(ink.unsplit! * 0.2);
  expect(ink.words).toBeLessThan(ink.unsplit! * 0.2);
  // On the spans, about all of it, the gaps kerning opens between them
  // aside.
  expect(ink['chars-fixed']).toBeGreaterThan(ink.unsplit! * 0.9);
  expect(ink['words-fixed']).toBeGreaterThan(ink.unsplit! * 0.9);
});

test('.char, .word { display: inline !important } gives back kerning, decorations and the lines, and the spans stay put', async ({
  page,
}) => {
  await open(page);
  // Fable: an entrance that moves nothing (an opacity or colour stagger)
  // needs no inline-block. The override makes the spans inline again in
  // their wrappers.
  await page.addStyleTag({
    content: `
      .back .char, .back .word { display: inline !important; }
      .under { font: 48px/1 'Liberation Sans', Arial, sans-serif; margin: 0;
               padding: 40px; width: max-content; background: white;
               text-decoration: underline 3px black; color: transparent; }
    `,
  });
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const make = (cls: string, text: string, css = '') => {
      const el = document.createElement('p');
      el.className = cls;
      el.style.cssText = css;
      el.textContent = text;
      stage.append(el);
      return el;
    };
    const out: Record<string, number> = {};
    const kerned =
      "font: 48px 'Liberation Sans', Arial, sans-serif; margin: 0; width: max-content";
    const u = make('', 'AVATAR To TV Team', kerned);
    const unsplit = u.getBoundingClientRect().width;
    u.remove();
    for (const by of ['chars', 'words'] as const) {
      for (const back of [false, true]) {
        const el = make(back ? 'back' : '', 'AVATAR To TV Team', kerned);
        const spans = w.split(el, { by });
        const key = `${by}${back ? ' back' : ''}`;
        out[`${key} wider`] = el.getBoundingClientRect().width - unsplit;
        // x does not move an inline span.
        const rest = spans[0]!.getBoundingClientRect().left;
        const p = w.tempo.createProgram();
        p.place(w.tempo.to(spans, { x: 10, duration: 100 }), { at: 0 });
        p.write(100);
        out[`${key} moved`] = spans[0]!.getBoundingClientRect().left - rest;
        p.restore();
        el.remove();
      }
      const el = make('under back', 'Underlined title');
      el.id = `under-${by}`;
      w.split(el, { by });
    }
    make('under', 'Underlined title').id = 'under-unsplit';
    return out;
  });
  for (const by of ['chars', 'words']) {
    // Inline-block, by characters the kerning is lost; with the override,
    // the unsplit width.
    expect(Math.abs(result[`${by} back wider`]!), by).toBeLessThan(0.5);
    expect(result[`${by} moved`], by).toBeCloseTo(10, 1);
    expect(result[`${by} back moved`], by).toBe(0);
  }
  expect(result['chars wider']).toBeGreaterThan(5);
  // The underline, as unsplit.
  const unsplit = sum(await inkRows(page, '#under-unsplit'));
  expect(unsplit).toBeGreaterThan(0);
  for (const by of ['chars', 'words']) {
    const ink = sum(await inkRows(page, `#under-${by}`));
    expect(Math.abs(ink - unsplit), by).toBeLessThanOrEqual(unsplit * 0.01);
  }
  // The lines of the line tests above, as unsplit: inline spans in the
  // wrappers that do not wrap.
  await page.evaluate(() =>
    document.getElementById('stage')!.classList.add('back')
  );
  const cases = [
    ...PUNCTUATION.map((text) => ({ text, widths: [0.1, ...widthsFor(text)] })),
    ...noBreakCases(),
    ...GAPS.map((text) => ({
      text,
      widths: [0.1, 1.1, ...widthsFor(text), 2.5, 4.5, 6.5, 8.5, 13.5],
    })),
  ];
  expect(await rowsAt(page, cases, [...UNMASKED])).toEqual([]);
});

test('a long run is segmented a window at a time: the segments of the whole text, in linear time', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  // Chromium 115's segmenter takes time in proportion to its input at each
  // segment, so a URL of 16,000 characters took 127 ms to split by words
  // and of 64,000 1.8 s (Chromium 158 9 ms and 35). split() hands it a
  // window at a time, which must give the segments the whole text does.
  const src =
    '/@fs' + fileURLToPath(new URL('../src/split.ts', import.meta.url));
  const result = await page.evaluate(async (src) => {
    const { eachSegment } = (await import(src)) as Split;
    const w = window as unknown as W;
    const fit = (s: string, n: number) =>
      s.repeat(Math.ceil(n / s.length)).slice(0, n);
    const texts: Record<string, string> = {
      url: 'https://example.com/' + fit('path/to/some-resource?q=v&x=1/', 3000),
      cjk: fit(
        '日本語の文章は空白なしで書かれます。東京都（とうきょうと）に住む！',
        3000
      ),
      han: fit(
        '中华人民共和国成立于一九四九年十月一日北京是首都(上海)是最大的城市',
        3000
      ),
      thai: fit('ภาษาไทยเขียนโดยไม่มีช่องว่างระหว่างคำ', 3000),
      myanmar: fit('မြန်မာ(ဘာသာ)စကား/အင်္ဂလိပ်', 3000),
      indic: fit('क्षत्रिय/ಕನ್ನಡ(ಕ್ಷಮಿಸಿ)ஸ்ரீ?ශ්‍රී', 3000),
      numbers: fit('1,000.50/2:30(a.b)c_d#e"f\'g', 3000),
      emoji: fit('🇳🇴🇸🇪/👨‍👩‍👧(👍🏽)/́́a', 3000),
      // Where a window grows: cuts before a prepended number sign, marked
      // cuts with a real one every 1,000, one long grapheme, and cuts
      // further apart than the 4,096 code units searched.
      prepended: 'x'.repeat(255) + fit('/؀a', 3000),
      nearCuts: fit(fit('/́a', 1000) + '/x', 6000),
      longGrapheme:
        'abe' + '́'.repeat(1000) + fit('path/to/some-resource?q=v&x=1/', 3000),
      farCuts: fit('a'.repeat(4300) + '/', 9000),
    };
    const bad: string[] = [];
    for (const granularity of ['word', 'grapheme'] as const) {
      const seg = new Intl.Segmenter(undefined, { granularity });
      for (const [name, text] of Object.entries(texts)) {
        const whole: string[] = [];
        for (const s of seg.segment(text)) {
          whole.push(`${s.segment}${s.isWordLike ? '+' : ''}`);
        }
        const got: string[] = [];
        eachSegment(seg, text, (g, word) => got.push(`${g}${word ? '+' : ''}`));
        if (got.join('|') !== whole.join('|'))
          bad.push(`${granularity} ${name}`);
      }
    }
    const stage = document.getElementById('stage')!;
    const url = (n: number) =>
      'https://example.com/' + fit('path/to/some-resource?q=v&x=1/', n - 20);
    const time = (n: number) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const el = document.createElement('p');
        el.textContent = url(n);
        stage.append(el);
        const t0 = performance.now();
        w.split(el, { by: 'words' });
        best = Math.min(best, performance.now() - t0);
        el.remove();
      }
      return best;
    };
    time(1000);
    return { bad, ratio: time(64000) / Math.max(time(16000), 1) };
  }, src);
  expect(result.bad).toEqual([]);
  // Four times the text: about four times the time (14.2 in 115 whole).
  expect(result.ratio).toBeLessThan(8);
});

test('by words, a cut the segmenter joins U+0600 to does not end a window, so no window is segmented for nothing', async ({
  page,
}) => {
  await open(page);
  // Chromium 115 joins U+0600 and the other prepended number signs to a
  // cut before them, where Node and 158 break. Taking such a cut for one a
  // window may end at, a window was segmented for nothing and the run
  // again whole: Sol's case 8.6 ms on main, 16.0; Opus's, segmenting,
  // 8.2 and 14.2. This counts each segment at its input's length, the
  // cost of 115's segmenter, and the windows may cost no more than the
  // whole run.
  const src =
    '/@fs' + fileURLToPath(new URL('../src/split.ts', import.meta.url));
  const result = await page.evaluate(async (src) => {
    const { eachSegment } = (await import(src)) as Split;
    const fit = (s: string, n: number) =>
      s.repeat(Math.ceil(n / s.length)).slice(0, n);
    const real = new Intl.Segmenter(undefined, { granularity: 'word' });
    let cost = 0;
    const seg = {
      resolvedOptions: () => real.resolvedOptions(),
      segment(input: string) {
        const segs = real.segment(input);
        return {
          *[Symbol.iterator]() {
            for (const s of segs) {
              cost += input.length;
              yield s;
            }
          },
        };
      },
    } as unknown as Intl.Segmenter;
    // Which cuts end a window is decided at the first call.
    eachSegment(seg, 'x'.repeat(300), () => {});
    const texts: Record<string, string> = {
      sol: '/́'.repeat(2150) + '/؀a' + '/́'.repeat(98),
      opus: 'x/؀' + fit('ab.cd,', 4300) + '/؀' + fit('ab.cd,', 200),
    };
    const out: Record<string, { same: boolean; cost: number; whole: number }> =
      {};
    for (const [name, text] of Object.entries(texts)) {
      cost = 0;
      const whole: string[] = [];
      for (const s of seg.segment(text)) whole.push(s.segment);
      const wholeCost = cost;
      cost = 0;
      const got: string[] = [];
      eachSegment(seg, text, (g) => got.push(g));
      out[name] = {
        same: got.join('|') === whole.join('|'),
        cost,
        whole: wholeCost,
      };
    }
    return out;
  }, src);
  for (const [name, r] of Object.entries(result)) {
    expect(r.same, name).toBe(true);
    expect(r.cost, name).toBeLessThanOrEqual(r.whole);
  }
});

test('an inline element: a repeat split reads the text around it again only after it changes', async ({
  page,
}) => {
  await open(page);
  // Sol: the walk read the containing block's text on every split, so 100
  // repeat splits of an inline element in a million characters took 201 ms
  // in Chromium 158 and 284 ms in 115. A change of the text around still
  // flips the next split's fallback, at once or after the observer's
  // callback has run.
  const result = await page.evaluate(async () => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const p = document.createElement('p');
    p.append('Lorem ipsum dolor sit amet. '.repeat(36000), ' ');
    const el = document.createElement('span');
    el.textContent = 'abc def';
    p.append(el, ' end');
    stage.append(p);
    const inline = () =>
      w.split(el, { by: 'words' })[0]!.style.display !== 'inline-block';
    const states: [string, boolean][] = [['first', inline()]];
    const t0 = performance.now();
    for (let k = 0; k < 100; k++) w.split(el, { by: 'words' });
    const cached = performance.now() - t0;
    const hebrew = document.createTextNode(' שלום');
    el.after(hebrew);
    states.push(['Hebrew after it', inline()]);
    hebrew.remove();
    states.push(['Hebrew removed', inline()]);
    el.before(hebrew);
    await new Promise((r) => setTimeout(r, 0));
    states.push(['Hebrew before it, a task later', inline()]);
    hebrew.remove();
    await new Promise((r) => setTimeout(r, 0));
    states.push(['removed, a task later', inline()]);
    const last = p.lastChild as Text;
    last.data = ' סוף';
    states.push(['text data changed to Hebrew', inline()]);
    last.data = ' end';
    states.push(['changed back', inline()]);
    p.remove();
    return { states, cached };
  });
  expect(result.states).toEqual([
    ['first', false],
    ['Hebrew after it', true],
    ['Hebrew removed', false],
    ['Hebrew before it, a task later', true],
    ['removed, a task later', false],
    ['text data changed to Hebrew', true],
    ['changed back', false],
  ]);
  expect(result.cached).toBeLessThan(50);
});

test("an inline element: a script a split's own change runs that changes the text around counts", async ({
  page,
}) => {
  await open(page);
  // Sol: a `blur` handler on a focused word span appends a Hebrew word to
  // the paragraph; a split with another className replaces the span, the
  // handler runs, and the split's own change was dropped with the
  // handler's, so the next split of a sibling kept inline-block spans.
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const p = document.createElement('p');
    const el = document.createElement('span');
    el.textContent = 'abc def';
    const other = document.createElement('span');
    other.textContent = 'ghi jkl';
    p.append('Hello there, ', el, ' world ', other, ' end');
    stage.append(p);
    const display = (spans: HTMLElement[]) => spans[0]!.style.display;
    const states: [string, string][] = [];
    const words = w.split(el, { by: 'words' });
    states.push(['first', display(words)]);
    states.push(['sibling', display(w.split(other, { by: 'words' }))]);
    let blurred = false;
    words[0]!.tabIndex = 0;
    words[0]!.focus();
    words[0]!.addEventListener('blur', () => {
      blurred = true;
      p.append(' שלום');
    });
    w.split(el, { by: 'words', className: 'other' });
    states.push(['sibling after', display(w.split(other, { by: 'words' }))]);
    states.push([
      'again after',
      display(w.split(el, { by: 'words', className: 'other' })),
    ]);
    p.remove();
    return { blurred, states };
  });
  expect(result.blurred).toBe(true);
  expect(result.states).toEqual([
    ['first', 'inline-block'],
    ['sibling', 'inline-block'],
    ['sibling after', ''],
    ['again after', ''],
  ]);
});

test('an inline element: a shadow root attached to the block after a split counts', async ({
  page,
}) => {
  await open(page);
  // Attaching a shadow root, or writing into one, makes no record for the
  // block's observer: the next split is right because the walk now comes
  // up through the root, and the kept answer is for no root.
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const stage = document.getElementById('stage')!;
    const p = document.createElement('p');
    const el = document.createElement('span');
    el.textContent = 'abc def';
    p.append('Hello there, ', el, ' end');
    stage.append(p);
    const display = () => w.split(el, { by: 'words' })[0]!.style.display;
    const first = display();
    p.attachShadow({ mode: 'open' }).innerHTML = 'שלום <slot></slot>';
    const after = display();
    p.remove();
    return [first, after];
  });
  expect(result).toEqual(['inline-block', '']);
});
