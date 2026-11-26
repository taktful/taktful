import { expect, test, type Page } from '@playwright/test';
import { parseColor } from '../src/color.ts';
import {
  formatInCalc,
  formatValue,
  interpolate,
  parseString,
  withoutText,
} from '../src/values.ts';

// A number and a colour side by side are written apart (§5.3.3), in
// Chromium: `0 0 10px#fff` → `0 0 20px#000` writes `0 0 15px oklab(…)`,
// which Chromium takes, not `0 0 15pxoklab(…)`, which it refuses. And
// parseColor refuses what Chromium refuses: `rgb(1 2 3 4)`.

type Tempo = typeof import('../src/index.ts');

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

const TWEENS: [string, string, string, string][] = [
  ['box-shadow', '0 0 10px#fff', '0 0 20px#000', '0 0 15px oklab(0.5 0 0)'],
  ['box-shadow', '0 0 0#fff', '0 0 0#000', '0 0 0 oklab(0.5 0 0)'],
  // A word before a hex colour (Fable).
  [
    'box-shadow',
    'inset#fff 0 0 10px',
    'inset#000 0 0 20px',
    'inset oklab(0.5 0 0) 0 0 15px',
  ],
  ['text-shadow', '10px 0#fff', '20px 0#000', '15px 0 oklab(0.5 0 0)'],
  [
    'filter',
    'drop-shadow(0 0 10px#fff)',
    'drop-shadow(0 0 20px#000)',
    'drop-shadow(0 0 15px oklab(0.5 0 0))',
  ],
];

test('a colour after a number is written apart at every progress, and Chromium takes it', async ({
  page,
}) => {
  await open(page);
  const got = await page.evaluate((cases) => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    return cases.map(([prop, a, b, half]) => {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      const p = createProgram();
      p.place(
        fromTo(
          box,
          { [prop]: a },
          { [prop]: b, duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      const written: string[] = [];
      for (const T of [0, 10, 25, 50, 75, 90, 100]) {
        p.write(T);
        written.push(box.style.getPropertyValue(prop));
      }
      p.write(50);
      const halfway = box.style.getPropertyValue(prop);
      const shown = document.createElement('div').style;
      shown.setProperty(prop, half);
      box.remove();
      return { written, halfway, want: shown.getPropertyValue(prop) };
    });
  }, TWEENS);
  got.forEach(({ written, halfway, want }, i) => {
    const name = TWEENS[i]!.slice(0, 3).join(' ');
    for (const w of written) expect(w, name).not.toBe('');
    // A refused write keeps the last value, so every time must differ.
    expect(new Set(written).size, name).toBe(written.length);
    expect(want, name).not.toBe('');
    expect(halfway, name).toBe(want);
  });
});

test('every form tempo writes for a number beside a colour, Chromium takes', async ({
  page,
}) => {
  // Overshoot and calc() forms (§5.3.4), and values written without their
  // text, which keep a named or hex colour (`red 0.5px`, not `red0.5px`).
  const pairs: [string, string, string][] = [
    ['box-shadow', '0 0 10px#fff', '0 0 20px#000'],
    ['box-shadow', '0 0 0#fff', '0 0 0#000'],
    ['box-shadow', '0 0 10px#fff, 1px 1px#000', '0 0 20px#000, 3px 3px#fff'],
    ['text-shadow', 'red.5px 0 0', 'blue.9px 0 0'],
    ['text-shadow', '#fff.5px 0 0', '#000.9px 0 0'],
    ['text-shadow', '#fff+5px 0 0', '#000+9px 0 0'],
    ['text-shadow', 'rgb(1 2 3).5px 0', 'rgb(4 5 6).9px 0'],
  ];
  const written: [string, string][] = [];
  for (const [prop, a, b] of pairs) {
    const va = parseString(a);
    const vb = parseString(b);
    written.push([prop, formatValue(withoutText(va))]);
    written.push([prop, formatInCalc(va)!]);
    for (const p of [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5]) {
      for (const srgb of [false, true]) {
        const v = interpolate(va, vb, p, { srgb });
        written.push([prop, formatValue(v)]);
        written.push([prop, formatInCalc(v)!]);
      }
    }
  }
  await open(page);
  const refused = await page.evaluate(
    (written) => written.filter(([prop, s]) => !CSS.supports(prop, s)),
    written
  );
  expect(refused).toEqual([]);
});

test('parseColor takes a colour function exactly when Chromium does', async ({
  page,
}) => {
  const colours = [
    'color(srgb 0.1 0.2 0.3 0.5)',
    'color(srgb 0.1 0.2 / 0.5)',
    'color(srgb 0.1 0.2 0.3 / 0.5)',
    'rgb(1, 2, 3, 0.5)',
  ];
  const fns = 'rgb rgba hsl hsla hwb lab lch oklab oklch'.split(' ');
  for (const fn of fns) {
    for (const args of [
      '10 20 30',
      '10 20 30 / 0.5',
      '10 20 30 0.5',
      '10 20 30 none',
      '10 20 / 0.5',
      '10 20 30 0.5 / 0.5',
    ])
      colours.push(`${fn}(${args})`);
  }
  await open(page);
  const chromium = await page.evaluate(
    (colours) => colours.map((c) => CSS.supports('color', c)),
    colours
  );
  const differ = colours.filter(
    (c, i) => (parseColor(c) !== null) !== chromium[i]
  );
  // Chrome 115 refuses plain numbers for hsl's and hwb's saturation and
  // lightness, or whiteness and blackness (hsl(10 20 30)), which CSS
  // Color 4 allows, a later Chromium takes and parseColor accepts. Those
  // rows are left out there; they predate the word rule.
  const version = page.context().browser()?.version() ?? '';
  const skipped = version.startsWith('115.')
    ? /^(hsla?|hwb)\(10 20 30( \/ 0\.5)?\)$/
    : null;
  expect(differ.filter((c) => !skipped?.test(c))).toEqual([]);
});

// A word and the number after it (§5.3.3, writer glitches review, Fable).
// `inset.5px` is the ident `inset` and the dimension `.5px`: `.` and `+`
// end an ident, so written `inset0.7px` it is the ident `inset0` and
// `.7px`, which Chromium refuses. And `gray50` is one ident, not the
// colour gray and 50.

test('a number after a word by its . or + is written apart at every progress, and Chromium takes it', async ({
  page,
}) => {
  await open(page);
  const cases: [string, string, string][] = [
    ['box-shadow', 'inset.5px 0 0', 'inset.9px 0 0'],
    ['box-shadow', 'inset+5px 0 0', 'inset+9px 0 0'],
    ['object-position', 'left.5px top.5px', 'left.9px top+9px'],
  ];
  const got = await page.evaluate((cases) => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    return cases.map(([prop, a, b]) => {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      const p = createProgram();
      p.place(
        fromTo(
          box,
          { [prop]: a },
          { [prop]: b, duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      const written: string[] = [];
      for (const T of [0, 10, 25, 50, 75, 90, 100]) {
        p.write(T);
        written.push(box.style.getPropertyValue(prop));
      }
      box.remove();
      return written;
    });
  }, cases);
  got.forEach((written, i) => {
    const name = cases[i]!.join(' ');
    for (const w of written) expect(w, name).not.toBe('');
    // A refused write keeps the last value, so every time must differ.
    expect(new Set(written).size, name).toBe(written.length);
  });
});

test('every form tempo writes for a word and a number, Chromium takes', async ({
  page,
}) => {
  // Overshoot, calc() forms (§5.3.4) and values written without their
  // text; digits after a name (`--s2`, `--size-00`) are part of its word
  // and written as given, in the calc() forms too.
  const pairs: [string, string, string][] = [
    ['box-shadow', 'inset.5px 0 0', 'inset.9px 0 0'],
    ['box-shadow', 'inset+5px 0 0', 'inset+9px 0 0'],
    ['object-position', 'left.5px top.5px', 'left.9px top+9px'],
    ['width', 'calc(var(--s2) + 1px)', 'calc(var(--s2) + 3px)'],
    ['margin', 'var(--s2) 1px', 'var(--s2) 3px'],
    ['grid-template-columns', '[translate-x2] 1px', '[translate-x2] 3px'],
    ['animation', 'col2a.5s linear', 'col2a.9s linear'],
    ['transition', 'a1b.5s', 'a1b.9s'],
    ['grid-area', 'gray50', 'gray50'],
    ['grid-template-columns', '[red500] 1px', '[red500] 3px'],
    ['margin', 'var(--size-00) 1px', 'var(--size-00) 3px'],
    ['grid-template-columns', '[col-01] 1px', '[col-01] 3px'],
    ['animation', 'fade2.5s linear', 'fade2.9s linear'],
    ['animation', 'tan1e3 1s', 'tan1e3 3s'],
  ];
  const written: [string, string][] = [];
  for (const [prop, a, b] of pairs) {
    const va = parseString(a);
    const vb = parseString(b);
    written.push([prop, formatValue(withoutText(va))]);
    for (const p of [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5]) {
      const v = interpolate(va, vb, p);
      written.push([prop, formatValue(v)]);
      // grid-area gray50 has no number, so no calc() form.
      const inCalc = formatInCalc(v);
      if (inCalc !== null) written.push([prop, inCalc]);
    }
  }
  await open(page);
  const refused = await page.evaluate(
    (written) => written.filter(([prop, s]) => !CSS.supports(prop, s)),
    written
  );
  expect(refused).toEqual([]);
});

test('grid-area gray50 → gray50 binds and writes gray50', async ({ page }) => {
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const written: string[] = [];
    for (const v of ['gray50', 'red500', 'tan2']) {
      const p = createProgram();
      p.place(
        fromTo(
          box,
          { gridArea: v },
          { gridArea: v, duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      for (const T of [0, 25, 50, 75, 100]) {
        p.write(T);
        written.push(box.style.gridRowStart);
      }
    }
    box.remove();
    return written;
  });
  expect(got).toEqual([
    ...Array(5).fill('gray50'),
    ...Array(5).fill('red500'),
    ...Array(5).fill('tan2'),
  ]);
});

test('var(--size-00) keeps its name: the margin computes from --size-00, not --size-0 (Sol, round 1)', async ({
  page,
}) => {
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const box = document.createElement('div');
    box.style.setProperty('--size-00', '7px');
    box.style.setProperty('--size-0', '19px');
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      fromTo(
        box,
        { margin: 'var(--size-00) 1px' },
        { margin: 'var(--size-00) 3px', duration: 100, ease: 'linear' }
      ),
      { at: 0 }
    );
    p.write(50);
    const cs = getComputedStyle(box);
    const out = [cs.marginTop, cs.marginRight];
    box.remove();
    return out;
  });
  expect(got).toEqual(['7px', '2px']);
});

// The written form must keep the name, not only be accepted: before the
// fix `chapter2a+5` → `chapter2a+9` wrote `chapter2a6`, which Chromium
// takes as the counter chapter2a6 (Sol, Fable).

test('a name whose tail reads as a number keeps its name between the ends', async ({
  page,
}) => {
  // What the writer writes, set on an element and read back as the
  // longhand that holds the name. The counter at progresses where its
  // integer is whole (counter-reset takes no fraction).
  const cases: [string, string, string, string, string, number[]][] = [
    [
      'counter-reset',
      'chapter2a+5',
      'chapter2a+9',
      'counter-reset',
      'chapter2a',
      [0.25, 0.5, 0.75, -0.5, 1.5],
    ],
    [
      'animation',
      'col2a.5s linear',
      'col2a.9s linear',
      'animation-name',
      'col2a',
      [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5],
    ],
    [
      'transition',
      'a1b.5s',
      'a1b.9s',
      'transition-property',
      'a1b',
      [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5],
    ],
    // Digits, or digits and an `e`, before the `.` or `+`: the name is
    // `fade2` and `chapter2e`, not `fade` and 2.5s or `chapter` and 2e+5
    // (word glue review, Fable).
    [
      'animation',
      'fade2.5s linear',
      'fade2.9s linear',
      'animation-name',
      'fade2',
      [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5],
    ],
    [
      'counter-reset',
      'chapter2e+5',
      'chapter2e+9',
      'counter-reset',
      'chapter2e',
      [0.25, 0.5, 0.75, -0.5, 1.5],
    ],
    // An escape before the number: a hex escape (the name a1; Fable) and
    // an escaped space (the name `a `; Sol). The expected name is what
    // the page reads from the first end as written.
    [
      'animation',
      'a\\31 .5s linear',
      'a\\31 .9s linear',
      'animation-name',
      '',
      [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5],
    ],
    [
      'animation',
      'a\\ .5s linear',
      'a\\ .9s linear',
      'animation-name',
      '',
      [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5],
    ],
  ];
  // [property, written, longhand, the case's first end]
  const written: [string, string, string, string][] = [];
  for (const [prop, a, b, longhand, , progresses] of cases) {
    const va = parseString(a);
    const vb = parseString(b);
    written.push([prop, formatValue(withoutText(va)), longhand, a]);
    for (const p of progresses)
      written.push([prop, formatValue(interpolate(va, vb, p)), longhand, a]);
  }
  await open(page);
  const read = await page.evaluate((written) => {
    // The first name in the longhand: up to the first unescaped space.
    const first = (v: string) => v.split(/(?<!\\) /)[0]!;
    const nameOf = (prop: string, s: string, longhand: string) => {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      box.style.setProperty(prop, s);
      const set = box.style.getPropertyValue(prop);
      const name = first(getComputedStyle(box).getPropertyValue(longhand));
      box.remove();
      return [set, name] as const;
    };
    return written.map(([prop, s, longhand, a]) => [
      ...nameOf(prop, s, longhand),
      nameOf(prop, a, longhand)[1],
    ]);
  }, written);
  written.forEach(([prop, s, , a], i) => {
    const [set, name, given] = read[i]!;
    expect(set, s).not.toBe('');
    const expected = cases.find((c) => c[0] === prop && c[1] === a)![4];
    expect(name, s).toBe(expected || given);
  });
});

test('a colour name inside an ident after a non-ASCII character binds: grid-area blåtan', async ({
  page,
}) => {
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const written: string[] = [];
    for (const v of ['blåtan', 'éred']) {
      const p = createProgram();
      p.place(
        fromTo(
          box,
          { gridArea: v },
          { gridArea: v, duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      for (const T of [0, 50, 100]) {
        p.write(T);
        written.push(box.style.gridRowStart);
      }
    }
    box.remove();
    return written;
  });
  expect(got).toEqual([...Array(3).fill('blåtan'), ...Array(3).fill('éred')]);
});

// A capture read again (§5.3.3) is probed as interpolation pairs it: the
// capture of ctr+2 holds a 2 glued to ctr, written ctr 2, and a to() of
// ctr 12 matches its text, a space and a number.
test('a capture read again keeps its integer checks: counter-reset ctr+2 → ctr 12 is refused (Sol, round 6)', async ({
  page,
}) => {
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      fromTo(
        box,
        { counterReset: 'ctr+2' },
        { counterReset: 'ctr+2', duration: 100, ease: 'linear' }
      ),
      { at: 0 }
    );
    let error = '';
    try {
      p.place(
        to(box, { counterReset: 'ctr 12', duration: 100, ease: 'linear' }),
        { at: 50 }
      );
    } catch (e) {
      error = (e as Error).message;
    }
    box.remove();
    return error;
  });
  // ctr 4.5 at a quarter is refused by the page, as on aa9dd97.
  expect(got).toBe(
    '<div> counterReset: the page does not accept ctr 4.5 between the ends, so it cannot interpolate; set switch to make it discrete'
  );
});

// Digits after a name are part of its word (word glue review, Fable):
// tempo read `gray` and 50, so gray50 → gray60 was a bind error ("does
// not accept gray52.5").
test('grid-area gray50 → gray60 binds and switches half way', async ({
  page,
}) => {
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      fromTo(
        box,
        { gridArea: 'gray50' },
        { gridArea: 'gray60', duration: 100, ease: 'linear' }
      ),
      { at: 0 }
    );
    const written: string[] = [];
    for (const T of [0, 25, 50, 75, 100]) {
      p.write(T);
      written.push(box.style.gridRowStart);
    }
    box.remove();
    return written;
  });
  expect(got).toEqual(['gray50', 'gray50', 'gray60', 'gray60', 'gray60']);
});

// A space at the value's end that an unescaped backslash escapes is part of
// the word (§5.3.3), on every CSS route: a shorthand's value, a computed
// value and a var() fallback were trimmed with trim(), leaving `fade2\`,
// which the page reads as `fade2` and U+FFFD (Sol, Astra, Fable, Opus, moot
// round 2).
test('an escaped space at the end of a word is kept on the CSS routes (moot rounds 2 to 4)', async ({
  page,
}) => {
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const style = document.createElement('style');
    style.textContent =
      '.esc-name { animation-name: fade2\\ ; }' +
      ' .esc-timeline { animation-timeline: view(10px), --fade2\\ ; }';
    document.head.append(style);
    const run = (
      cls: string,
      tween: (el: HTMLElement) => ReturnType<typeof to>,
      at: number,
      read: (el: HTMLElement) => string
    ) => {
      const el = document.createElement('div');
      el.className = cls;
      document.getElementById('stage')!.append(el);
      const p = createProgram();
      try {
        p.place(tween(el), { at: 0 });
      } catch (e) {
        el.remove();
        return (e as Error).message;
      }
      p.write(at);
      const v = read(el);
      p.restore();
      el.remove();
      return v;
    };
    const opts = { duration: 1000, ease: 'linear' } as const;
    const name = (el: HTMLElement) =>
      `${el.style.animationName} ${el.style.animationDuration}`;
    const out = {
      // A shorthand's value (Sol).
      shorthand: run(
        '',
        (el) =>
          fromTo(
            el,
            { animation: '2s 3s 2 fade2\\ ' },
            { animation: '4s 5s 3 fade2\\ ', ...opts }
          ),
        500,
        name
      ),
      // A var() fallback (Sol, Astra), read before the name switches to
      // the end's.
      fallback: run(
        '',
        (el) =>
          fromTo(
            el,
            { animation: 'var(--missing, 2s 3s 2 fade2\\ )' },
            { animation: '4s 5s 3 fade2\\ ', ...opts }
          ),
        250,
        name
      ),
      // A computed value, as the start of a to(): it threw at bind
      // (Astra), and a discrete one wrote fade2\ before the switch (Fable).
      timeline: run(
        'esc-timeline',
        (el) =>
          to(el, { animationTimeline: 'view(20px), --fade2\\ ', ...opts }),
        500,
        (el) => el.style.animationTimeline
      ),
      name: run(
        'esc-name',
        (el) => to(el, { animationName: 'other', ...opts }),
        250,
        (el) => el.style.animationName
      ),
      // An add on a shorthand, whose value is doubled to find the parts it
      // fills in: the doubled value lost the escape (fade2\ read as
      // fade2\), so the name looked written, and the error was "works on
      // numbers, lengths and angles" (Opus, Fable, Sol, moot round 3). It
      // names the part it fills in, as the same value without the escape
      // does.
      add: run(
        '',
        (el) =>
          to(el, { animation: '2s 3s 2 fade2\\ ', compose: 'add', ...opts }),
        500,
        name
      ),
      addPlain: run(
        '',
        (el) => to(el, { animation: '2s 3s 2 fade2', compose: 'add', ...opts }),
        500,
        name
      ),
      // A number after an escaped white space in a name is part of it: the
      // add check split the name there and doubled the 2, and the error
      // was "works on numbers, lengths and angles" (Sol, moot round 4).
      addSpace: run(
        '',
        (el) =>
          to(el, { animation: '2s 3s 2 fade\\ 2', compose: 'add', ...opts }),
        500,
        name
      ),
      addHex: run(
        '',
        (el) =>
          to(el, { animation: '2s 3s 2 fade\\31 2', compose: 'add', ...opts }),
        500,
        name
      ),
      // Chromium reads a custom property ending in an escaped space back
      // as U+FFFD itself, so tempo cannot keep it there (Fable).
      custom: (() => {
        const el = document.createElement('div');
        el.style.setProperty('--x', '1s fade2\\ ');
        return el.style.getPropertyValue('--x');
      })(),
    };
    style.remove();
    return out;
  });
  expect(got).toEqual({
    shorthand: 'fade2\\  3s',
    fallback: 'fade2\\  2.5s',
    timeline: 'view(15px), --fade2\\ ',
    name: 'fade2\\ ',
    add: String.raw`<div> animation: "2s 3s 2 fade2\\ " fills in animation-name as fade2\ , which compose: 'add' would add; write the longhands`,
    addPlain: `<div> animation: "2s 3s 2 fade2" fills in animation-name as fade2, which compose: 'add' would add; write the longhands`,
    addSpace: String.raw`<div> animation: "2s 3s 2 fade\\ 2" fills in animation-name as fade\ 2, which compose: 'add' would add; write the longhands`,
    addHex: String.raw`<div> animation: "2s 3s 2 fade\\31 2" fills in animation-name as fade12, which compose: 'add' would add; write the longhands`,
    custom: '1s fade2�',
  });
});
