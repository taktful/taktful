import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';

// §6.18: a representative subset of the page-writing tests in Chromium:
// transforms, colour, restore, errors, and a live player on the real rAF
// clock.

type Tempo = typeof import('../src/index.ts');

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

test('transform components compose and restore', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const box = document.createElement('div');
    box.style.transform = 'scale(2)';
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      to(box, {
        x: 100,
        y: '2em',
        rotate: 45,
        scaleX: 3,
        rotateX: 30,
        duration: 100,
        ease: 'linear',
      }),
      { at: 0 }
    );
    p.write(50);
    const mid = {
      translate: box.style.translate,
      rotate: box.style.rotate,
      scale: box.style.scale,
      transform: box.style.transform,
      computedRotate: getComputedStyle(box).rotate,
    };
    p.restore();
    return { mid, after: box.getAttribute('style'), check: p.check().length };
  });
  expect(result.mid).toEqual({
    translate: '50px 1em',
    rotate: '22.5deg',
    scale: '2 1',
    transform: 'scale(2) rotateX(15deg)',
    computedRotate: '22.5deg',
  });
  expect(result.after).toBe('transform: scale(2);');
});

test('a component over a stylesheet transform is a bind error', async ({
  page,
}) => {
  await open(page);
  const message = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const box = document.createElement('div');
    box.className = 'sheet';
    document.getElementById('stage')!.append(box);
    try {
      createProgram().place(to(box, { skewX: 10 }), { at: 0 });
      return 'no error';
    } catch (e) {
      return (e as Error).message;
    }
  });
  expect(message).toMatch(/stylesheet/);
});

test('CSS.supports rejects unknown properties and bare lengths', async ({
  page,
}) => {
  await open(page);
  const messages = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const tryPlace = (vars: Record<string, unknown>) => {
      try {
        createProgram().place(to(box, vars), { at: 0 });
        return 'ok';
      } catch (e) {
        return (e as Error).message;
      }
    };
    return [
      tryPlace({ foo: 1 }),
      tryPlace({ width: 10 }),
      tryPlace({ opacity: 0.5 }),
    ];
  });
  expect(messages[0]).toMatch(/foo/);
  expect(messages[1]).toMatch(/needs a unit/);
  expect(messages[2]).toBe('ok');
});

/** Chrome for Testing 115 (vMix's Chromium), where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

interface Hints {
  /** How many names were checked. */
  checked: number;
  /** Each name the page knows, and value, whose bind error has the hint. */
  hinted: string[];
  /** Each control, and value, whose bind error has the hint. */
  controls: string[];
  /** Each name and value whose bind error is not the missing property's. */
  other: string[];
}

/**
 * Every CSS property name the page knows, camelCase and kebab-case, and
 * separately each control in `extra`, bound in an object keyframe with an
 * ease value and with a duration value (keyframeHint, §4.3). The hint
 * depends only on the name and the value's type, and an object without the
 * name always reaches it, so an object of no prototype asks the same
 * question as an element would.
 */
function keyframeHints(page: Page, extra: string[]): Promise<Hints> {
  return page.evaluate((extra) => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const style = document.body.style;
    const names = new Set<string>();
    for (
      let o: object | null = style;
      o !== null && o !== Object.prototype;
      o = Object.getPrototypeOf(o) as object | null
    ) {
      for (const k of Object.getOwnPropertyNames(o)) names.add(k);
    }
    for (const k in style) names.add(k);
    const computed = getComputedStyle(document.body);
    for (let i = 0; i < computed.length; i++) names.add(computed[i]!);
    for (const n of [...names]) {
      // webkitAppearance is -webkit-appearance.
      const kebab = n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      names.add(kebab.startsWith('webkit-') ? `-${kebab}` : kebab);
    }
    const other: string[] = [];
    // The names checked apart, so a page that knew a control's name would
    // show it among the page's hinted names, not hide it among the controls.
    const hints = (list: Iterable<string>): string[] => {
      const hinted: string[] = [];
      for (const name of list) {
        for (const v of ['linear', 300]) {
          let message = 'no error';
          try {
            createProgram().place(
              to(Object.create(null) as object, {
                keyframes: [{ [name]: v }],
              }),
              { at: 0 }
            );
          } catch (e) {
            message = (e as Error).message;
          }
          if (message.includes("did you mean the keyframe's")) {
            hinted.push(`${name}: ${v}`);
          } else if (
            message !== `object ${name}: the object has no property ${name}`
          ) {
            other.push(`${name}: ${v}: ${message}`);
          }
        }
      }
      return hinted;
    };
    // The declaration's indexes are no names, and a custom property, which
    // the page's computed style lists where one is set, takes the custom
    // property channel on an element, never the hint.
    const known = [...names].filter(
      (name) => !/^\d+$/.test(name) && !name.startsWith('--')
    );
    return {
      checked: known.length,
      hinted: hints(known),
      controls: hints(extra),
      other,
    };
  }, extra);
}

/** Controls, one edit from ease and from duration, which must be hinted. */
const CONTROLS = ['eases', 'durations'];

/** No CSS property is hinted, and the check sees both hints (CONTROLS). */
function checkHints({ checked, hinted, controls, other }: Hints): void {
  expect(checked).toBeGreaterThan(500);
  expect(hinted).toEqual([]);
  expect(controls.sort()).toEqual(['durations: 300', 'eases: linear']);
  expect(other).toEqual([]);
}

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: no CSS property gets an object keyframe's ease or duration hint`, async ({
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
      checkHints(await keyframeHints(own, CONTROLS));
    } finally {
      await browser?.close();
    }
  });
}

test('colours are written as oklab() and endpoints as given', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const box = document.createElement('div');
    document.getElementById('stage')!.append(box);
    const p = createProgram();
    p.place(
      fromTo(
        box,
        { backgroundColor: 'red' },
        { backgroundColor: 'rgb(0 0 255 / 0)', duration: 100, ease: 'linear' }
      ),
      { at: 0 }
    );
    p.write(0);
    const start = box.style.backgroundColor;
    p.write(50);
    const mid = box.style.backgroundColor;
    const computed = getComputedStyle(box).backgroundColor;
    const check = p.check().length;
    p.restore();
    return { start, mid, computed, check, after: box.hasAttribute('style') };
  });
  expect(result.start).toBe('red');
  expect(result.mid).toMatch(/^oklab\(0\.62\d+ 0\.22\d+ 0\.12\d+ \/ 0\.5\)$/);
  expect(result.computed).toMatch(/^oklab\(/);
  expect(result.check).toBe(0);
  expect(result.after).toBe(false);
});

test('restore puts back values, priorities and the style attribute', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, set } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const stage = document.getElementById('stage')!;
    const a = document.createElement('div');
    const b = document.createElement('div');
    b.setAttribute('style', 'opacity: 0.5 !important; color: red');
    const c = document.createElement('div');
    c.setAttribute('style', '');
    stage.append(a, b, c);
    const p = createProgram();
    p.place(
      fromTo(
        [a, b, c],
        { opacity: 0 },
        { opacity: 1, margin: '4px', duration: 100 }
      ),
      { at: 0 }
    );
    p.place(set(a, { 'attr:data-x': 'on' }), { at: 0 });
    p.write(50);
    const during = [a.getAttribute('style'), a.getAttribute('data-x')];
    p.restore();
    return {
      during,
      a: [a.hasAttribute('style'), a.hasAttribute('data-x')],
      b: [
        b.style.opacity,
        b.style.getPropertyPriority('opacity'),
        b.style.color,
        b.style.margin,
      ],
      c: c.getAttribute('style'),
    };
  });
  expect(result.during[1]).toBe('on');
  expect(result.a).toEqual([false, false]);
  expect(result.b).toEqual(['0.5', 'important', 'red', '']);
  expect(result.c).toBe('');
});

test('a live player on the real rAF clock draws what export draws', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { createPlayer, createProgram, to, timeline } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const box = document.createElement('div');
    box.style.opacity = '0.2';
    document.getElementById('stage')!.append(box);
    const player = createPlayer();
    const frames: { time: number; opacity: string; x: string }[] = [];
    player.on('frame', ({ time }) =>
      frames.push({ time, opacity: box.style.opacity, x: box.style.translate })
    );
    const anim = timeline({ defaults: { duration: 300, ease: 'linear' } })
      .to(box, { opacity: 1 })
      .fromTo(box, { x: 0 }, { x: 200 }, '<+=100');
    const pb = player.play(anim);
    const outcome = await pb.finished;
    const end = player.play(to(box, { opacity: 0, duration: 100 }), {});
    await end.finished;
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    player.dispose();
    // The same program, exported at the painted frame times.
    box.removeAttribute('style');
    box.style.opacity = '0.2';
    const p = createProgram();
    p.place(anim, { at: pb.at });
    p.place(to(box, { opacity: 0, duration: 100 }), { at: end.at });
    const mismatches: string[] = [];
    for (const f of frames) {
      p.write(f.time);
      if (box.style.opacity !== f.opacity || box.style.translate !== f.x) {
        mismatches.push(
          `${f.time}: live ${f.opacity} ${f.x}, export ${box.style.opacity} ${box.style.translate}`
        );
      }
    }
    return {
      outcome: outcome.outcome,
      frames: frames.length,
      mismatches,
      finalOpacity: frames[frames.length - 1]!.opacity,
    };
  });
  expect(result.outcome).toBe('ended');
  expect(result.frames).toBeGreaterThan(10);
  expect(result.mismatches).toEqual([]);
  expect(result.finalOpacity).toBe('0');
});

test('split makes spans that animate', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as {
      tempo: Tempo;
      split: typeof import('../src/split.ts').split;
    };
    const el = document.createElement('p');
    el.textContent = 'Héllo 👋🏽';
    document.getElementById('stage')!.append(el);
    const spans = w.split(el);
    const p = w.tempo.createProgram();
    p.place(
      w.tempo.fromTo(
        spans,
        { opacity: 0 },
        { opacity: 1, duration: 100, stagger: 50, ease: 'linear' }
      ),
      { at: 0 }
    );
    p.write(75);
    return {
      chars: spans.map((s) => s.textContent),
      opacity: spans.map((s) => s.style.opacity),
    };
  });
  expect(result.chars).toEqual(['H', 'é', 'l', 'l', 'o', '👋🏽']);
  expect(result.opacity.slice(0, 3)).toEqual(['0.75', '0.25', '0']);
});

test('transform baselines come from computed values; var() and calc() bind', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const stage = document.getElementById('stage')!;
    const a = document.createElement('div');
    a.setAttribute('style', '--offset: 30px; translate: var(--offset)');
    const b = document.createElement('div');
    b.setAttribute('style', '--x: 40px');
    const c = document.createElement('div');
    c.setAttribute('style', 'translate: calc(50px + 25%) 0px');
    stage.append(a, b, c);
    const p = createProgram();
    p.place(to(a, { x: 100, duration: 100, ease: 'linear' }), { at: 0 });
    p.place(to(b, { x: 'var(--x)', duration: 100, ease: 'linear' }), {
      at: 0,
    });
    p.place(to(c, { y: 10, duration: 100, ease: 'linear' }), { at: 0 });
    p.write(50);
    const mid = [a.style.translate, b.style.translate, c.style.translate];
    const check = p.check().length;
    p.restore();
    return { mid, check, after: a.getAttribute('style') };
  });
  expect(result.mid).toEqual(['65px', '20px', 'calc(25% + 50px) 5px']);
  expect(result.check).toBe(0);
  expect(result.after).toBe('--offset: 30px; translate: var(--offset);');
});

test('z-index rounds between integer ends, and a refused midpoint is a bind error', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const el = document.createElement('div');
    el.setAttribute('style', 'position: relative; z-index: 0');
    document.getElementById('stage')!.append(el);
    const p = createProgram();
    p.place(to(el, { zIndex: 10, duration: 100, ease: 'linear' }), { at: 0 });
    const seen: string[] = [];
    for (const T of [64, 37, 50, 100, 12]) {
      p.write(T);
      seen.push(el.style.zIndex);
    }
    let error = '';
    try {
      createProgram().place(
        fromTo(
          el,
          { gridTemplateColumns: 'repeat(2, 1fr)' },
          { gridTemplateColumns: 'repeat(4, 1fr)', duration: 100 }
        ),
        { at: 0 }
      );
    } catch (e) {
      error = (e as Error).message;
    }
    return { seen, error };
  });
  expect(result.seen).toEqual(['6', '4', '5', '10', '1']);
  expect(result.error).toMatch(
    /gridTemplateColumns: the page does not accept repeat\(2\.6, ?1fr\)/
  );
});

test('values beyond the ends that the page refuses are written in calc() or by the fallback chain, the same in any seek order (rounds 8 to 12)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { at, createProgram, from, fromTo, set, spring, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const stage = document.getElementById('stage')!;
    type Ease = Parameters<typeof fromTo>[2]['ease'];
    type Scene = {
      name: string;
      css: string;
      /** Places the scene on a fresh program; returns its end time. */
      build: (el: HTMLElement, p: ReturnType<typeof createProgram>) => number;
      /** Inline style set before the scene binds. */
      inline?: string;
    };
    const tween = (
      name: string,
      prop: string,
      css: string,
      a: string | number,
      b: string | number,
      ease: Ease
    ): Scene => ({
      name,
      css,
      build: (el, p) => {
        // A spring takes its own duration.
        const anim = fromTo(
          el,
          { [prop]: a },
          {
            [prop]: b,
            ease,
            ...(typeof ease === 'string' && { duration: 100 }),
          }
        );
        p.place(anim, { at: 0 });
        return anim.duration;
      },
    });
    const lin = { duration: 100, ease: 'linear' } as const;
    // An interrupt at 20 over a back ease, where the capture is beyond the
    // range: the path from it to the new end crosses the refused range.
    const interrupt = (
      name: string,
      prop: string,
      css: string,
      a: string | number,
      b: string | number,
      next: (el: HTMLElement) => ReturnType<typeof to>
    ): Scene => ({
      name,
      css,
      build: (el, p) => {
        p.place(
          fromTo(
            el,
            { [prop]: a },
            { [prop]: b, duration: 100, ease: 'inBack' }
          ),
          { at: 0 }
        );
        p.place(next(el), { at: 20 });
        return 120;
      },
    });
    const widthTo = (end: string) =>
      interrupt(`interrupt to ${end}`, 'width', 'width', '0px', '100px', (el) =>
        to(el, { width: end, ...lin })
      );
    const scenes: Scene[] = [
      tween('width inBack', 'width', 'width', '0px', '100px', 'inBack'),
      tween('width spring', 'width', 'width', '100px', '0px', spring()),
      tween(
        'padding outElastic',
        'paddingLeft',
        'padding-left',
        '20px',
        '0px',
        'outElastic'
      ),
      tween('opacity outBack', 'opacity', 'opacity', 1, 0, 'outBack'),
      tween(
        'column-count inElastic',
        'columnCount',
        'column-count',
        1,
        5,
        'inElastic'
      ),
      tween('x inOutBack', 'x', 'translate', 0, 100, 'inOutBack'),
      // Round 9, finding 1: bind probes over a capture mid-overshoot.
      widthTo('10px'),
      widthTo('0px'),
      widthTo('2px'),
      widthTo('+=1px'),
      widthTo('-=1px'),
      interrupt(
        'from() ending at the capture',
        'width',
        'width',
        '0px',
        '100px',
        (el) => from(el, { width: '0px', ...lin })
      ),
      interrupt('flex-grow', 'flexGrow', 'flex-grow', 0, 1, (el) =>
        to(el, { flexGrow: 0, ...lin })
      ),
      interrupt('blur', 'filter', 'filter', 'blur(0px)', 'blur(10px)', (el) =>
        to(el, { filter: 'blur(0px)', ...lin })
      ),
      interrupt('font-weight', 'fontWeight', 'font-weight', 1, 900, (el) =>
        to(el, { fontWeight: 1, ...lin })
      ),
      // Round 9, finding 2: values with no accepted calc() form.
      tween(
        'box-shadow',
        'boxShadow',
        'box-shadow',
        '0 0 20px red',
        '0 0 0 red',
        'outBack'
      ),
      tween(
        'text-shadow',
        'textShadow',
        'text-shadow',
        '0 0 4px red',
        '0 0 0 red',
        'outBack'
      ),
      tween(
        'drop-shadow',
        'filter',
        'filter',
        'drop-shadow(0 0 8px red)',
        'drop-shadow(0 0 0 red)',
        'outBack'
      ),
      tween(
        'inset round',
        'clipPath',
        'clip-path',
        'inset(0 round 10px)',
        'inset(0 round 0px)',
        'outBack'
      ),
      tween(
        'fr down',
        'gridTemplateColumns',
        'grid-template-columns',
        '1fr 1fr',
        '0fr 1fr',
        'outBack'
      ),
      tween(
        'fr up',
        'gridTemplateColumns',
        'grid-template-columns',
        '0fr 1fr',
        '2fr 1fr',
        'inBack'
      ),
      tween(
        'grid-row-start',
        'gridRowStart',
        'grid-row-start',
        1,
        20,
        'inBack'
      ),
      tween(
        'cubic-bezier',
        'animationTimingFunction',
        'animation-timing-function',
        'cubic-bezier(0, 0, 1, 1)',
        'cubic-bezier(1, 0, 0, 1)',
        'outBack'
      ),
      // Round 9, finding 3: an accepted calc() end or baseline.
      tween('calc() start', 'width', 'width', 'calc(-10px)', '100px', 'linear'),
      {
        name: 'calc() baseline',
        css: 'width',
        inline: 'width: calc(-10px)',
        build: (el, p) => {
          p.place(to(el, { width: '100px', ...lin }), { at: 0 });
          return 100;
        },
      },
      // Round 10, finding 1: an add delta on a shorthand the page refuses
      // as is expands into its longhands, next to a longhand track.
      {
        name: 'add padding',
        css: 'padding',
        inline: 'padding: 20px',
        build: (el, p) => {
          p.place(to(el, { padding: '-10px', compose: 'add', ...lin }), {
            at: 0,
          });
          p.place(set(el, { paddingLeft: '50px' }), { at: 0 });
          return 100;
        },
      },
      {
        name: 'add padding from',
        css: 'padding',
        inline: 'padding: 20px',
        build: (el, p) => {
          p.place(
            fromTo(
              el,
              { padding: '-5px 2px' },
              { padding: '0px', compose: 'add', ...lin }
            ),
            { at: 0 }
          );
          return 100;
        },
      },
      {
        name: 'add border-width',
        css: 'border-width',
        inline: 'border: 10px solid',
        build: (el, p) => {
          p.place(set(el, { borderTopWidth: '1px' }), { at: 0 });
          p.place(to(el, { borderWidth: '-15px', compose: 'add', ...lin }), {
            at: 0,
          });
          return 100;
        },
      },
      // Round 10, finding 2: rounded values the page refuses (0) go down
      // the write chain.
      tween(
        'grid-row-start -3 to 5',
        'gridRowStart',
        'grid-row-start',
        -3,
        5,
        'linear'
      ),
      tween(
        'grid-row-start -2 to 4',
        'gridRowStart',
        'grid-row-start',
        -2,
        4,
        'linear'
      ),
      {
        name: 'grid-row-start to 5 over -3',
        css: 'grid-row-start',
        inline: 'grid-row-start: -3',
        build: (el, p) => {
          p.place(to(el, { gridRowStart: 5, ...lin }), { at: 0 });
          return 100;
        },
      },
      {
        // Captured at 42, where the back ease is at -1.9: rounded, -2.
        name: 'grid-row-start interrupt',
        css: 'grid-row-start',
        build: (el, p) => {
          p.place(
            fromTo(
              el,
              { gridRowStart: 1 },
              { gridRowStart: 30, duration: 100, ease: 'inBack' }
            ),
            { at: 0 }
          );
          p.place(to(el, { gridRowStart: 4, ...lin }), { at: 42 });
          return 142;
        },
      },
      // Round 10, finding 3: integer add deltas round.
      {
        name: 'add grid-row-start down',
        css: 'grid-row-start',
        inline: 'grid-row-start: 2',
        build: (el, p) => {
          p.place(to(el, { gridRowStart: -3, compose: 'add', ...lin }), {
            at: 0,
          });
          return 100;
        },
      },
      {
        name: 'add grid-row-start up',
        css: 'grid-row-start',
        inline: 'grid-row-start: -1',
        build: (el, p) => {
          p.place(to(el, { gridRowStart: 3, compose: 'add', ...lin }), {
            at: 0,
          });
          return 100;
        },
      },
      {
        name: 'add flex-grow',
        css: 'flex-grow',
        inline: 'flex-grow: 2',
        build: (el, p) => {
          p.place(to(el, { flexGrow: -3, compose: 'add', ...lin }), {
            at: 0,
          });
          return 100;
        },
      },
      // Round 11, finding 1: a continuous property between integer ends,
      // from a capture the page refuses, does not round.
      {
        name: 'flex-grow over an add set',
        css: 'flex-grow',
        inline: 'flex-grow: 2',
        build: (el, p) => {
          p.place(set(el, { flexGrow: -12, compose: 'add' }), { at: 0 });
          p.place(to(el, { flexGrow: 1, ...lin }), { at: 0 });
          return 100;
        },
      },
      {
        name: 'flex-grow after an add',
        css: 'flex-grow',
        inline: 'flex-grow: 2',
        build: (el, p) => {
          p.place(to(el, { flexGrow: -5, compose: 'add', ...lin }), {
            at: 0,
          });
          p.place(to(el, { flexGrow: 1, ...lin }), { at: 100 });
          return 200;
        },
      },
      {
        name: 'flex-shrink over an add set',
        css: 'flex-shrink',
        inline: 'flex-shrink: 2',
        build: (el, p) => {
          p.place(set(el, { flexShrink: -12, compose: 'add' }), { at: 0 });
          p.place(to(el, { flexShrink: 1, ...lin }), { at: 0 });
          return 100;
        },
      },
      // Round 11, finding 3: a capture moved by a later release (from 5 to
      // the inline value) decides again whether the track rounds.
      ...(
        [
          ['zIndex', 'z-index', 'position: relative; z-index: 2'],
          ['gridRowStart', 'grid-row-start', 'grid-row-start: -3'],
        ] as const
      ).map(([prop, css, inline]): Scene => ({
        name: `${css} capture moved by a release`,
        css,
        inline,
        build: (el, p) => {
          const p0 = p.place(set(el, { [prop]: 5 }), { at: 0 });
          p.place(to(el, { [prop]: 5, ...lin, delay: 100 }), { at: 0 });
          p.release(p0, { at: 50 });
          return 200;
        },
      })),
      // A relative end over the moved capture (10px - 50px) the page
      // refuses: the values, the end included, go down the write chain.
      // Round 11, finding 4: chains of interrupts, each captured beyond the
      // range, store captures with a flattened fallback; the frames are as
      // with the nested one.
      ...(
        [
          ['width', 'width', 'width: 0px', '10px', '20px', 300, 'inBack'],
          [
            'animationTimingFunction',
            'animation-timing-function',
            'animation-timing-function: cubic-bezier(0, 0, 1, 1)',
            'cubic-bezier(1, 0, 0, 1)',
            'cubic-bezier(0, 0, 1, 1)',
            30,
            'outBack',
          ],
        ] as const
      ).map(([prop, css, inline, a, b, duration, ease]): Scene => ({
        name: `${css} interrupts beyond the range`,
        css,
        inline,
        build: (el, p) => {
          for (let i = 0; i < 10; i++)
            p.place(to(el, { [prop]: i % 2 ? b : a, duration, ease }), {
              at: i * 20,
            });
          return 180 + duration;
        },
      })),
      {
        name: 'relative end over a capture moved by a release',
        css: 'width',
        inline: 'width: 10px',
        build: (el, p) => {
          const p0 = p.place(set(el, { width: '100px' }), { at: 0 });
          p.place(to(el, { width: '-=50px', ...lin, delay: 100 }), { at: 0 });
          p.release(p0, { at: 50 });
          return 200;
        },
      },
      // Round 12, finding 1: values shown without the moved capture (an
      // authored start before a from, an authored end after a to) never
      // carry what it decides.
      ...(
        [
          [
            'from',
            'gridRowStart',
            'grid-row-start',
            'grid-row-start: span 2',
            'span 1',
          ],
          [
            'to',
            'gridRowStart',
            'grid-row-start',
            'grid-row-start: span 2',
            'span 1',
          ],
          [
            'from',
            'gridTemplateColumns',
            'grid-template-columns',
            'display: grid; grid-template-columns: repeat(4, 1fr)',
            'repeat(2, 1fr)',
          ],
        ] as const
      ).map(([kind, prop, css, inline, a]): Scene => ({
        name: `${kind} ${a} over a moved capture`,
        css,
        inline,
        build: (el, p) => {
          const q = p.place(set(el, { [prop]: a }), { at: 0 });
          p.place(
            (kind === 'from' ? from : to)(el, {
              [prop]: a,
              ...lin,
              delay: 100,
            }),
            {
              at: 0,
            }
          );
          p.release(q, { at: 50 });
          return 250;
        },
      })),
      // Round 12, finding 4: an add calc() token, whatever its spacing.
      ...(
        [
          ['padding', 'padding', 'padding: 20px', 'calc(2*10px)'],
          ['padding', 'padding', 'padding: 20px', 'calc(10px/2)'],
          ['flex', 'flex', 'flex: 2 0 10px', '1 0 calc(2*10px)'],
        ] as const
      ).map(([prop, css, inline, delta]): Scene => ({
        name: `add ${css} ${delta}`,
        css,
        inline,
        build: (el, p) => {
          p.place(to(el, { [prop]: delta, compose: 'add', ...lin }), {
            at: 0,
          });
          return 100;
        },
      })),
      // Round 12, finding 2: a relative end the page refuses over a moved
      // capture still rounds, and the next track captures the rounded value.
      {
        name: 'grid-row-start refused relative end, then a capture',
        css: 'grid-row-start',
        inline: 'grid-row-start: -3',
        build: (el, p) => {
          const low = p.place(set(el, { gridRowStart: 5 }), { at: 0 });
          p.place(at(100, to(el, { gridRowStart: '+=3', ...lin })), { at: 0 });
          p.release(low, { at: 50 });
          p.place(to(el, { gridRowStart: 5, ...lin }), { at: 150 });
          return 250;
        },
      },
      {
        name: 'column-count refused relative end',
        css: 'column-count',
        inline: 'column-count: 2',
        build: (el, p) => {
          const p0 = p.place(set(el, { columnCount: 5 }), { at: 0 });
          p.place(to(el, { columnCount: '-=3', ...lin, delay: 100 }), {
            at: 0,
          });
          p.release(p0, { at: 50 });
          return 200;
        },
      },
      // Round 12, finding 3: every value of a part whose relative end the
      // page refuses goes down the write chain, the end and the fallback
      // included; a relative end's last step is its base.
      ...([2, 3] as const).map((n): Scene => ({
        name: `grid-row-start -=${n} over a moved capture`,
        css: 'grid-row-start',
        inline: `grid-row-start: ${n}`,
        build: (el, p) => {
          const p0 = p.place(set(el, { gridRowStart: 5 }), { at: 0 });
          p.place(to(el, { gridRowStart: `-=${n}`, ...lin, delay: 100 }), {
            at: 0,
          });
          p.release(p0, { at: 50 });
          return 200;
        },
      })),
      {
        name: 'grid-auto-columns +=5px over a moved capture',
        css: 'grid-auto-columns',
        inline: 'grid-auto-columns: 2fr',
        build: (el, p) => {
          p.place(set(el, { gridAutoColumns: '1fr' }), { at: 0 });
          const q = p.place(set(el, { gridAutoColumns: '10px' }), { at: 0 });
          p.place(to(el, { gridAutoColumns: '+=5px', ...lin, delay: 100 }), {
            at: 0,
          });
          p.release(q, { at: 50 });
          return 200;
        },
      },
      // Round 11, finding 2: an add shorthand delta with a unitless 0, or a
      // number next to '/', as the end and as the start.
      ...(
        [
          ['padding', 'padding', 'padding: 20px', '-5px 0', '0px'],
          ['padding', 'padding', 'padding: 20px', '0 -10px', '0px'],
          [
            'borderWidth',
            'border-width',
            'border: 10px solid',
            '-3px 0',
            '0px',
          ],
          [
            'borderRadius',
            'border-radius',
            'border-radius: 20px',
            '-5px/-5px',
            '0px',
          ],
        ] as const
      ).flatMap(([prop, css, inline, delta, zero]): Scene[] => [
        {
          name: `add ${css} to ${delta}`,
          css,
          inline,
          build: (el, p) => {
            p.place(to(el, { [prop]: delta, compose: 'add', ...lin }), {
              at: 0,
            });
            return 100;
          },
        },
        {
          name: `add ${css} from ${delta}`,
          css,
          inline,
          build: (el, p) => {
            p.place(
              fromTo(
                el,
                { [prop]: delta },
                { [prop]: zero, compose: 'add', ...lin }
              ),
              { at: 0 }
            );
            return 100;
          },
        },
      ]),
    ];
    const make = (s: Scene) => {
      const el = document.createElement('div');
      el.style.cssText = s.inline ?? '';
      stage.append(el);
      const p = createProgram();
      const end = s.build(el, p);
      return { el, p, end };
    };
    const shown = (el: HTMLElement, css: string) => [
      el.style.getPropertyValue(css),
      getComputedStyle(el).getPropertyValue(css),
    ];
    const errors: Record<string, string> = {};
    const mismatches: unknown[] = [];
    const unwritten: unknown[] = [];
    const frames: Record<string, string[]> = {};
    for (const s of scenes) {
      let end: number;
      try {
        const m = make(s);
        end = m.end;
        m.el.remove();
      } catch (e) {
        errors[s.name] = (e as Error).message;
        continue;
      }
      const times = Array.from({ length: 51 }, (_, i) => (end * i) / 50);
      // Each time on a fresh program: what the frame shows.
      const fresh = times.map((t) => {
        const { el, p } = make(s);
        p.write(t);
        const v = shown(el, s.css);
        if (v[0] === '') unwritten.push({ scene: s.name, t });
        el.remove();
        return v;
      });
      const { el, p } = make(s);
      const orders = [
        [...times].reverse(),
        times.flatMap((t) => [end, t]),
        times.flatMap((t) => [0, t]),
        [...times].sort((a, b) => ((a * 7919) % 13) - ((b * 7919) % 13)),
      ];
      for (const order of orders) {
        for (const t of order) {
          p.write(t);
          const want = fresh[times.indexOf(t)]!;
          const got = shown(el, s.css);
          if (got[0] !== want[0] || got[1] !== want[1])
            mismatches.push({ scene: s.name, t, got, want });
        }
      }
      frames[s.name] = fresh.map((v) => v.join(' | '));
      el.remove();
    }
    return { errors, mismatches, unwritten, frames };
  });
  expect(result.errors).toEqual({});
  expect(result.mismatches).toEqual([]);
  expect(result.unwritten).toEqual([]);
  const f = result.frames;
  // Frame i of 50 is at i / 50 of the scene: 5 is 10 of 100, 10 is 20.
  expect(f['width inBack']![10]).toBe('calc(-4.6451px) | 0px');
  expect(f['padding outElastic']![5]).toBe('calc(-5px) | 0px');
  // Plain when the page accepts it: CSS clamps opacity itself.
  expect(f['opacity outBack']![40]).toBe('-0.0465 | 0');
  // Integer properties round first, then the page clamps.
  expect(f['column-count inElastic']![45]).toBe('calc(0) | 1');
  expect(f['x inOutBack']![5]).toBe('-3.7519px | -3.7519px');
  // Round 9, finding 1: from the capture at 20 (-4.645056px) to the new end.
  expect(f['interrupt to 10px']![10]).toBe('calc(-4.0593px) | 0px');
  expect(f['interrupt to +=1px']![50]).toBe('calc(-3.6451px) | 0px');
  expect(f['interrupt to -=1px']![50]).toBe('calc(-5.6451px) | 0px');
  expect(f['from() ending at the capture']![20]).toBe('calc(-1.3006px) | 0px');
  expect(f['flex-grow']![20]).toBe('calc(-0.0334) | 0');
  expect(f['blur']![20]).toBe('blur(calc(-0.3344px)) | blur(0px)');
  expect(f['font-weight']![20]).toBe('calc(-29.0665) | 1');
  // Round 9, finding 2: a unitless 0 stays plain inside calc() forms.
  expect(f['box-shadow']![29]).toMatch(
    / 0px 0px calc\(-2\.0001px\) \| .* 0px 0px 0px 0px$/
  );
  expect(f['text-shadow']![29]).toMatch(
    / 0px 0px calc\(-0\.4px\) \| .* 0px 0px 0px$/
  );
  expect(f['drop-shadow']![29]).toMatch(
    /^drop-shadow\(.* 0px 0px calc\(-0\.8px\)\) \| drop-shadow\(.* 0px 0px 0px\)$/
  );
  expect(f['inset round']![29]).toBe(
    'inset(0px round calc(-1px)) | inset(0px)'
  );
  // fr refuses negatives even in calc(): they are made 0.
  expect(f['fr down']![30]).toBe('0fr 1fr | 0fr 1fr');
  expect(f['fr up']![10]).toBe('0fr 1fr | 0fr 1fr');
  // Rounded to 0, which grid-row-start refuses: the nearest accepted integer.
  expect(f['grid-row-start']![10]).toBe('1 | 1');
  expect(f['grid-row-start']![15]).toBe('-1 | -1');
  // No form of x1 = 1.1 is accepted: the nearer end at that progress.
  expect(f['cubic-bezier']![30]).toBe(
    'cubic-bezier(1, 0, 0, 1) | cubic-bezier(1, 0, 0, 1)'
  );
  // Round 9, finding 3: values from an accepted calc() end or baseline.
  expect(f['calc() start']![2]).toBe('calc(-5.6px) | 0px');
  expect(f['calc() baseline']![2]).toBe('calc(-5.6px) | 0px');
  // Round 10, finding 1: signed longhand deltas next to padding-left.
  expect(f['add padding']![25]).toBe(
    '15px 15px 15px 50px | 15px 15px 15px 50px'
  );
  expect(f['add padding']![50]).toBe(
    '10px 10px 10px 50px | 10px 10px 10px 50px'
  );
  expect(f['add padding from']![0]).toBe('15px 22px | 15px 22px');
  expect(f['add padding from']![25]).toBe('17.5px 21px | 17.5px 21px');
  expect(f['add border-width']![20]).toBe('calc(-5px) 4px 4px | 0px 4px 4px');
  // Frames as runs of equal values, `value ×count`.
  const runs = (frames: string[]) => {
    const out: string[] = [];
    let n = 0;
    frames.forEach((v, i) => {
      n++;
      if (frames[i + 1] !== v) {
        out.push(`${v} ×${n}`);
        n = 0;
      }
    });
    return out;
  };
  // Round 10, finding 2: rounded to 0, which grid-row-start refuses: 1.
  const minus3to5 = [
    '-3 | -3 ×4',
    '-2 | -2 ×6',
    '-1 | -1 ×6',
    '1 | 1 ×13',
    '2 | 2 ×6',
    '3 | 3 ×6',
    '4 | 4 ×6',
    '5 | 5 ×4',
  ];
  expect(runs(f['grid-row-start -3 to 5']!)).toEqual(minus3to5);
  expect(runs(f['grid-row-start to 5 over -3']!)).toEqual(minus3to5);
  expect(runs(f['grid-row-start -2 to 4']!)).toEqual([
    '-2 | -2 ×5',
    '-1 | -1 ×8',
    '1 | 1 ×17',
    '2 | 2 ×8',
    '3 | 3 ×8',
    '4 | 4 ×5',
  ]);
  // From the capture at 42 (-2) to 4, rounded: no jump back to -2.
  expect(runs(f['grid-row-start interrupt']!)).toEqual([
    '1 | 1 ×8',
    '-1 | -1 ×4',
    '-2 | -2 ×6',
    '-1 | -1 ×6',
    '1 | 1 ×12',
    '2 | 2 ×6',
    '3 | 3 ×6',
    '4 | 4 ×3',
  ]);
  // Round 10, finding 3: the delta rounds, so the sum is an integer; a sum
  // of 0 is written 1.
  expect(runs(f['add grid-row-start down']!)).toEqual([
    '2 | 2 ×9',
    '1 | 1 ×33',
    '-1 | -1 ×9',
  ]);
  expect(runs(f['add grid-row-start up']!)).toEqual([
    '-1 | -1 ×9',
    '1 | 1 ×33',
    '2 | 2 ×9',
  ]);
  // flex-grow takes 0.5: its delta does not round.
  expect(f['add flex-grow']![25]).toBe('0.5 | 0.5');
  expect(f['add flex-grow']![50]).toBe('calc(-1) | 0');
  // Round 11, finding 3: 5 until the release at 50, the inline value until
  // the track starts at 100, then from it to 5, rounded (0 is written 1).
  expect(runs(f['z-index capture moved by a release']!)).toEqual([
    '5 | 5 ×13',
    '2 | 2 ×17',
    '3 | 3 ×8',
    '4 | 4 ×8',
    '5 | 5 ×5',
  ]);
  expect(runs(f['grid-row-start capture moved by a release']!)).toEqual([
    '5 | 5 ×13',
    '-3 | -3 ×14',
    '-2 | -2 ×3',
    '-1 | -1 ×3',
    '1 | 1 ×7',
    '2 | 2 ×3',
    '3 | 3 ×3',
    '4 | 4 ×3',
    '5 | 5 ×2',
  ]);
  // Round 11, finding 4: the frames with flattened fallbacks.
  const at = (name: string, is: number[]) => is.map((i) => f[name]![i]);
  expect(at('width interrupts beyond the range', [21, 32, 40])).toEqual([
    'calc(-1.0665px) | 0px',
    'calc(-2.993px) | 0px',
    '0.4064px | 0.40625px',
  ]);
  // x1 beyond 1 in frames 3, 13, 22 and 41: the first accepted fallback.
  expect(
    at(
      'animation-timing-function interrupts beyond the range',
      [3, 12, 13, 22, 41, 43]
    )
  ).toEqual([
    'cubic-bezier(1, 0, 0, 1) | cubic-bezier(1, 0, 0, 1)',
    'cubic-bezier(0.9703, 0, 0.0297, 1) | cubic-bezier(0.9703, 0, 0.0297, 1)',
    'cubic-bezier(1, 0, 0, 1) | cubic-bezier(1, 0, 0, 1)',
    'cubic-bezier(1, 0, 0, 1) | cubic-bezier(1, 0, 0, 1)',
    'cubic-bezier(1, 0, 0, 1) | cubic-bezier(1, 0, 0, 1)',
    'cubic-bezier(0.9973, 0, 0.0027, 1) | cubic-bezier(0.9973, 0, 0.0027, 1)',
  ]);
  const moved = f['relative end over a capture moved by a release']!;
  expect([moved[12], moved[13], moved[26], moved[35], moved[50]]).toEqual([
    '100px | 100px',
    '10px | 10px',
    '8px | 8px',
    'calc(-10px) | 0px',
    'calc(-40px) | 0px',
  ]);
  // Round 11, finding 2: the unitless 0 adds nothing; '/' separates.
  const ends = (name: string) => [f[name]![0], f[name]![25], f[name]![50]];
  expect(ends('add padding to -5px 0')).toEqual([
    '20px | 20px',
    '17.5px 20px | 17.5px 20px',
    '15px 20px | 15px 20px',
  ]);
  expect(ends('add padding from -5px 0')).toEqual([
    '15px 20px | 15px 20px',
    '17.5px 20px | 17.5px 20px',
    '20px | 20px',
  ]);
  expect(ends('add padding to 0 -10px')).toEqual([
    '20px | 20px',
    '20px 15px | 20px 15px',
    '20px 10px | 20px 10px',
  ]);
  expect(ends('add padding from 0 -10px')).toEqual([
    '20px 10px | 20px 10px',
    '20px 15px | 20px 15px',
    '20px | 20px',
  ]);
  expect(ends('add border-width to -3px 0')).toEqual([
    '10px | 10px',
    '8.5px 10px | 8px 10px',
    '7px 10px | 7px 10px',
  ]);
  expect(ends('add border-width from -3px 0')).toEqual([
    '7px 10px | 7px 10px',
    '8.5px 10px | 8px 10px',
    '10px | 10px',
  ]);
  expect(ends('add border-radius to -5px/-5px')).toEqual([
    '20px | 20px',
    '17.5px | 17.5px',
    '15px | 15px',
  ]);
  expect(ends('add border-radius from -5px/-5px')).toEqual([
    '15px | 15px',
    '17.5px | 17.5px',
    '20px | 20px',
  ]);
  // Round 11, finding 1: from the capture at -10 to 1, unrounded; the page
  // clamps the negative values in calc().
  expect(f['flex-grow over an add set']![20]).toBe('calc(-5.6) | 0');
  expect(f['flex-grow over an add set']![45]).toBe('calc(-0.1) | 0');
  expect(f['flex-grow over an add set']![47]).toBe('0.34 | 0.34');
  expect(f['flex-grow over an add set']![49]).toBe('0.78 | 0.78');
  expect(f['flex-shrink over an add set']![47]).toBe('0.34 | 0.34');
  expect(f['flex-shrink over an add set']![49]).toBe('0.78 | 0.78');
  // From the capture at 100 (2 - 5 = -3) to 1: 180 is 0.2, 188 is 0.52.
  expect(f['flex-grow after an add']![45]).toBe('0.2 | 0.2');
  expect(f['flex-grow after an add']![47]).toBe('0.52 | 0.52');
  // Round 12, finding 2: -3 to 0 from 100, rounded (0 is written 1); the
  // capture at 150 is the rounded -1.5, -1, and from it to 5 rounds.
  expect(
    runs(f['grid-row-start refused relative end, then a capture']!)
  ).toEqual([
    '5 | 5 ×10',
    '-3 | -3 ×14',
    '-2 | -2 ×6',
    '-1 | -1 ×2',
    '1 | 1 ×7',
    '2 | 2 ×3',
    '3 | 3 ×3',
    '4 | 4 ×4',
    '5 | 5 ×2',
  ]);
  expect(f['grid-row-start refused relative end, then a capture']![32]).toBe(
    '1 | 1'
  );
  // 2 to -1, rounded: 1.64 is written 2, and 0 and -1 go down the chain,
  // in calc(), which the page clamps.
  expect(runs(f['column-count refused relative end']!)).toEqual([
    '5 | 5 ×13',
    '2 | 2 ×17',
    '1 | 1 ×8',
    'calc(0) | 1 ×8',
    'calc(-1) | 1 ×5',
  ]);
  expect(f['column-count refused relative end']![28]).toBe('2 | 2');
  // Round 12, finding 1: the authored value before the from and after the
  // to; the from ends on the moved capture.
  expect(runs(f['from span 1 over a moved capture']!)).toEqual([
    'span 1 | span 1 ×21',
    'span calc(1.05) | span 1 ×1',
    'span calc(1.1) | span 1 ×1',
    'span calc(1.15) | span 1 ×1',
    'span calc(1.2) | span 1 ×1',
    'span calc(1.25) | span 1 ×1',
    'span calc(1.3) | span 1 ×1',
    'span calc(1.35) | span 1 ×1',
    'span calc(1.4) | span 1 ×1',
    'span calc(1.45) | span 1 ×1',
    'span calc(1.5) | span 2 ×1',
    'span calc(1.55) | span 2 ×1',
    'span calc(1.6) | span 2 ×1',
    'span calc(1.65) | span 2 ×1',
    'span calc(1.7) | span 2 ×1',
    'span calc(1.75) | span 2 ×1',
    'span calc(1.8) | span 2 ×1',
    'span calc(1.85) | span 2 ×1',
    'span calc(1.9) | span 2 ×1',
    'span calc(1.95) | span 2 ×1',
    'span 2 | span 2 ×11',
  ]);
  expect(runs(f['to span 1 over a moved capture']!)).toEqual([
    'span 1 | span 1 ×10',
    'span 2 | span 2 ×11',
    'span calc(1.95) | span 2 ×1',
    'span calc(1.9) | span 2 ×1',
    'span calc(1.85) | span 2 ×1',
    'span calc(1.8) | span 2 ×1',
    'span calc(1.75) | span 2 ×1',
    'span calc(1.7) | span 2 ×1',
    'span calc(1.65) | span 2 ×1',
    'span calc(1.6) | span 2 ×1',
    'span calc(1.55) | span 2 ×1',
    'span calc(1.5) | span 2 ×1',
    'span calc(1.45) | span 1 ×1',
    'span calc(1.4) | span 1 ×1',
    'span calc(1.35) | span 1 ×1',
    'span calc(1.3) | span 1 ×1',
    'span calc(1.25) | span 1 ×1',
    'span calc(1.2) | span 1 ×1',
    'span calc(1.15) | span 1 ×1',
    'span calc(1.1) | span 1 ×1',
    'span calc(1.05) | span 1 ×1',
    'span 1 | span 1 ×11',
  ]);
  // The count is whole only at 150; elsewhere the nearer end is written.
  expect(
    runs(f['from repeat(2, 1fr) over a moved capture']!).map((r) =>
      r.replace(/ \|.* ×/, ' ×')
    )
  ).toEqual(['repeat(2, 1fr) ×30', 'repeat(3, 1fr) ×1', 'repeat(4, 1fr) ×20']);
  // Round 12, finding 4.
  expect(ends('add padding calc(2*10px)')).toEqual([
    '20px | 20px',
    '30px | 30px',
    '40px | 40px',
  ]);
  expect(ends('add padding calc(10px/2)')).toEqual([
    '20px | 20px',
    '22.5px | 22.5px',
    '25px | 25px',
  ]);
  expect(ends('add flex 1 0 calc(2*10px)')).toEqual([
    '2 0 10px | 2 0 10px',
    '2.5 0 20px | 2.5 0 20px',
    '3 0 30px | 3 0 30px',
  ]);
  // Round 12, finding 3.
  expect(runs(f['grid-row-start -=2 over a moved capture']!)).toEqual([
    '5 | 5 ×13',
    '2 | 2 ×19',
    '1 | 1 ×19',
  ]);
  expect(runs(f['grid-row-start -=3 over a moved capture']!)).toEqual([
    '5 | 5 ×13',
    '3 | 3 ×17',
    '2 | 2 ×8',
    '1 | 1 ×13',
  ]);
  // 1fr + 5px is refused: its last step is its base, the capture 1fr, not
  // the baseline 2fr.
  expect(runs(f['grid-auto-columns +=5px over a moved capture']!)).toEqual([
    '10px | 10px ×13',
    '1fr | 1fr ×38',
  ]);
});

test('an add on a shorthand that fills in a part it would add is a bind error, whatever the spacing in calc() (rounds 11, 12)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const lin = { duration: 100, ease: 'linear' } as const;
    const stage = document.getElementById('stage')!;
    // The bind error, or the frames at 0, 50 and 100.
    const run = (
      inline: string,
      css: string,
      anim: (el: HTMLElement) => ReturnType<typeof to>
    ) => {
      const el = document.createElement('div');
      el.style.cssText = inline;
      stage.append(el);
      try {
        const p = createProgram();
        p.place(anim(el), { at: 0 });
        return [0, 50, 100].map(
          (t) => (p.write(t), el.style.getPropertyValue(css))
        );
      } catch (e) {
        return (e as Error).message;
      } finally {
        el.remove();
      }
    };
    const flex = 'flex: 2 0 10px';
    return {
      // flex: -1 is -1 1 0%: the 1 would add to flex-shrink.
      minusOne: run(flex, 'flex', (el) =>
        to(el, { flex: '-1', compose: 'add', ...lin })
      ),
      one: run(flex, 'flex', (el) =>
        to(el, { flex: 1, compose: 'add', ...lin })
      ),
      start: run(flex, 'flex', (el) =>
        fromTo(el, { flex: '-1' }, { flex: '0', compose: 'add', ...lin })
      ),
      // Every part written: the 0% basis adds nothing.
      written: run(flex, 'flex', (el) =>
        to(el, { flex: '-1 0 0%', compose: 'add', ...lin })
      ),
      // A repeated value is written, and doubles with the rest.
      padding: run('padding: 20px', 'padding', (el) =>
        to(el, { padding: '-5px 2px', compose: 'add', ...lin })
      ),
      // Round 12, finding 4: a calc() token doubles whatever its spacing.
      calcTight: run('padding: 20px', 'padding', (el) =>
        to(el, { padding: 'calc(2*10px)', compose: 'add', ...lin })
      ),
      calcSpaced: run('padding: 20px', 'padding', (el) =>
        to(el, { padding: 'calc(2 * 10px)', compose: 'add', ...lin })
      ),
      calcDivided: run('padding: 20px', 'padding', (el) =>
        to(el, { padding: 'calc(10px/2)', compose: 'add', ...lin })
      ),
      flexCalc: run(flex, 'flex', (el) =>
        to(el, { flex: '1 0 calc(2*10px)', compose: 'add', ...lin })
      ),
    };
  });
  expect(result).toEqual({
    minusOne:
      '<div> flex: "-1" fills in flex-shrink as 1, which compose: \'add\' would add; write the longhands',
    one: "<div> flex: 1 fills in flex-shrink as 1, which compose: 'add' would add; write the longhands",
    start:
      '<div> flex: "-1" fills in flex-shrink as 1, which compose: \'add\' would add; write the longhands',
    written: ['2 0 10px', '1.5 0 10px', '1 0 10px'],
    padding: ['20px', '17.5px 21px', '15px 22px'],
    calcTight: ['20px', '30px', '40px'],
    calcSpaced: ['20px', '30px', '40px'],
    calcDivided: ['20px', '22.5px', '25px'],
    flexCalc: ['2 0 10px', '2.5 0 20px', '3 0 30px'],
  });
});

test('a stored capture keeps one level of fallback, however many interrupts are below it (round 11)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, to } = (window as unknown as { tempo: Tempo }).tempo;
    const stage = document.getElementById('stage')!;
    const depth = (v: unknown) => {
      let d = 0;
      for (
        let f = (v as { fallback?: unknown }).fallback;
        f;
        f = (f as { fallback?: unknown }).fallback
      )
        d++;
      return d;
    };
    // 2000 placements 20 ms apart, 300 ms long, each interrupting the last.
    const chain = (
      inline: string,
      prop: string,
      chan: string,
      value: (i: number) => string | number,
      ease: 'linear' | 'inOutBack'
    ) => {
      const el = document.createElement('div');
      el.style.cssText = inline;
      stage.append(el);
      const p = createProgram();
      for (let i = 0; i < 2000; i++)
        p.place(to(el, { [prop]: value(i), duration: 300, ease }), {
          at: i * 20,
        });
      const v = p
        .sample(1999 * 20 + 10)
        .get(el)!
        .get(chan);
      el.remove();
      return depth(v);
    };
    return {
      x: chain('', 'x', 'x', (i) => (i % 2 ? 100 : 0), 'inOutBack'),
      zIndex: chain(
        'position: relative; z-index: 1',
        'zIndex',
        'z-index',
        (i) => (i % 2 ? 40 : 2),
        'linear'
      ),
      width: chain(
        'width: calc(100% - 20px)',
        'width',
        'width',
        (i) => (i % 2 ? '40%' : '60%'),
        'linear'
      ),
    };
  });
  expect(result).toEqual({ x: 1, zIndex: 1, width: 1 });
});

test('a continuous property between integer ends does not round, and an integer one does (round 11)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, set, to } = (window as unknown as { tempo: Tempo })
      .tempo;
    const lin = { duration: 100, ease: 'linear' } as const;
    const stage = document.getElementById('stage')!;
    // Each time on a fresh element and program.
    const fresh = (
      inline: string,
      css: string,
      build: (el: HTMLElement, p: ReturnType<typeof createProgram>) => void,
      times: number[]
    ) =>
      times.map((t) => {
        const el = document.createElement('div');
        el.style.cssText = inline;
        stage.append(el);
        const p = createProgram();
        build(el, p);
        p.write(t);
        const v = el.style.getPropertyValue(css);
        el.remove();
        return v;
      });
    const overSet =
      (prop: string) =>
      (el: HTMLElement, p: ReturnType<typeof createProgram>) => {
        p.place(set(el, { [prop]: -12, compose: 'add' }), { at: 0 });
        p.place(to(el, { [prop]: 1, ...lin }), { at: 0 });
      };
    return {
      flexGrow: fresh(
        'flex-grow: 2',
        'flex-grow',
        overSet('flexGrow'),
        [95, 99]
      ),
      flexShrink: fresh(
        'flex-shrink: 2',
        'flex-shrink',
        overSet('flexShrink'),
        [95, 99]
      ),
      afterAdd: fresh(
        'flex-grow: 2',
        'flex-grow',
        (el, p) => {
          p.place(to(el, { flexGrow: -5, compose: 'add', ...lin }), { at: 0 });
          p.place(to(el, { flexGrow: 1, ...lin }), { at: 100 });
        },
        [190]
      ),
      // z-index refuses 2.5 and takes 3: it still rounds.
      zIndex: fresh(
        'position: relative; z-index: 2',
        'z-index',
        overSet('zIndex'),
        [50, 95]
      ),
    };
  });
  expect(result).toEqual({
    flexGrow: ['0.45', '0.89'],
    flexShrink: ['0.45', '0.89'],
    afterAdd: ['0.6'],
    zIndex: ['-4', '0'],
  });
});

test('an add delta on a shorthand expands into signed longhand deltas, and an integer add delta rounds (round 10)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, set, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const lin = { duration: 100, ease: 'linear' } as const;
    const stage = document.getElementById('stage')!;
    const make = (inline: string) => {
      const el = document.createElement('div');
      el.style.cssText = inline;
      stage.append(el);
      return el;
    };
    // padding: -10px over padding: 20px, next to padding-left: 50px.
    const overlap = (el: HTMLElement) => {
      const p = createProgram();
      p.place(to(el, { padding: '-10px', compose: 'add', ...lin }), { at: 0 });
      p.place(set(el, { paddingLeft: '50px' }), { at: 0 });
      return p;
    };
    const freshEl = make('padding: 20px');
    overlap(freshEl).write(50);
    const fresh = freshEl.style.padding;
    freshEl.remove();
    const el = make('padding: 20px');
    const p = overlap(el);
    const seen: string[] = [];
    for (const t of [0, 50, 100, 50, 0, 50]) {
      p.write(t);
      seen.push(el.style.padding);
    }
    const channels = [...p.sample(50).get(el)!.keys()];
    const check = p.check().length;
    p.restore();
    const restored = el.getAttribute('style');
    el.remove();
    // From a refused start to 0px.
    const fromEl = make('padding: 20px');
    const q = createProgram();
    q.place(
      fromTo(
        fromEl,
        { padding: '-5px' },
        { padding: '0px', compose: 'add', ...lin }
      ),
      { at: 0 }
    );
    const from = [0, 50, 100].map((t) => (q.write(t), fromEl.style.padding));
    fromEl.remove();
    // Not an add track: the page refuses the start.
    let refused = '';
    try {
      createProgram().place(
        fromTo(
          make('padding: 20px'),
          { padding: '-5px' },
          { padding: '0px', ...lin }
        ),
        { at: 0 }
      );
    } catch (e) {
      refused = (e as Error).message;
    }
    // A delta of -1 over grid-row-start: 3 binds and rounds.
    const gridEl = make('grid-row-start: 3');
    const g = createProgram();
    g.place(to(gridEl, { gridRowStart: -1, compose: 'add', ...lin }), {
      at: 0,
    });
    const grid = [25, 75, 100].map(
      (t) => (g.write(t), gridEl.style.gridRowStart)
    );
    gridEl.remove();
    return { fresh, seen, channels, check, restored, from, refused, grid };
  });
  expect(result).toEqual({
    fresh: '15px 15px 15px 50px',
    seen: [
      '20px 20px 20px 50px',
      '15px 15px 15px 50px',
      '10px 10px 10px 50px',
      '15px 15px 15px 50px',
      '20px 20px 20px 50px',
      '15px 15px 15px 50px',
    ],
    channels: [
      'padding-top',
      'padding-right',
      'padding-bottom',
      'padding-left',
    ],
    check: 0,
    restored: 'padding: 20px;',
    from: ['15px', '17.5px', '20px'],
    refused:
      '<div> padding: unknown property, or the page does not accept "-5px"',
    grid: ['3', '2', '2'],
  });
});

test('a capture mid-overshoot, an add sum and a structured value beyond the range are written in calc() (round 8)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, set, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const stage = document.getElementById('stage')!;
    const lin = { duration: 100, ease: 'linear' } as const;
    const scenes: Record<
      string,
      {
        css: string;
        build: (el: HTMLElement) => ReturnType<typeof createProgram>;
      }
    > = {
      // Captured at 20, where the back ease is at -4.645056px.
      capture: {
        css: 'width',
        build: (el) => {
          const p = createProgram();
          p.place(
            fromTo(
              el,
              { width: '0px' },
              { width: '100px', duration: 100, ease: 'inBack' }
            ),
            { at: 0 }
          );
          p.place(to(el, { width: '50px', ...lin }), { at: 20 });
          return p;
        },
      },
      // 600 + 600 is above font-weight's 1000.
      add: {
        css: 'font-weight',
        build: (el) => {
          const p = createProgram();
          p.place(set(el, { fontWeight: 600 }), { at: 0 });
          p.place(to(el, { fontWeight: 600, compose: 'add', ...lin }), {
            at: 0,
          });
          return p;
        },
      },
      struct: {
        css: 'filter',
        build: (el) => {
          const p = createProgram();
          p.place(
            fromTo(
              el,
              { filter: 'blur(4px)' },
              { filter: 'blur(0px)', duration: 100, ease: 'outBack' }
            ),
            { at: 0 }
          );
          return p;
        },
      },
    };
    const shown = (el: HTMLElement, css: string) =>
      `${el.style.getPropertyValue(css)} | ${getComputedStyle(el).getPropertyValue(css)}`;
    const times = [0, 10, 20, 25, 30, 50, 60, 70, 80, 90, 100];
    const out: Record<string, { frames: string[]; mismatches: unknown[] }> = {};
    for (const [name, { css, build }] of Object.entries(scenes)) {
      const fresh = times.map((t) => {
        const el = document.createElement('div');
        stage.append(el);
        build(el).write(t);
        const s = shown(el, css);
        el.remove();
        return s;
      });
      const el = document.createElement('div');
      stage.append(el);
      const p = build(el);
      const mismatches: unknown[] = [];
      for (const order of [
        [...times].reverse(),
        times.flatMap((t) => [100, t]),
        times.flatMap((t) => [0, t]),
      ]) {
        for (const t of order) {
          p.write(t);
          const want = fresh[times.indexOf(t)];
          if (shown(el, css) !== want)
            mismatches.push({ t, got: shown(el, css), want });
        }
      }
      el.remove();
      out[name] = { frames: fresh, mismatches };
    }
    return out;
  });
  for (const name of ['capture', 'add', 'struct'])
    expect([name, result[name]!.mismatches]).toEqual([name, []]);
  // The capture is the start, written in calc(); at 30, a tenth of the way
  // to 50px, the page accepts 0.8194496px, so it is written plain.
  expect(result.capture!.frames[2]).toBe('calc(-4.6451px) | 0px');
  expect(result.capture!.frames[4]).toMatch(/^0\.8194px \| /);
  // At 50 the sum is 900; from about 67 on it is above 1000.
  expect(result.add!.frames[5]).toBe('900 | 900');
  expect(result.add!.frames[10]).toBe('calc(1200) | 1000');
  expect(result.struct!.frames[8]).toBe('blur(calc(-0.1858px)) | blur(0px)');
});

test('a relative end that resolves to a value the page refuses is a bind error (round 8)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, set, to } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const lin = { duration: 100, ease: 'linear' } as const;
    const forms = {
      to: (el: HTMLElement) => to(el, { width: '-=20px', ...lin }),
      fromTo: (el: HTMLElement) =>
        fromTo(el, { width: '10px' }, { width: '-=20px', ...lin }),
      array: (el: HTMLElement) => to(el, { width: ['10px', '-=20px'], ...lin }),
      array3: (el: HTMLElement) =>
        to(el, { width: ['10px', '-=20px', '+=20px'], ...lin }),
      set: (el: HTMLElement) => set(el, { width: '-=20px' }),
      switch: (el: HTMLElement) =>
        to(el, { width: { to: '-=20px', switch: 1 }, ...lin }),
      start: (el: HTMLElement) =>
        fromTo(el, { width: '-=20px' }, { width: '30px', ...lin }),
      fine: (el: HTMLElement) => to(el, { width: '-=5px', ...lin }),
    };
    const out: Record<string, { error: string; widths: string[] }> = {};
    for (const [name, make] of Object.entries(forms)) {
      const el = document.createElement('div');
      el.style.width = '10px';
      document.getElementById('stage')!.append(el);
      const p = createProgram();
      let error = '';
      try {
        p.place(make(el), { at: 0 });
      } catch (e) {
        error = (e as Error).message;
      }
      // Refused atomically: writes show the baseline.
      const widths = [100, 50, 0].map((t) => (p.write(t), el.style.width));
      out[name] = { error, widths };
      el.remove();
    }
    return out;
  });
  const refused = (end: string) => ({
    error: `<div> width: ${end} resolves to -10px, which the page does not accept`,
    widths: ['10px', '10px', '10px'],
  });
  expect(result).toEqual({
    to: refused('-=20px'),
    fromTo: refused('-=20px'),
    array: refused('-=20px'),
    array3: refused('-=20px'),
    set: refused('-=20px'),
    switch: refused('-=20px'),
    start: refused('-=20px'),
    fine: { error: '', widths: ['5px', '7.5px', '10px'] },
  });
});

test('a relative end over an add sum in range is checked, and an add delta need only be accepted in calc() (round 9)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, set, to } = (window as unknown as { tempo: Tempo })
      .tempo;
    const lin = { duration: 100, ease: 'linear' } as const;
    const run = (
      inline: string,
      build: (el: HTMLElement, p: ReturnType<typeof createProgram>) => void,
      times: number[]
    ) => {
      const el = document.createElement('div');
      el.style.cssText = inline;
      document.getElementById('stage')!.append(el);
      const p = createProgram();
      let error = '';
      try {
        build(el, p);
      } catch (e) {
        error = (e as Error).message;
      }
      const css = inline.slice(0, inline.indexOf(':'));
      const widths = times.map(
        (t) => (
          p.write(t),
          `${el.style.getPropertyValue(css)} | ${getComputedStyle(el).getPropertyValue(css)}`
        )
      );
      el.remove();
      return { error, widths };
    };
    return {
      // 10px + 5px is 15px, in range; 15px - 100px is -85px.
      sum: run(
        'width: 10px',
        (el, p) => {
          p.place(set(el, { width: '5px', compose: 'add' }), { at: 0 });
          p.place(to(el, { width: '-=100px', ...lin }), { at: 50 });
        },
        [150, 50]
      ),
      sumFine: run(
        'width: 10px',
        (el, p) => {
          p.place(set(el, { width: '5px', compose: 'add' }), { at: 0 });
          p.place(to(el, { width: '-=10px', ...lin }), { at: 50 });
        },
        [150, 100]
      ),
      // The delta is never written; the sum is.
      delta: run(
        'width: 100px',
        (el, p) =>
          void p.place(to(el, { width: '-30px', compose: 'add', ...lin }), {
            at: 0,
          }),
        [100, 50, 0]
      ),
      // A sum below the range goes down the write chain.
      deltaBeyond: run(
        'width: 100px',
        (el, p) =>
          void p.place(to(el, { width: '-150px', compose: 'add', ...lin }), {
            at: 0,
          }),
        [100, 50]
      ),
      // A bare number delta the page refuses as is but accepts in calc().
      deltaNumber: run(
        'flex-grow: 2',
        (el, p) =>
          void p.place(to(el, { flexGrow: -1, compose: 'add', ...lin }), {
            at: 0,
          }),
        [100, 50]
      ),
    };
  });
  expect(result).toEqual({
    sum: {
      error:
        '<div> width: -=100px resolves to -85px, which the page does not accept',
      widths: ['15px | 15px', '15px | 15px'],
    },
    sumFine: { error: '', widths: ['5px | 5px', '10px | 10px'] },
    delta: {
      error: '',
      widths: ['70px | 70px', '85px | 85px', '100px | 100px'],
    },
    deltaBeyond: {
      error: '',
      widths: ['calc(-50px) | 0px', '25px | 25px'],
    },
    deltaNumber: { error: '', widths: ['1 | 1', '1.5 | 1.5'] },
  });
});

test('a sample depends only on the entries: the round and beyond decisions live with the stored capture (round 12)', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { Reference, tempo } = window as unknown as {
      Reference: typeof import('../test/support/reference.ts').Reference;
      tempo: Tempo;
    };
    const { createProgram, from, set, to } = tempo;
    const stage = document.getElementById('stage')!;
    const lin = { duration: 100, ease: 'linear' } as const;
    type Program = ReturnType<typeof createProgram>;
    type Scene = {
      inline: string;
      css: string;
      prop: string;
      /** A set released at 50, under a track from 100 to 200. */
      a: string;
      track: (el: HTMLElement) => ReturnType<typeof to>;
      /** Placed at 150, capturing the track's value there (round 13). */
      then?: (el: HTMLElement) => ReturnType<typeof to>;
    };
    // The capture at 100 is the inline value, which the track refuses to
    // interpolate to; the values shown without it never carry beyond.
    const scenes: Record<string, Scene> = {
      'from span': {
        inline: 'grid-row-start: span 2',
        css: 'grid-row-start',
        prop: 'gridRowStart',
        a: 'span 1',
        track: (el) => from(el, { gridRowStart: 'span 1', ...lin, delay: 100 }),
      },
      'to span': {
        inline: 'grid-row-start: span 2',
        css: 'grid-row-start',
        prop: 'gridRowStart',
        a: 'span 1',
        track: (el) => to(el, { gridRowStart: 'span 1', ...lin, delay: 100 }),
      },
      'from repeat': {
        inline: 'display: grid; grid-template-columns: repeat(4, 1fr)',
        css: 'grid-template-columns',
        prop: 'gridTemplateColumns',
        a: 'repeat(2, 1fr)',
        track: (el) =>
          from(el, {
            gridTemplateColumns: 'repeat(2, 1fr)',
            ...lin,
            delay: 100,
          }),
      },
      // The capture at 150 is a value of a part the moved capture sent
      // down the write chain; it is stored with one level of fallback, in
      // the reference as in the library (§5.4.3).
      chained: {
        inline: 'grid-row-start: 2',
        css: 'grid-row-start',
        prop: 'gridRowStart',
        a: '5',
        track: (el) => to(el, { gridRowStart: '-=2', ...lin, delay: 100 }),
        then: (el) => to(el, { gridRowStart: 6, ...lin }),
      },
    };
    const make = (s: Scene) => {
      const el = document.createElement('div');
      el.style.cssText = s.inline;
      stage.append(el);
      const p = createProgram();
      const q = p.place(set(el, { [s.prop]: s.a }), { at: 0 });
      p.place(s.track(el), { at: 0 });
      p.release(q, { at: 50 });
      if (s.then) p.place(s.then(el), { at: 150 });
      return { el, p };
    };
    const lib = (p: Program, el: HTMLElement, s: Scene, T: number) =>
      JSON.stringify(p.sample(T).get(el)?.get(s.css));
    const ref = (p: Program, el: HTMLElement, s: Scene, T: number) => {
      for (const [c, v] of new Reference(p.core).sample(T))
        if (c.target === el && c.name === s.css)
          return JSON.stringify(typeof v === 'symbol' ? 'baseline' : v);
      return undefined;
    };
    const times = [0, 25, 50, 75, 100, 125, 150, 175, 200, 250];
    const out: Record<string, unknown> = {};
    for (const [name, s] of Object.entries(scenes)) {
      const fresh = times.map((T) => {
        const { el, p } = make(s);
        const v = lib(p, el, s, T);
        el.remove();
        return v;
      });
      const mismatches: unknown[] = [];
      for (const order of [
        times,
        [...times].reverse(),
        times.flatMap((t) => [150, t]),
        times.flatMap((t) => [250, t]),
      ]) {
        for (const how of ['sample', 'write'] as const) {
          const { el, p } = make(s);
          for (const t of order) {
            if (how === 'write') p.write(t);
            else p.sample(t);
            for (const T of [t, 50, 250]) {
              const got = lib(p, el, s, T);
              const want = fresh[times.indexOf(T)];
              if (got !== want) mismatches.push({ how, t, T, got, want });
            }
          }
          for (const T of times) {
            const r = ref(p, el, s, T);
            if (r !== fresh[times.indexOf(T)])
              mismatches.push({ reference: T, got: r });
          }
          el.remove();
        }
      }
      // The value shown, and whether it carries beyond.
      const short = (json: string | undefined) => {
        const v = JSON.parse(json ?? 'null') as
          { text?: string; n?: number; beyond?: true } | string;
        return typeof v === 'string'
          ? v
          : `${v.text ?? v.n}${v.beyond ? ' beyond' : ''}`;
      };
      out[name] = {
        mismatches,
        at50: short(fresh[2]),
        at250: short(fresh[9]),
      };
    }
    // The bind outcome of a track captured at 50 does not depend on what
    // was sampled before it.
    const binds = [false, true].map((preseek) => {
      const s = scenes['from span']!;
      const { el, p } = make(s);
      if (preseek) p.sample(150);
      try {
        p.place(to(el, { gridRowStart: 'span 2', ...lin }), { at: 50 });
        return 'bound';
      } catch (e) {
        return (e as Error).message;
      } finally {
        el.remove();
      }
    });
    return { out, binds };
  });
  // An authored value never carries beyond; the captured end does.
  expect(result.out).toEqual({
    'from span': { mismatches: [], at50: 'span 1', at250: 'span 2 beyond' },
    'to span': { mismatches: [], at50: 'baseline', at250: 'span 1' },
    'from repeat': {
      mismatches: [],
      at50: 'repeat(2, 1fr)',
      at250: 'repeat(4, 1fr) beyond',
    },
    chained: { mismatches: [], at50: 'baseline', at250: '6' },
  });
  const message =
    '<div> gridRowStart: the page does not accept span 1.5 between the ends, so it cannot interpolate; set switch to make it discrete';
  expect(result.binds).toEqual([message, message]);
});

// Precision review round 1: what bind checks goes by the track's precision,
// in Chromium's own rules.
test('precision: integer rounding, negatives made 0, a number end', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const { createProgram, fromTo, set } = (
      window as unknown as { tempo: Tempo }
    ).tempo;
    const stage = document.getElementById('stage')!;
    const div = (style = '') => {
      const el = document.createElement('div');
      el.style.cssText = style;
      stage.append(el);
      return el;
    };
    // Finding 1: grid-row-start refuses 0. With precision 0 the values still
    // round, so -0.5 at 75 goes down the write chain to 1, from either side.
    // So do ends that are whole only as written (-1.4 is written -1).
    const grid = (first: number, from = 1, to = -1, at = 75) => {
      const el = div();
      const p = createProgram();
      p.place(
        fromTo(
          el,
          { gridRowStart: from },
          { gridRowStart: to, duration: 100, ease: 'linear', precision: 0 }
        ),
        { at: 0 }
      );
      p.write(first);
      p.write(at);
      const out = { at75: el.style.gridRowStart, check: p.check().length };
      el.remove();
      return out;
    };
    // Finding 2: fr refuses a negative even in calc(), so the first track
    // is made 0; the second keeps the precision.
    const fr = div('display: grid');
    const q = createProgram();
    q.place(
      fromTo(
        fr,
        { gridTemplateColumns: '0fr 0.333333fr' },
        {
          gridTemplateColumns: '1fr 0.333333fr',
          duration: 100,
          ease: 'inBack',
          precision: 2,
        }
      ),
      { at: 0 }
    );
    q.write(30);
    const columns = fr.style.gridTemplateColumns;
    // Finding 4: a number end is checked as it is written.
    const z = div('position: relative');
    const r = createProgram();
    r.place(set(z, { zIndex: 1 / 3, precision: 0 }), { at: 0 });
    r.write(0);
    const zIndex = z.style.zIndex;
    let refused = '';
    try {
      createProgram().place(set(div(), { zIndex: 1 / 3 }), { at: 0 });
    } catch (e) {
      refused = (e as Error).message;
    }
    return {
      fromStart: grid(0),
      fromEnd: grid(100),
      wholeAsWritten: [
        grid(0, 3, -1.4, 70),
        grid(100, 3, -1.4, 70),
        grid(0, 1.01, -1.01, 50),
        grid(100, 1.01, -1.01, 50),
        grid(0, 1.2, -0.8, 55),
        grid(100, 1.2, -0.8, 55),
      ],
      columns,
      zIndex,
      refused,
    };
  });
  expect(result).toEqual({
    fromStart: { at75: '1', check: 0 },
    fromEnd: { at75: '1', check: 0 },
    wholeAsWritten: [
      { at75: '1', check: 0 },
      { at75: '1', check: 0 },
      { at75: '1', check: 0 },
      { at75: '1', check: 0 },
      { at75: '1', check: 0 },
      { at75: '1', check: 0 },
    ],
    columns: '0fr 0.33fr',
    zIndex: '0',
    refused: '<div> zIndex: the page does not accept 0.3333',
  });
});
