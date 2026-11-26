import { expect, test, type Page } from '@playwright/test';

// A url() is one opaque token (§5.3.3), in Chromium: the URL is written
// exactly as given half way, and Chromium takes the value, so the image is
// the one asked for, not `url(bg1png)`.

type Tempo = typeof import('../src/index.ts');

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

const CASES: [string, string, string, string][] = [
  [
    'background',
    'url(bg1.png) 0px 0px',
    'url(bg1.png) 10px 10px',
    'url(bg1.png) 5px 5px',
  ],
  [
    'filter',
    'url(#m-5) blur(0px)',
    'url(#m-5) blur(10px)',
    'url(#m-5) blur(5px)',
  ],
  [
    'filter',
    'url(#beef) blur(0px)',
    'url(#beef) blur(10px)',
    'url(#beef) blur(5px)',
  ],
  [
    'background',
    'url( "a b-1.png" ) 0px 0px',
    'url( "a b-1.png" ) 10px -4px',
    'url( "a b-1.png" ) 5px -2px',
  ],
  [
    'background',
    'url(a\\).png) 0px 0px',
    'url(a\\).png) 10px 10px',
    'url(a\\).png) 5px 5px',
  ],
  [
    'background',
    'url(img-2.5x.png) 0px 0px',
    'url(img-2.5x.png) 10px 10px',
    'url(img-2.5x.png) 5px 5px',
  ],
  [
    'background',
    'image-set("a-1.png" 1x) 0px 0px',
    'image-set("a-1.png" 1x) 10px 10px',
    'image-set("a-1.png" 1x) 5px 5px',
  ],
];

/** Each case's value half way as written, and `half` as Chromium shows it. */
async function halfway(
  page: Page,
  cases: [string, string, string, string][]
): Promise<{ written: string; want: string }[]> {
  return page.evaluate((cases) => {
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
      p.write(50);
      const shown = document.createElement('div').style;
      shown.setProperty(prop, half);
      const out = {
        written: box.style.getPropertyValue(prop),
        want: shown.getPropertyValue(prop),
      };
      box.remove();
      return out;
    });
  }, cases);
}

test('a url() is written as given half way, and Chromium takes it', async ({
  page,
}) => {
  await open(page);
  const got = await halfway(page, CASES);
  got.forEach(({ written, want }, i) => {
    expect(want, CASES[i]![3]).not.toBe('');
    expect(written, CASES[i]![3]).toBe(want);
  });
});

test('a url() before a gradient in background-image', async ({ page }) => {
  // The gradient's colours are written as oklab() half way, so only the
  // url() and the moved stop are compared.
  await open(page);
  const got = await halfway(page, [
    [
      'background-image',
      'url(bg1.png), linear-gradient(red 0%, blue 10%)',
      'url(bg1.png), linear-gradient(red 0%, blue 30%)',
      'url(bg1.png)',
    ],
    [
      'background-image',
      'url( "a b-1.png" ), linear-gradient(red 0%, blue 10%)',
      'url( "a b-1.png" ), linear-gradient(red 0%, blue 30%)',
      'url( "a b-1.png" )',
    ],
  ]);
  for (const { written, want } of got) {
    expect(want).not.toBe('');
    expect(written.startsWith(`${want}, linear-gradient(`)).toBe(true);
    expect(written.endsWith(' 20%)')).toBe(true);
  }
});

test('differing url()s in a structured value are a bind error', async ({
  page,
}) => {
  await open(page);
  const message = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    try {
      createProgram().place(
        fromTo(
          box,
          { filter: 'url(#a-1) blur(0px)' },
          { filter: 'url(#a-3) blur(10px)', duration: 100 }
        ),
        { at: 0 }
      );
      return 'bound';
    } catch (e) {
      return (e as Error).message;
    } finally {
      box.remove();
    }
  });
  expect(message).toContain('do not match');
  expect(message).toContain('set switch to make it discrete');
});

test('a captured url() matches as the page spells it', async ({ page }) => {
  // Chromium spells url(#a) as url("#a"): the same URL, so a to() from the
  // page binds and moves the rest.
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const cases: [string, string, string][] = [
      ['filter', 'url(#a) blur(0px)', 'url(#a) blur(10px)'],
      [
        'background-image',
        'url(a.png), linear-gradient(red 0%, blue 10%)',
        'url(a.png), linear-gradient(red 0%, blue 30%)',
      ],
    ];
    return cases.map(([prop, start, end]) => {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      box.style.setProperty(prop, start);
      const spelt = box.style.getPropertyValue(prop);
      try {
        const p = createProgram();
        p.place(to(box, { [prop]: end, duration: 100, ease: 'linear' }), {
          at: 0,
        });
        p.write(50);
        return { spelt, written: box.style.getPropertyValue(prop) };
      } catch (e) {
        return { spelt, written: (e as Error).message };
      } finally {
        box.remove();
      }
    });
  });
  expect(got[0]!.spelt).toBe('url("#a") blur(0px)');
  expect(got[0]!.written).toBe('url("#a") blur(5px)');
  expect(got[1]!.written.startsWith('url("a.png"), linear-gradient(')).toBe(
    true
  );
  expect(got[1]!.written.endsWith(' 20%)')).toBe(true);
});

test('a url() binds when Chromium reads the same URL: newlines and U+00A0', async ({
  page,
}) => {
  // Both ends written: a backslash before a newline in a quoted URL is
  // dropped, a hex escape takes CRLF as its one whitespace, and U+00A0 is
  // no whitespace but part of the URL. How Chromium spells each end says
  // whether they name one URL.
  await open(page);
  const got = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const spell = (url: string) => {
      const s = document.createElement('div').style;
      s.setProperty('filter', url);
      return s.getPropertyValue('filter');
    };
    const cases: [string, string][] = [
      ['url("#a\\\nb")', 'url(#ab)'],
      ['url("#a\\\r\nb")', 'url(#ab)'],
      ['url("\\23\r\nb")', 'url(#b)'],
      ['url(\\23\r\nb)', 'url(#b)'],
      ['url(\u00a0#a)', 'url(#a)'],
      ['url(#a\u00a0)', 'url(#a)'],
    ];
    return cases.map(([start, end]) => {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      // Bound, the blur moves; ends that do not match are a bind error.
      let bound: boolean;
      try {
        const p = createProgram();
        p.place(
          fromTo(
            box,
            { filter: `${start} blur(0px)` },
            { filter: `${end} blur(10px)`, duration: 100, ease: 'linear' }
          ),
          { at: 0 }
        );
        p.write(50);
        bound = box.style.getPropertyValue('filter').endsWith(' blur(5px)');
      } catch {
        bound = false;
      }
      box.remove();
      return {
        start: spell(start),
        end: spell(end),
        bound,
      };
    });
  });
  const binds = [true, true, true, true, false, false];
  got.forEach(({ start, end, bound }, i) => {
    expect(start, `${i}`).not.toBe('');
    expect(start === end, `${i}: ${start} and ${end}`).toBe(binds[i]);
    expect(bound, `${i}`).toBe(binds[i]);
  });
});
