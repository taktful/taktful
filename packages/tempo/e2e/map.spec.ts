import { expect, test, type Page } from '@playwright/test';

// Value maps on CSS (§4.3, §5.3.3) in Chromium, whose CSS.supports the
// bind checks against: a bare number on a length is refused by the
// property's kind, a shorthand by its name, and a value the page refuses
// between the ends at bind.

type Tempo = typeof import('../src/index.ts');

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

test('a bare mapped number on a length is a bind error, whatever its ends', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const out: Record<string, string> = {};
    const cases: [string, string, number, number, (v: number) => number][] = [
      ['sin', 'width', 0, 1, (v) => 100 * Math.sin(Math.PI * v)],
      ['0 to 3', 'width', 0, 3, (v) => v],
      ['1 to 3', 'width', 1, 3, (v) => v],
      ['-2 to 2', 'width', -2, 2, (v) => v],
      ['left', 'left', 0, 1, (v) => 40 * Math.sin(2 * Math.PI * v)],
    ];
    for (const [name, prop, from, end, map] of cases) {
      const box = document.createElement('div');
      document.getElementById('stage')!.append(box);
      try {
        createProgram().place(
          to(box, {
            [prop]: { from, to: end, map },
            duration: 1000,
            ease: 'linear',
          }),
          { at: 0 }
        );
        out[name] = 'bound';
      } catch (e) {
        out[name] = (e as Error).message;
      }
      box.remove();
    }
    return out;
  });
  for (const [name, prop] of [
    ['sin', 'width'],
    ['0 to 3', 'width'],
    ['1 to 3', 'width'],
    ['-2 to 2', 'width'],
    ['left', 'left'],
  ]) {
    expect(result[name!]).toContain(
      `the page takes no bare number on ${prop}; a bare number there needs a unit: give unit`
    );
  }
});

test('mapped px, %, transform units and a bare number where the page takes one', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      to(box, {
        width: { from: 0, to: 1, map: (v: number) => 100 * v, unit: 'px' },
        height: { from: 0, to: 1, map: (v: number) => 50 * v, unit: '%' },
        opacity: { from: 0, to: 1, map: (v: number) => v / 2 },
        x: { from: 0, to: 1, map: (v: number) => 20 * v, unit: 'em' },
        rotate: { from: 0, to: 1, map: (v: number) => v / 2, unit: 'turn' },
        duration: 1000,
        ease: 'linear',
      }),
      { at: 0 }
    );
    p.write(500);
    const mid = {
      width: box.style.width,
      height: box.style.height,
      opacity: box.style.opacity,
      translate: box.style.translate,
      rotate: box.style.rotate,
    };
    // An overshoot below 0 on a width is written in calc(), clamped.
    const b2 = document.createElement('div');
    document.getElementById('stage')!.append(b2);
    const q = createProgram();
    q.place(
      to(b2, {
        width: { from: 0, to: 1, map: (v: number) => 10 - 40 * v, unit: 'px' },
        duration: 1000,
        ease: 'linear',
      }),
      { at: 0 }
    );
    q.write(500);
    return { mid, overshoot: b2.style.width };
  });
  expect(result.mid).toEqual({
    width: '50px',
    height: '25%',
    opacity: '0.25',
    translate: '10em',
    rotate: '0.25turn',
  });
  expect(result.overshoot).toBe('calc(-10px)');
});

test('a mapped shorthand is a bind error, with a negative end too', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to, set } = (window as unknown as { tempo: Tempo })
      .tempo;
    const out: Record<string, string> = {};
    const cases: [string, string, number, number, (v: number) => number][] = [
      // Sol's case: 10px to -10px, and a set on a longhand after it.
      ['padding 10 to -10', 'padding', 10, -10, (v) => v],
      // Astra's: a mapped end of -5px.
      ['padding 5 - 10v', 'padding', 0, 1, (v) => 5 - 10 * v],
      ['padding 2 to 3', 'padding', 2, 3, (v) => v],
      ['borderWidth', 'borderWidth', 0, 1, (v) => 5 - 10 * v],
      ['inset', 'inset', -10, -20, (v) => v],
      // Fable: legacy aliases, each with one longhand.
      ['gridRowGap', 'gridRowGap', 0, 5, (v) => v],
      ['wordWrap', 'wordWrap', 0, 1, (v) => v],
    ];
    for (const [name, prop, from, end, map] of cases) {
      const box = document.createElement('div');
      box.style.padding = '4px';
      document.getElementById('stage')!.append(box);
      const p = createProgram();
      try {
        p.place(
          to(box, {
            [prop]: { from, to: end, map, unit: 'px' },
            duration: 1000,
            ease: 'linear',
          }),
          { at: 0 }
        );
        p.place(set(box, { paddingLeft: '20px' }), { at: 0 });
        // Seek purity, had it bound: 500 straight, and after 100.
        p.write(500);
        const direct = getComputedStyle(box).paddingLeft;
        p.write(100);
        p.write(500);
        out[name] = `bound: ${direct}, ${getComputedStyle(box).paddingLeft}`;
      } catch (e) {
        out[name] = (e as Error).message;
      }
      box.remove();
    }
    return out;
  });
  for (const [name, prop] of [
    ['padding 10 to -10', 'padding'],
    ['padding 5 - 10v', 'padding'],
    ['padding 2 to 3', 'padding'],
    ['borderWidth', 'border-width'],
    ['inset', 'inset'],
  ]) {
    expect(result[name!]).toContain(
      `map on the shorthand ${prop}; map its longhands`
    );
  }
  // An alias names its longhand.
  expect(result['gridRowGap']).toContain(
    'map on grid-row-gap, an alias of row-gap; map row-gap'
  );
  expect(result['wordWrap']).toContain(
    'map on word-wrap, an alias of overflow-wrap; map overflow-wrap'
  );
});

test('a mapped value the page refuses between the ends is a bind error', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const box = document.createElement('div');
    box.style.gridRowStart = '2';
    document.getElementById('stage')!.append(box);
    try {
      createProgram().place(
        to(box, {
          // 1 at the ends, 0 between: an add delta grid-row-start refuses
          // as is and in calc().
          gridRowStart: {
            from: 0,
            to: 1,
            map: (v: number) => (v === 0 || v === 1 ? 1 : 0),
          },
          compose: 'add',
        }),
        { at: 0 }
      );
      return 'bound';
    } catch (e) {
      return (e as Error).message;
    }
  });
  expect(result).toContain('the page does not accept 0 at progress 0.3');
});
