import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';

// The text helpers (§8, decision 4) in Chromium, which lays text out: a
// scramble writes its frames as text, reflows a centred line in a
// proportional font and not in a monospaced one, and in right-to-left text
// reveals from the right; a typewriter shows spans in turn without moving
// any, in Latin, Hebrew and Arabic, whose letters keep their joined forms,
// and ends on `visibility: inherit`, so a hidden ancestor hides the line.

const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

type Tempo = typeof import('../src/index.ts');
type TextHelpers = typeof import('../src/text.ts');
type Split = typeof import('../src/split.ts');
type W = { tempo: Tempo; text: TextHelpers; split: Split['split'] };

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

test('a scramble writes its format at each frame and ends on the text', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { tempo, text } = window as unknown as W;
    const el = document.createElement('p');
    el.textContent = 'x';
    document.getElementById('stage')!.append(el);
    const s = text.scramble('Breaking: 3-1 to Brann!', { seed: 12 });
    const p = tempo.createProgram();
    p.place(tempo.to(el, { text: s, duration: 1000 }), { at: 0 });
    const bad: string[] = [];
    const times = Array.from({ length: 51 }, (_, i) => i * 20);
    // Forward, then shuffled: each time writes the same text.
    const shuffled = [...times].sort(
      (a, b) => ((a * 7919) % 101) - ((b * 7919) % 101)
    );
    for (const T of [...times, ...shuffled]) {
      p.write(T);
      const want = s.format(T / 1000);
      if (el.textContent !== want)
        bad.push(`${T}: ${el.textContent} ≠ ${want}`);
    }
    p.write(1000);
    return { bad, end: el.textContent };
  });
  expect(result.bad).toEqual([]);
  expect(result.end).toBe('Breaking: 3-1 to Brann!');
});

test('a scrambling centred line reflows in a proportional font, not in a monospaced one', async ({
  page,
}) => {
  await open(page);
  // The draft's Reflow: the text changes, so in a proportional font a
  // centred line moves at every change; a monospaced font keeps its width
  // where the text and the fill are one width each.
  const result = await page.evaluate(() => {
    const { tempo, text } = window as unknown as W;
    const out: Record<string, number[]> = {};
    for (const font of [
      "32px 'DejaVu Sans', sans-serif",
      "32px 'DejaVu Sans Mono', monospace",
    ]) {
      const box = document.createElement('div');
      box.style.cssText = `width: 900px; text-align: center; font: ${font}`;
      const el = document.createElement('span');
      el.textContent = 'x';
      box.append(el);
      document.getElementById('stage')!.append(box);
      const p = tempo.createProgram();
      p.place(
        tempo.to(el, {
          text: text.scramble('WILLIAM TELL', { seed: 3 }),
          duration: 1000,
        }),
        { at: 0 }
      );
      const lefts: number[] = [];
      for (let T = 0; T <= 1000; T += 50) {
        p.write(T);
        lefts.push(Math.round(el.getBoundingClientRect().left * 100) / 100);
      }
      out[font] = lefts;
      box.remove();
    }
    return out;
  });
  const [prop, mono] = Object.values(result);
  expect(new Set(prop).size).toBeGreaterThan(5);
  expect(new Set(mono).size).toBe(1);
});

test('in right-to-left text the reveal runs from the right edge', async ({
  page,
}) => {
  await open(page);
  // The first graphemes are the first in logical order, so in a Hebrew line
  // the revealed letters stand at the right. With the default fill, Latin
  // letters and digits, the fill is a left-to-right run to their left; with
  // a Hebrew fill the whole line reads right to left.
  const result = await page.evaluate(() => {
    const { tempo, text } = window as unknown as W;
    const out: Record<
      string,
      {
        right: number;
        revealedRight: number;
        fillLeft: number;
        revealedLeft: number;
        end: string;
      }
    > = {};
    for (const [name, chars] of [
      ['latin fill', undefined],
      ['hebrew fill', 'אבגדהוזחטיכלמנסעפצקרשת'],
    ] as const) {
      const el = document.createElement('p');
      el.dir = 'rtl';
      el.style.cssText =
        "font: 32px 'DejaVu Sans', sans-serif; margin: 0; width: max-content";
      el.textContent = 'x';
      document.getElementById('stage')!.append(el);
      const s = text.scramble('שלום עולם', {
        seed: 4,
        ...(chars && { chars }),
      });
      const p = tempo.createProgram();
      p.place(tempo.to(el, { text: s, duration: 900 }), { at: 0 });
      // 9 graphemes: at 400 ms the first 4, שלום, are revealed.
      p.write(400);
      const node = el.firstChild as Text;
      const r = document.createRange();
      r.setStart(node, 0);
      r.setEnd(node, 4);
      const revealed = r.getBoundingClientRect();
      r.setStart(node, 5);
      r.setEnd(node, 9);
      const fill = r.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      p.write(900);
      out[name] = {
        right: box.right,
        revealedRight: revealed.right,
        revealedLeft: revealed.left,
        fillLeft: fill.left,
        end: el.textContent!,
      };
      el.remove();
    }
    return out;
  });
  for (const r of Object.values(result)) {
    expect(Math.abs(r.right - r.revealedRight)).toBeLessThan(1);
    expect(r.fillLeft).toBeLessThan(r.revealedLeft);
    expect(r.end).toBe('שלום עולם');
  }
});

test('revealed Arabic letters take the form a Latin fill beside them gives', async ({
  page,
}) => {
  await open(page);
  // The draft's cursive case: a Latin fill grapheme joins nothing, so the
  // last revealed letter ends its word there, as alone, and takes the form
  // it has at a word's end; in the finished text the same letters join the
  // next and are as wide as in the text itself. Measured as the width of
  // the revealed letters' range.
  const result = await page.evaluate(() => {
    const { tempo, text } = window as unknown as W;
    const word = 'مرحبا';
    const make = (s: string) => {
      const el = document.createElement('p');
      el.dir = 'rtl';
      el.style.cssText =
        "font: 48px 'DejaVu Sans', sans-serif; margin: 0; width: max-content";
      el.textContent = s;
      document.getElementById('stage')!.append(el);
      return el;
    };
    const width = (el: HTMLElement, k: number) => {
      const r = document.createRange();
      r.setStart(el.firstChild!, 0);
      r.setEnd(el.firstChild!, k);
      return r.getBoundingClientRect().width;
    };
    // 5 graphemes: at 600 ms of 1000 the first 3, مرح, are revealed.
    const el = make('x');
    const p = tempo.createProgram();
    p.place(
      tempo.to(el, {
        text: text.scramble(word, { seed: 8, chars: 'X' }),
        duration: 1000,
      }),
      { at: 0 }
    );
    p.write(600);
    const shown = el.textContent!;
    const scrambled = width(el, 3);
    const alone = width(make(word.slice(0, 3)), 3);
    const joined = width(make(word), 3);
    return { shown, scrambled, alone, joined };
  });
  expect(result.shown).toBe('مرحXX');
  expect(Math.abs(result.scrambled - result.alone)).toBeLessThan(0.5);
  expect(Math.abs(result.joined - result.alone)).toBeGreaterThan(1);
});

test('a typewriter shows the spans in turn and moves none, in Latin, Hebrew and Arabic', async ({
  page,
}) => {
  await open(page);
  // Each span keeps its box at every frame, and the line's content its
  // width: a hidden span still takes its place. Hebrew and Arabic keep inline spans
  // (§8, decision 4), so Arabic letters keep the forms they join in, which
  // their unchanged widths show; the first span in logical order is the
  // rightmost in a right-to-left line.
  const result = await page.evaluate(() => {
    const { tempo, text, split } = window as unknown as W;
    const out: Record<
      string,
      {
        moved: string[];
        widths: number[];
        order: string[];
        firstRightmost: boolean;
        inline: boolean;
      }
    > = {};
    const cases: [string, string, 'chars' | 'words', 'ltr' | 'rtl'][] = [
      ['latin chars', 'Live from Bergen', 'chars', 'ltr'],
      ['latin words', 'Live from Bergen', 'words', 'ltr'],
      ['hebrew chars', 'שלום עולם', 'chars', 'rtl'],
      ['hebrew words', 'שלום עולם', 'words', 'rtl'],
      ['arabic chars', 'مرحبا بالعالم', 'chars', 'rtl'],
    ];
    for (const [name, s, by, dir] of cases) {
      const box = document.createElement('div');
      box.dir = dir;
      box.style.cssText =
        "width: 900px; text-align: center; font: 32px 'DejaVu Sans', sans-serif";
      box.textContent = s;
      document.getElementById('stage')!.append(box);
      const spans = split(box, { by });
      const rect = (e: Element) => {
        const r = e.getBoundingClientRect();
        return `${r.left.toFixed(2)},${r.top.toFixed(2)},${r.width.toFixed(2)}`;
      };
      const rest = spans.map(rect);
      const p = tempo.createProgram();
      const each = 40;
      p.place(text.typewriter(spans, { each }), { at: 0 });
      const moved: string[] = [];
      const widths: number[] = [];
      const order: string[] = [];
      for (let k = 0; k < spans.length; k++) {
        p.write(k * each);
        const seen = spans
          .map((x, i) =>
            getComputedStyle(x).visibility === 'visible' ? i : -1
          )
          .filter((i) => i >= 0);
        order.push(seen.join(' '));
        // The content's width, not the 900 px box's.
        const content = document.createRange();
        content.selectNodeContents(box);
        widths.push(content.getBoundingClientRect().width);
        spans.forEach((x, i) => {
          if (rect(x) !== rest[i])
            moved.push(`${k}: span ${i} ${rect(x)} ≠ ${rest[i]}`);
        });
      }
      const rights = spans.map((x) => x.getBoundingClientRect().right);
      out[name] = {
        moved,
        widths,
        order,
        firstRightmost: rights[0] === Math.max(...rights),
        inline: spans.every((x) => getComputedStyle(x).display === 'inline'),
      };
      box.remove();
    }
    return out;
  });
  for (const [name, r] of Object.entries(result)) {
    expect(r.moved, name).toEqual([]);
    expect(new Set(r.widths).size, name).toBe(1);
    expect(r.order, name).toEqual(
      r.order.map((_, k) =>
        Array.from({ length: k + 1 }, (_, i) => i).join(' ')
      )
    );
    const rtl = !name.startsWith('latin');
    expect(r.firstRightmost, name).toBe(rtl);
    expect(r.inline, name).toBe(rtl);
  }
});

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: a typed line is hidden by visibility: hidden on its root`, async ({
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
      // The typewriter ends on inherit: an inline visible would override
      // the hidden root, so the typed line would stay painted after an out.
      const result = await own.evaluate(() => {
        const { tempo, text, split } = window as unknown as W;
        const root = document.createElement('div');
        root.id = 'root';
        root.style.cssText =
          "position: absolute; left: 0; top: 0; width: 600px; height: 80px; background: white; font: 48px 'DejaVu Sans', sans-serif; color: black";
        const line = document.createElement('p');
        line.style.margin = '0';
        line.textContent = 'Live from Bergen';
        root.append(line);
        document.getElementById('stage')!.append(root);
        const spans = split(line);
        const p = tempo.createProgram();
        p.place(text.typewriter(spans, { each: 40 }), { at: 0 });
        p.write(10_000);
        const typed = spans.map((s) => getComputedStyle(s).visibility);
        root.style.visibility = 'hidden';
        const hidden = spans.map((s) => getComputedStyle(s).visibility);
        return { typed, hidden, inline: spans[0]!.style.visibility };
      });
      expect(new Set(result.typed)).toEqual(new Set(['visible']));
      expect(new Set(result.hidden)).toEqual(new Set(['hidden']));
      // Nothing paints: the hidden root looks as it does with no text.
      const clip = { x: 0, y: 0, width: 600, height: 80 };
      const hiddenShot = await own.screenshot({ clip });
      await own.evaluate(() => {
        document.getElementById('root')!.firstElementChild!.textContent = '';
      });
      const emptyShot = await own.screenshot({ clip });
      expect(hiddenShot.equals(emptyShot)).toBe(true);
      expect(result.inline).toBe('inherit');
    } finally {
      await browser?.close();
    }
  });
}
