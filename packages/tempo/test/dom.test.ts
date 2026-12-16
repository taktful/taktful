import { afterEach, describe, expect, test } from 'vitest';
import {
  createProgram,
  formatValue,
  from,
  fromTo,
  set,
  steps,
  timeline,
  to,
  type Animation,
  type Value,
} from '../src/index.ts';
import { rgbToOklab, parseColor } from '../src/color.ts';
import { TempoError } from '../src/errors.ts';
import { createPlayer } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';
import { leastMs } from './support/cpu-clock.ts';
import { isPathData, parsePathData } from '../src/shader-path.ts';
import { resolveCssValue } from '../src/channels.ts';
import { formatInCalc, interpolate, parseString } from '../src/values.ts';

// Channels, the store and the writer on a page (§5.3, §5.5, §6.9, §6.16).

const lin = { ease: 'linear' } as const;

function el(html = '<div></div>'): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  const e = host.firstElementChild as HTMLElement;
  document.body.append(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

/** How the page shows a declaration's value: Chromium shortens `2 2` to `2`. */
function shown(prop: string, value: string): string {
  const s = document.createElement('div').style;
  s.setProperty(prop, value);
  return s.getPropertyValue(prop);
}

function sampled(
  p: ReturnType<typeof createProgram>,
  T: number,
  t: object,
  ch: string
): string {
  const v = p.sample(T).get(t)?.get(ch);
  return v === undefined
    ? 'missing'
    : v === 'baseline'
      ? 'baseline'
      : formatValue(v as Value);
}

describe('transforms (§5.3.2)', () => {
  test('components compose into translate, rotate, scale and an appended transform', () => {
    const box = el('<div style="transform: rotate(5deg)"></div>');
    const p = createProgram();
    p.place(
      to(box, {
        x: 100,
        y: '2em',
        rotate: 45,
        scale: 2,
        rotateX: 30,
        skewY: '10deg',
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    p.write(100);
    expect(box.style.getPropertyValue('translate')).toBe('100px 2em');
    expect(box.style.getPropertyValue('rotate')).toBe('45deg');
    expect(box.style.getPropertyValue('scale')).toBe(shown('scale', '2 2'));
    expect(box.style.getPropertyValue('transform')).toBe(
      'rotate(5deg) rotateX(30deg) skewY(10deg)'
    );
    p.write(50);
    expect(box.style.getPropertyValue('translate')).toBe('50px 1em');
    expect(box.style.getPropertyValue('rotate')).toBe('22.5deg');
    p.restore();
    expect(box.getAttribute('style')).toBe('transform: rotate(5deg);');
  });

  test('x and y first bound at different times restore to the original declarations', () => {
    const box = el('<div style="translate: 3px 4px"></div>');
    const p = createProgram();
    p.place(to(box, { x: 50, duration: 100, ...lin }), { at: 0 });
    p.write(150);
    expect(box.style.getPropertyValue('translate')).toBe('50px 4px');
    p.place(to(box, { y: 20, duration: 100, ...lin }), { at: 200 });
    p.write(300);
    expect(box.style.getPropertyValue('translate')).toBe('50px 20px');
    p.write(250);
    expect(box.style.getPropertyValue('translate')).toBe('50px 12px');
    p.restore();
    expect(box.style.getPropertyValue('translate')).toBe('3px 4px');
  });

  test('a raw transform replaces the page transform alongside a moving translate', () => {
    const box = el('<div style="transform: rotate(5deg)"></div>');
    const p = createProgram();
    p.place(
      timeline()
        .fromTo(box, { x: 0 }, { x: 25, duration: 100, ...lin })
        .set(box, { transform: 'translateZ(0px)' }, 0.001)
        .set(box, { transform: 'none' }, 100),
      { at: 0 }
    );
    p.write(0);
    expect(box.style.transform).toBe('rotate(5deg)');
    p.write(50);
    expect(box.style.translate).toBe(shown('translate', '12.5px 0px'));
    expect(box.style.transform).toBe('translateZ(0px)');
    p.write(100);
    expect(box.style.transform).toBe('none');
  });

  test('rotateX then skewX restore to the original transform', () => {
    const box = el('<div style="transform: scale(2)"></div>');
    const p = createProgram();
    p.place(to(box, { rotateX: 90, duration: 100, ...lin }), { at: 0 });
    p.write(100);
    p.place(to(box, { skewX: 20, duration: 100, ...lin }), { at: 100 });
    p.write(150);
    expect(box.style.getPropertyValue('transform')).toBe(
      'scale(2) rotateX(90deg) skewX(10deg)'
    );
    p.restore();
    expect(box.style.getPropertyValue('transform')).toBe('scale(2)');
  });

  test('a bare number is px for x and deg for rotations', () => {
    const box = el();
    const p = createProgram();
    p.place(set(box, { x: 7, rotateY: 8 }), { at: 0 });
    p.write(0);
    expect(box.style.getPropertyValue('translate')).toBe(
      shown('translate', '7px 0px')
    );
    expect(box.style.getPropertyValue('transform')).toBe('rotateY(8deg)');
  });
});

describe('restore (§6.9)', () => {
  test('values, priority and the style attribute come back', () => {
    const a = el('<div></div>');
    const b = el('<div style="opacity: 0.5 !important; color: red"></div>');
    const c = el('<div style=""></div>');
    const p = createProgram();
    p.place(fromTo([a, b, c], { opacity: 0 }, { opacity: 1, duration: 100 }), {
      at: 0,
    });
    p.write(50);
    expect(a.hasAttribute('style')).toBe(true);
    p.restore();
    expect(a.hasAttribute('style')).toBe(false);
    expect(b.style.getPropertyValue('opacity')).toBe('0.5');
    expect(b.style.getPropertyPriority('opacity')).toBe('important');
    expect(b.style.getPropertyValue('color')).toBe('red');
    expect(c.hasAttribute('style')).toBe(true);
  });

  test('a reset puts every channel back to its baseline, and a retake rebinds', () => {
    const a = el('<div style="opacity: 0.3"></div>');
    const p = createProgram();
    p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100 }), {
      at: 0,
    });
    p.write(200);
    expect(a.style.getPropertyValue('opacity')).toBe('1');
    p.reset({ at: 300 });
    expect(a.style.getPropertyValue('opacity')).toBe('0.3');
    p.place(to(a, { opacity: 0.9, duration: 100, ...lin }), { at: 300 });
    p.write(350);
    expect(a.style.getPropertyValue('opacity')).toBe('0.6');
  });

  test('attributes, text and plain object properties restore, or are removed', () => {
    const a = el('<div>12</div>');
    const obj = { n: 1 } as { n: number };
    const p = createProgram();
    p.place(set(a, { 'attr:data-x': 'on', text: 'hi' }), { at: 0 });
    p.place(set(obj, { n: 5 }), { at: 0 });
    p.write(0);
    expect(a.getAttribute('data-x')).toBe('on');
    expect(a.textContent).toBe('hi');
    expect(obj.n).toBe(5);
    p.restore();
    expect(a.hasAttribute('data-x')).toBe(false);
    expect(a.textContent).toBe('12');
    expect(obj.n).toBe(1);
  });

  test('a channel the sample does not cover goes back to its baseline', () => {
    const a = el('<div style="opacity: 0.2"></div>');
    const p = createProgram();
    p.place(set(a, { opacity: 1 }), { at: 100 });
    p.write(100);
    expect(a.style.getPropertyValue('opacity')).toBe('1');
    p.write(50);
    expect(a.style.getPropertyValue('opacity')).toBe('0.2');
  });

  test('a write to a disconnected target is skipped', () => {
    const a = el('<div style="opacity: 0.2"></div>');
    const p = createProgram();
    p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100 }), {
      at: 0,
    });
    a.remove();
    p.write(50);
    expect(a.style.getPropertyValue('opacity')).toBe('0.2');
  });
});

describe('channels (§5.3.1)', () => {
  test('margin and margin-left meet on one channel', () => {
    const a = el('<div style="margin: 1px"></div>');
    const p = createProgram();
    p.place(to(a, { margin: '10px', duration: 100, ...lin }), { at: 0 });
    p.place(to(a, { marginLeft: '50px', duration: 100, ...lin }), { at: 100 });
    p.write(200);
    expect(a.style.getPropertyValue('margin-top')).toBe('10px');
    expect(a.style.getPropertyValue('margin-left')).toBe('50px');
    p.write(150);
    // The second captures the first's end, 10px.
    expect(a.style.getPropertyValue('margin-left')).toBe('30px');
  });

  test('mixed-unit lengths interpolate as a sum of terms without reading layout', () => {
    const a = el('<div style="width: 100px"></div>');
    const p = createProgram();
    p.place(to(a, { width: '50%', duration: 100, ...lin }), { at: 0 });
    expect(sampled(p, 50, a, 'width')).toBe('calc(50px + 25%)');
    expect(sampled(p, 100, a, 'width')).toBe('50%');
    // A captured mix stays interpolable.
    p.place(to(a, { width: '10px', duration: 100, ...lin }), { at: 50 });
    expect(sampled(p, 100, a, 'width')).toBe('calc(30px + 12.5%)');
  });

  test('a text counter parses the baseline text and writes through format', () => {
    const a = el('<span>10</span>');
    const p = createProgram();
    p.place(
      to(a, {
        text: { to: 20, format: (n: number) => n.toFixed(1) },
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    p.write(25);
    expect(a.textContent).toBe('12.5');
    p.write(100);
    expect(a.textContent).toBe('20.0');
  });

  test('captured text endpoints are written through format too', () => {
    const a = el('<span>100</span>');
    const p = createProgram();
    p.place(
      from(a, {
        text: { from: 0, format: (n: number) => `#${n}` },
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    p.write(0);
    expect(a.textContent).toBe('#0');
    p.write(50);
    expect(a.textContent).toBe('#50');
    p.write(100);
    expect(a.textContent).toBe('#100');
    const b = el('<span>10</span>');
    const q = createProgram();
    q.place(
      to(b, {
        text: { to: 20, format: (n: number) => `${n}%` },
        duration: 100,
      }),
      { at: 0 }
    );
    q.write(0);
    expect(b.textContent).toBe('10%');
  });

  test('a counter under add over the baseline writes through format (§4.3)', () => {
    const write = (opts: Parameters<typeof to>[1]) => {
      const a = el('<span>10</span>');
      const p = createProgram();
      p.place(to(a, opts), { at: 0 });
      return [0, 10, 30, 50, 100].map((T) => (p.write(T), a.textContent));
    };
    expect(write({ text: 5, compose: 'add', duration: 100, ...lin })).toEqual([
      '10',
      '11',
      '12',
      '13',
      '15',
    ]);
    expect(
      write({
        text: { to: 5, format: (n: number) => `${n.toFixed(1)}%` },
        compose: 'add',
        duration: 100,
        ...lin,
      })
    ).toEqual(['10.0%', '10.5%', '11.5%', '12.5%', '15.0%']);
  });

  test('a captured endpoint chosen by the ease inside the interval is formatted (round 3, finding 3)', () => {
    const texts = (
      text: string,
      opts: Parameters<typeof to>[1],
      make: typeof to = to
    ) => {
      const a = el(`<span>${text}</span>`);
      const p = createProgram();
      p.place(make(a, opts), { at: 0 });
      return [0, 25, 50, 75, 100].map((T) => (p.write(T), a.textContent));
    };
    const fmt = (n: number) => `#${n}`;
    expect(
      texts('10', {
        text: { to: 20, format: fmt },
        duration: 100,
        ease: steps(2, 'end'),
      })
    ).toEqual(['#10', '#10', '#15', '#15', '#20']);
    expect(
      texts(
        '20',
        {
          text: { from: 10, format: fmt },
          duration: 100,
          ease: steps(2, 'start'),
        },
        from
      )
    ).toEqual(['#10', '#15', '#20', '#20', '#20']);
    expect(
      texts('0010', {
        text: { to: 20, format: fmt, switch: 0.5 },
        duration: 100,
        ...lin,
      })
    ).toEqual(['#10', '#10', '#20', '#20', '#20']);
    // A rounded counter goes through format too.
    expect(
      texts('3', {
        text: { to: 8, format: (n: number) => `${n}!` },
        duration: 100,
        ease: steps(2, 'end'),
      })
    ).toEqual(['3!', '3!', '5.5!', '5.5!', '8!']);
  });

  test('a stylesheet colour in lab(), lch(), hwb() or color() is captured (round 3, finding 6)', () => {
    for (const css of [
      'lab(50 20 0)',
      'lch(50 20 30)',
      'hwb(120 20% 30%)',
      'color(display-p3 1 0 0)',
      'color(srgb-linear 0.2 0.5 0.1 / 0.5)',
    ]) {
      document.head.innerHTML = `<style>.c { color: ${css} }</style>`;
      const a = el('<div class="c"></div>');
      // happy-dom computes none of them; Chromium (§6.18) all.
      if (!getComputedStyle(a).color) continue;
      const p = createProgram();
      p.place(to(a, { color: 'red', duration: 100, ...lin }), { at: 0 });
      p.write(50);
      expect([css, a.style.color]).not.toEqual([css, '']);
      p.write(100);
      expect([css, a.style.color]).toEqual([css, shown('color', 'red')]);
      a.remove();
    }
  });

  test('authored hwb() and lab() endpoints interpolate (round 3, finding 6)', () => {
    // happy-dom refuses hwb(); Chromium (§6.18) takes it.
    if (!shown('color', 'hwb(0 0% 0%)')) return;
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { color: 'hwb(0 0% 0%)' },
        { color: 'lab(29.57 68.29 -112.03)', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.write(0);
    expect(a.style.color).toBe(shown('color', 'hwb(0 0% 0%)'));
    p.write(50);
    expect(a.style.color).toMatch(/^oklab\(/);
  });

  test('a colour endpoint written over several lines binds and interpolates (round 4, finding 4)', () => {
    const o = { c: 'red' };
    const p = createProgram();
    p.place(
      fromTo(o, { c: 'rgb(255\n0 0)' }, { c: 'blue', duration: 100, ...lin }),
      { at: 0 }
    );
    p.write(50);
    expect(o.c).toBe('oklab(0.54 0.0962 -0.0928)');
    // On elements: happy-dom refuses a line break inside a colour, Chromium
    // (§6.18) takes them all.
    let at = 100;
    for (const [css, mid] of [
      ['rgb(255,\n\t0,\n\t0)', 'oklab(0.54 0.0962 -0.0928)'],
      ['lab(50\n20 0)', 'oklab(0.5138 0.0138 -0.1561)'],
      ['color(display-p3\n1 0 0)', 'oklab(0.5503 0.1148 -0.0833)'],
    ] as const) {
      if (!shown('color', css)) continue;
      const a = el();
      p.place(
        fromTo(a, { color: css }, { color: 'blue', duration: 100, ...lin }),
        {
          at,
        }
      );
      p.write(at + 50);
      expect([css, a.style.color]).toEqual([css, shown('color', mid)]);
      at += 100;
    }
  });

  test('currentColor and var() resolve at bind', () => {
    const a = el(
      '<div style="color: rgb(255, 0, 0); --accent: #0000ff"></div>'
    );
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { '--c': 'currentColor' },
        { '--c': 'var(--accent)', duration: 100 }
      ),
      { at: 0 }
    );
    const red = rgbToOklab(parseColor('red')!);
    expect(sampled(p, 0, a, '--c')).toMatch(/^rgb\(255, 0, 0\)$/);
    expect(red.L).toBeCloseTo(0.627955, 5);
  });

  test('var() and currentColor are resolved as text, as on main (§5.3.3, moot round 7)', () => {
    // Rounds 4 to 6 skipped comments, strings and url() arguments; that
    // code is out, and a var() in any of them is resolved, or throws.
    const a = el('<div style="--accent: 3; color: rgb(1, 2, 3)"></div>');
    expect(
      resolveCssValue(
        a,
        '/*var(--accent)*/ "var(--accent)" url(var(--accent)) #url(var(--accent))'
      )
    ).toBe('/*3*/ "3" url(3) #url(3)');
    expect(resolveCssValue(a, 'url(currentColor)')).toBe('url(rgb(1, 2, 3))');
    expect(() =>
      resolveCssValue(a, 'path(/*var(--astra-missing)*/"M0 0")')
    ).toThrow('--astra-missing has no value');
  });

  test('a comment that leads a var() fallback is kept (Astra, Fable, moot round 5)', () => {
    // A comment is no white space, so the \s* after the comma does not
    // take it; the fallback is trimmed with trimValue.
    const a = el();
    expect(resolveCssValue(a, 'var(--none,/*a*/ 5)')).toBe('/*a*/ 5');
    expect(resolveCssValue(a, 'var(--none,  5 /*b*/ )')).toBe('5 /*b*/');
    expect(resolveCssValue(a, 'var(--none, f(1) 2 )')).toBe('f(1) 2');
    expect(resolveCssValue(a, 'var(--none,)')).toBe('');
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { clipPath: 'path(var(--missing, /**/ "M0 0L10 10"))' },
        { clipPath: 'path(/**/ "M0,0L20,20")', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.write(50);
    // As the page shows it: Chromium (§6.18) drops the comment and spaces
    // the path.
    expect(a.style.clipPath).toBe(
      shown('clip-path', 'path(/**/ "M0 0L15 15")')
    );
  });

  describe('var() values as main resolves them (Astra, Sol, moot round 7; the e2e test has width, which this DOM refuses)', () => {
    /** The value `--x` is written half way from `from` to `to`. */
    const half = (style: string, from: string, to: string) => {
      const a = el(`<div style="${style}"></div>`);
      const p = createProgram();
      p.place(
        fromTo(a, { '--x': from }, { '--x': to, duration: 100, ...lin }),
        { at: 0 }
      );
      p.write(50);
      return a.style.getPropertyValue('--x');
    };

    test('a var() the value ends inside is left as written, for the page to resolve', () => {
      // 6b7cc31 closed the inner var() at the value's end, and threw
      // "--unused has no value" for a fallback the page never reads; on
      // width the page writes 30px half way, --w being 10px.
      const a = el('<div style="--w: 10px"></div>');
      const v = 'calc(10px + var(--w, var(--unused';
      expect(resolveCssValue(a, v)).toBe(v);
      expect(half('--w: 10px', v, 'calc(30px + var(--w, var(--unused')).toBe(
        'calc(20px + var(--w,var(--unused'
      );
    });

    test('a fallback holding a var() after a nested one is not read when the property has a value', () => {
      // 7db1452 resolved every var() in a pass, the fallback's too, and
      // threw for --unused and --none.
      const style = '--w: 10px; --a: 10px; --b: 2px';
      const a = el(`<div style="${style}"></div>`);
      for (const v of [
        'var(--w, var(--w, calc(1px)) var(--unused))',
        'var(--a, var(--b) var(--none))',
      ]) {
        expect(resolveCssValue(a, v), v).toBe('10px');
        expect(half(style, v, '20px'), v).toBe('15px');
      }
    });

    test('a var() whose ) is in a comment it ends inside', () => {
      // 6b7cc31 closed it at the value's end, and gave 10px/*); main and
      // now take the ) in the comment for the var()'s.
      expect(resolveCssValue(el(), 'var(--missing,10px/*)')).toBe('10px/*');
      // As the page shows it: Chromium (§6.18) drops the comment.
      expect(half('', 'var(--missing,10px/*)', '20px/*')).toBe(
        shown('--x', '15px/*')
      );
    });
  });

  describe('the resolver takes linear time (moot round 5; main passes them)', () => {
    /** The least of three resolves of `value`, in ms. */
    const time = (a: Element, value: string) => {
      let best = Infinity;
      for (let round = 0; round < 3 && best >= 500; round++) {
        const t0 = performance.now();
        try {
          resolveCssValue(a, value);
        } catch {
          // A bind error is an answer too.
        }
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };

    test.each([
      // Spliced once per match by round 4's mask (Astra, Sol, Fable):
      // 4.4–5.9 s; main's one replace is linear.
      ['currentColor 16,000 times, spaced', 'currentColor '.repeat(16_000)],
      // Round 4's mask made a comment white space, which the fallback
      // pattern split three ways (Fable): 2.5 s and 3.25 s. main reads the
      // comment as text; a run of plain white space still backtracks there
      // (a follow-up on #1).
      [
        'var(--a, /* and 2,000 characters',
        'var(--a, /*' + 'x'.repeat(2_000) + '*/ calc((1px)))',
      ],
      ['var(--a, /* 200 times', 'var(--a, /*'.repeat(200)],
      // Masked once per var(), up to 20 times, where a backslash started
      // round 5's mask (Fable, moot round 6): 680 ms for 16,000. main
      // resolves the first 20 and leaves the rest, in linear time.
      ['var(--none, \\) 32,000 times', 'var(--none, \\) '.repeat(32_000)],
    ])(
      '%s: under 500 ms',
      (_, value) => {
        const a = el('<div style="color: rgb(1, 2, 3)"></div>');
        expect(time(a, value)).toBeLessThan(500);
      },
      60_000
    );
  });

  test('colours interpolate in OKLab with premultiplied alpha and are written as oklab()', () => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { '--c': 'rgb(255 0 0)' },
        { '--c': 'rgb(0 0 255 / 0)', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.write(50);
    const red = rgbToOklab(parseColor('red')!);
    // Premultiplied: alpha 0.5, coordinates come from red alone.
    const want = `oklab(${round(red.L)} ${round(red.a)} ${round(red.b)} / 0.5)`;
    expect(a.style.getPropertyValue('--c')).toBe(want);
    p.write(100);
    expect(a.style.getPropertyValue('--c')).toBe('rgb(0 0 255 / 0)');
  });

  test("space: 'srgb' opts out of OKLab", () => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { '--c': '#000' },
        { '--c': { to: '#fff', space: 'srgb' }, duration: 100, ...lin }
      ),
      { at: 0 }
    );
    expect(sampled(p, 50, a, '--c')).toBe('rgb(127.5 127.5 127.5)');
  });

  test('a structured value is probed where each changing number is fractional', () => {
    const a = el();
    const place = () =>
      createProgram().place(
        fromTo(
          a,
          { gridTemplateColumns: 'repeat(2, 1fr)' },
          { gridTemplateColumns: 'repeat(12, 1fr)', duration: 100, ...lin }
        ),
        { at: 0 }
      );
    // Chromium refuses a fractional repeat count, which 0.5 and 0.3 miss.
    if (!CSS.supports('grid-template-columns', 'repeat(4.5, 1fr)'))
      expect(place).toThrow(/does not accept/);
    else expect(place).not.toThrow();
  });

  test('structured values interpolate number by number', () => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { clipPath: 'inset(0 100% 0 0)' },
        { clipPath: 'inset(0 0% 0 0)', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    expect(sampled(p, 25, a, 'clip-path')).toBe('inset(0 75% 0 0)');
    expect(sampled(p, 0, a, 'clip-path')).toBe('inset(0 100% 0 0)');
  });

  test('a path attribute interpolates when its commands match', () => {
    const svg = el('<svg><path d="M0 0L10 10"></path></svg>');
    const path = svg.querySelector('path')!;
    const p = createProgram();
    p.place(to(path, { 'attr:d': 'M0 0L20 30', duration: 100, ...lin }), {
      at: 0,
    });
    expect(sampled(p, 50, path, 'attr:d')).toBe('M0 0L15 20');
  });

  test("a command's first number matches whatever its sign: M-10 and M30 have one structure", () => {
    const svg = el('<svg><path d="M-10 0L-10 10"></path></svg>');
    const path = svg.querySelector('path')!;
    const p = createProgram();
    p.place(to(path, { 'attr:d': 'M30 0L-30 10', duration: 100, ...lin }), {
      at: 0,
    });
    expect(sampled(p, 25, path, 'attr:d')).toBe('M0 0L-15 10');
    expect(sampled(p, 75, path, 'attr:d')).toBe('M20 0L-25 10');
  });

  test("a CSS path()'s first number matches whatever its sign", () => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { 'clip-path': 'path("M-5 0L10 10Z")' },
        { 'clip-path': 'path("M15 0L10 10Z")', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    expect(sampled(p, 25, a, 'clip-path')).toBe('path("M0 0L10 10Z")');
    expect(sampled(p, 50, a, 'clip-path')).toBe('path("M5 0L10 10Z")');
  });

  test('in path data an arc keeps its flags after a negative moveto', () => {
    // `M-5` is the command M and -5, and the arc's flags are read: matching
    // ones stay flags, differing ones are a bind error.
    const svg = el('<svg><path d="M-5 0 A5 5 0 01 10 10"></path></svg>');
    const path = svg.querySelector('path')!;
    const p = createProgram();
    p.place(
      to(path, { 'attr:d': 'M15 0 A15 5 0 01 30 10', duration: 100, ...lin }),
      { at: 0 }
    );
    p.write(50);
    expect(path.getAttribute('d')).toBe('M5 0A10 5 0 0 1 20 10');
    expect(isPathData(path.getAttribute('d')!)).toBe(true);
    expect(() =>
      createProgram().place(
        to(path, { 'attr:d': 'M15 0 A15 5 0 10 30 10', duration: 100 }),
        { at: 0 }
      )
    ).toThrow(/does not match "M15 0 A15 5 0 10 30 10"/);
  });

  describe('a negative arc radius is path data, drawn by its absolute value', () => {
    test('the grammar takes it only when asked, and only on the radii', () => {
      const signed = { signedRadii: true } as const;
      for (const d of [
        'M0 0 A-5 5 0 01 10 10',
        'M0 0 A5 -5 0 01 10 10',
        'M0 0 a-5-5 0 0 1 10 10',
        'M0 0 A5 5 0 01 10 10 -5 5 0 01 20 20',
      ]) {
        expect(isPathData(d)).toBe(false);
        expect(isPathData(d, signed)).toBe(true);
      }
      // The flags stay one character of 0 or 1.
      expect(isPathData('M0 0 A-5 5 0 -1 1 10 10', signed)).toBe(false);
      expect(isPathData('M0 0 A-5 5 0 2 1 10 10', signed)).toBe(false);
    });

    test('its flags are flags, and the radius interpolates as a signed number', () => {
      const svg = el('<svg><path d="M0 0 A-5 5 0 01 10 10"></path></svg>');
      const path = svg.querySelector('path')!;
      const p = createProgram();
      p.place(
        to(path, { 'attr:d': 'M0 0 A-15 5 0 01 30 10', duration: 100, ...lin }),
        { at: 0 }
      );
      p.write(50);
      // `01` is the flags 0 and 1, not one number: without the signed
      // radius it read as 1 and wrote `A-10 5 0 1 20 10`.
      expect(path.getAttribute('d')).toBe('M0 0A-10 5 0 0 1 20 10');
      expect(isPathData(path.getAttribute('d')!, { signedRadii: true })).toBe(
        true
      );
    });

    test.each([
      [
        'M0 0 a-5 5 0 01 10 10',
        'M0 0 a-15 5 0 01 30 10',
        'M0 0a-10 5 0 0 1 20 10',
      ],
      [
        'path("M0 0 A-5 5 0 01 10 10")',
        'path("M0 0 A-15 5 0 01 30 10")',
        'path("M0 0A-10 5 0 0 1 20 10")',
      ],
    ])('relative, and in path(): %s', (a, b, mid) => {
      const t = { d: a };
      const p = createProgram();
      p.place(to(t, { d: b, duration: 100, ...lin }), { at: 0 });
      p.write(50);
      expect(t.d).toBe(mid);
    });

    test('ends whose flags differ are a bind error, as for positive radii', () => {
      const t = { d: 'M0 0 A-5 5 0 01 10 10' };
      expect(() =>
        createProgram().place(
          to(t, { d: 'M0 0 A-15 5 0 10 30 10', duration: 100 }),
          { at: 0 }
        )
      ).toThrow(/does not match "M0 0 A-15 5 0 10 30 10"/);
    });

    test('a radius crossing 0 writes 0 where it crosses (a line there, SVG 2 B.2.5)', () => {
      const t = { d: 'M0 0 A-5 5 0 01 10 10' };
      const p = createProgram();
      p.place(to(t, { d: 'M0 0 A15 5 0 01 30 10', duration: 100, ...lin }), {
        at: 0,
      });
      p.write(25);
      expect(t.d).toBe('M0 0A0 5 0 0 1 15 10');
      p.write(50);
      expect(t.d).toBe('M0 0A5 5 0 0 1 20 10');
    });
  });

  test.each([
    ['m-5 0l1 1', 'm5 0l1 1', 'm0 0l1 1'],
    ['M+5 0L1 1', 'M-5 0L1 1', 'M0 0L1 1'],
    ['M-.5 0L1 1', 'M.5 0L1 1', 'M0 0L1 1'],
    ['M0 0L1 1ZM-5 0L1 1', 'M0 0L1 1ZM5 0L1 1', 'M0 0L1 1ZM0 0L1 1'],
    ['M0 0L1 1Z M-5 0L1 1', 'M0 0L1 1Z M5 0L1 1', 'M0 0L1 1ZM0 0L1 1'],
    ['M0 0 L-5 0', 'M0 0 L5 0', 'M0 0L0 0'],
    ["path('M-5 0L1 1Z')", "path('M5 0L1 1Z')", 'path("M0 0L1 1Z")'],
    [
      'path(evenodd, "M-5 0L1 1Z") border-box',
      'path(evenodd, "M5 0L1 1Z") border-box',
      'path(evenodd,"M0 0L1 1Z") border-box',
    ],
    [
      'border-box path(evenodd,"M-5 0L1 1Z")',
      'border-box path(evenodd,"M5 0L1 1Z")',
      'border-box path(evenodd,"M0 0L1 1Z")',
    ],
    [
      "padding-box PATH('M-5 0L1 1Z')",
      "padding-box PATH('M5 0L1 1Z')",
      'padding-box PATH("M0 0L1 1Z")',
    ],
  ])("path data matches whatever a first number's sign: %s", (a, b, mid) => {
    const t = { d: a };
    const p = createProgram();
    p.place(to(t, { d: b, duration: 100, ...lin }), { at: 0 });
    p.write(50);
    expect(t.d).toBe(mid);
  });

  test("an overshoot across 0 on a command's first number writes one sign", () => {
    const t = { d: 'M-4 0L1 1' };
    const p = createProgram();
    // Half way the ease is at 1.5: -4 + 1.5 × 3 = 0.5.
    const over = (q: number) => (q < 1 ? 3 * q : 1);
    p.place(to(t, { d: 'M-1 0L1 1', duration: 100, ease: over }), { at: 0 });
    p.write(50);
    expect(t.d).toBe('M0.5 0L1 1');
  });

  describe('two numbers written without a separator are written apart (§5.3.3)', () => {
    // `10-5` is 10 and -5: the sign stands in for the separator. When the
    // second number loses its sign, the two are not written as one.
    const numbers = (d: string) =>
      parsePathData(d, { signedRadii: true })!.flatMap((c) => c.args);
    const lerp = (a: number, b: number, q: number) => a + (b - a) * q;
    test.each([
      [
        'M0 0 L10-5',
        'M0 0 L10+5',
        'M0 0L10 0',
        (q: number) => [0, 0, 10, lerp(-5, 5, q)],
      ],
      [
        'M0 0 A-5-5 0 0 1 10 10',
        'M0 0 A-5+15 0 0 1 10 10',
        'M0 0A-5 5 0 0 1 10 10',
        (q: number) => [0, 0, -5, lerp(-5, 15, q), 0, 0, 1, 10, 10],
      ],
      [
        'M.5.5 L1 1',
        'M1.5.5 L1 1',
        'M1 0.5L1 1',
        (q: number) => [lerp(0.5, 1.5, q), 0.5, 1, 1],
      ],
    ])('%s → %s', (a, b, half, at) => {
      const t = { d: a };
      const p = createProgram();
      p.place(to(t, { d: b, duration: 100, ...lin }), { at: 0 });
      p.write(50);
      expect(t.d).toBe(half);
      for (const T of [10, 20, 25, 40, 50, 60, 75, 90]) {
        p.write(T);
        const got = numbers(t.d);
        const want = at(T / 100);
        expect(got).toHaveLength(want.length);
        got.forEach((n, i) => expect(n).toBeCloseTo(want[i]!, 6));
      }
    });

    test('in a CSS path()', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { 'clip-path': 'path("M0 0 L10-5Z")' },
          { 'clip-path': 'path("M0 0 L10+5Z")', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      expect(sampled(p, 50, a, 'clip-path')).toBe('path("M0 0L10 0Z")');
      expect(sampled(p, 75, a, 'clip-path')).toBe('path("M0 0L10 2.5Z")');
    });

    test('an overshoot across 0 on the second number', () => {
      const t = { d: 'M0 0 L10-5' };
      const p = createProgram();
      // Half way the ease is at 1.5: -5 + 1.5 × 4 = 1.
      const over = (q: number) => (q < 1 ? 3 * q : 1);
      p.place(to(t, { d: 'M0 0 L10-1', duration: 100, ease: over }), {
        at: 0,
      });
      p.write(50);
      expect(t.d).toBe('M0 0L10 1');
      expect(numbers(t.d)).toEqual([0, 0, 10, 1]);
    });

    test('an arc flag is a flag, the number after it its own (written apart)', () => {
      const t = { d: 'M0 0 A5 5 0 0110-5' };
      const p = createProgram();
      p.place(to(t, { d: 'M0 0 A5 5 0 0110+5', duration: 100, ...lin }), {
        at: 0,
      });
      p.write(50);
      expect(t.d).toBe('M0 0A5 5 0 0 1 10 0');
      expect(numbers(t.d)).toEqual([0, 0, 5, 5, 0, 0, 1, 10, 0]);
    });
  });

  describe('path data matches by its commands, not its spelling (§5.3.3, #1)', () => {
    test('clip-path: path() ends spelt otherwise bind, and write a morph’s spelling between', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { clipPath: "path('M0 0 L10-5z')" },
          { clipPath: 'path("M0,0L10,5Z")', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      expect(sampled(p, 50, a, 'clip-path')).toBe('path("M0 0L10 0Z")');
      p.write(50);
      expect(a.style.getPropertyValue('clip-path')).toBe(
        shown('clip-path', 'path("M0 0L10 0Z")')
      );
      p.write(100);
      expect(a.style.getPropertyValue('clip-path')).toBe(
        shown('clip-path', 'path("M0,0L10,5Z")')
      );
    });

    test('attr:d: a captured start the page spelt otherwise, with repeats written out', () => {
      // Chromium reads `M0 0L1 1 2 2` back as `M 0 0 L 1 1 L 2 2`.
      const svg = el('<svg><path d="M 0 0 L 1 1 L 2 2"></path></svg>');
      const path = svg.querySelector('path')!;
      const p = createProgram();
      p.place(to(path, { 'attr:d': 'M0 0L3 3 4 4', duration: 100, ...lin }), {
        at: 0,
      });
      p.write(50);
      expect(path.getAttribute('d')).toBe('M0 0L2 2L3 3');
    });

    test.each([
      [
        'M0 0L10 10',
        'M0 0C1 1 2 2 10 10',
        'segment 2 of their path data is L at one end and C at the other',
      ],
      [
        'M0 0L10 10',
        'M0 0 l10 10',
        'segment 2 of their path data is L at one end and l at the other',
      ],
      [
        'M0 0 10 10',
        'M0 0 l10 10',
        'segment 2 of their path data is L (a repeat of M) at one end and l at the other',
      ],
      [
        'M0 0L1 1 2 2',
        'M0 0L1 1H2',
        'segment 3 of their path data is L (a repeat) at one end and H at the other',
      ],
      [
        'path(\'M0 0L1 1\') path("M0 0 2 2")',
        'path("M0,0L3,3") path(\'M0 0H4\')',
        "segment 2 of their 2nd path()'s data is L (a repeat of M) at one end and H at the other",
      ],
      [
        'path("M0 0") path("M0 0L1 1")',
        'path("M0 0") path("M0 0")',
        "their 2nd path()'s data has 2 and 1 segments",
      ],
      ['M0 0L1 1 2 2', 'M0 0L1 1', 'their path data has 3 and 2 segments'],
      [
        'path("M0 0L1 1") border-box',
        'path("M0 0H1") border-box',
        'segment 2 of their path data is L at one end and H at the other',
      ],
      [
        'M0 0A5 5 0 0 1 10 10',
        'M0 0A5 5 0 1 1 10 10',
        'their arc flags differ, and a flag does not interpolate',
      ],
    ])('%s → %s is a bind error that says why', (a, b, why) => {
      expect(() =>
        createProgram().place(fromTo({ d: a }, { d: a }, { d: b }), { at: 0 })
      ).toThrow(
        `object d: the endpoints do not match (${JSON.stringify(a)} and ${JSON.stringify(b)}): ${why}; ${
          // morph() takes one path: not suggested for two path()s.
          a.includes(') path(')
            ? 'set switch to make it discrete'
            : 'give it morph() from tempo/path to morph any two paths, or set switch to make it discrete'
        }`
      );
    });

    test('a rule or a box that differs says no more than that they differ', () => {
      expect(() =>
        createProgram().place(
          fromTo(
            { d: 'x' },
            { d: 'path(evenodd, "M0 0L1 1")' },
            { d: 'path("M0 0L2 2")' }
          ),
          { at: 0 }
        )
      ).toThrow(
        'object d: the endpoints do not match ("path(evenodd, \\"M0 0L1 1\\")" and "path(\\"M0 0L2 2\\")"); give it morph()'
      );
    });
  });

  describe('outside path data a word keeps its -', () => {
    test("a url()'s name: url(#m-5) and url(#m5) do not match", () => {
      const a = el();
      expect(() =>
        createProgram().place(
          fromTo(
            a,
            { filter: 'url(#m-5) blur(0px)' },
            { filter: 'url(#m5) blur(0px)', duration: 100, ...lin }
          ),
          { at: 0 }
        )
      ).toThrow(/endpoints do not match/);
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { filter: 'url(#s-0) blur(0px)' },
          { filter: 'url(#s-0) blur(10px)', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.filter).toBe(shown('filter', 'url(#s-0) blur(5px)'));
    });

    test("a grid line's name", () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { gridTemplateColumns: '[a-0] 10px' },
          { gridTemplateColumns: '[a-0] 20px', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.gridTemplateColumns).toBe('[a-0] 15px');
    });

    test('a value that only starts like path data (Astra, Sol, Fable)', () => {
      const half = (a: string, b: string) => {
        const t = { v: a };
        const p = createProgram();
        p.place(to(t, { v: b, duration: 100, ...lin }), { at: 0 });
        p.write(50);
        return t.v;
      };
      expect(half('m-auto h-0 10', 'm-auto h-0 20')).toBe('m-auto h-0 15');
      expect(half('m-0 / a-0 / 2 / 2', 'm-0 / a-0 / 4 / 4')).toBe(
        'm-0/a-0/3/3'
      );
      // `w-10` is one word, as in CSS (word glue review): with no number
      // left the value is a string, which switches.
      expect(half('m-0 w-10', 'm-0 w-20')).toBe('m-0 w-20');
      expect(half('m-0 w-1 10', 'm-0 w-1 20')).toBe('m-0 w-1 15');
      expect(half('M-0, sans-serif 1', 'M-0, sans-serif 3')).toBe(
        'M-0,sans-serif 2'
      );
      // Words that differ beside a number.
      for (const [a, b] of [
        ['m-text a-1 0', 'm-text a5 0'],
        ['m-1 0 a', 'm5 0 a'],
        ['m-auto a-1 0', 'm-auto a1 0'],
        ['M. 1 a-2', 'M. 1 a2'],
      ]) {
        expect(() =>
          createProgram().place(to({ v: a }, { v: b, duration: 100, ...lin }), {
            at: 0,
          })
        ).toThrow(/does not match/);
      }
    });

    test('an unchanged font family that starts with M- (Sol)', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { fontFamily: 'M-0, sans-serif' },
          { fontFamily: 'M-0, sans-serif', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.fontFamily).toBe(shown('font-family', 'M-0, sans-serif'));
    });

    test('path( inside a quoted url() is not a path() function (Sol, Astra)', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { filter: 'url("#path(s-0)") blur(0px)' },
          { filter: 'url("#path(s-0)") blur(10px)', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.filter).toBe(
        shown('filter', 'url("#path(s-0)") blur(5px)')
      );
      const t = { v: 'url("/path(m-0).svg") blur(0px)' };
      const q = createProgram();
      q.place(
        to(t, { v: 'url("/path(m-0).svg") blur(10px)', duration: 100, ...lin }),
        { at: 0 }
      );
      q.write(50);
      expect(t.v).toBe('url("/path(m-0).svg") blur(5px)');
    });

    test('a plain string', () => {
      expect(() =>
        createProgram().place(
          to({ label: 'a-1 0' }, { label: 'a5 0', duration: 100, ...lin }),
          { at: 0 }
        )
      ).toThrow(/does not match "a5 0"; set switch to make it discrete/);
      // `a-1` and `a-5` are words, as in CSS (word glue review): a string,
      // which switches half way, never `a-3`.
      const t = { label: 'a-1' };
      const p = createProgram();
      p.place(to(t, { label: 'a-5', duration: 100, ...lin }), { at: 0 });
      p.write(25);
      expect(t.label).toBe('a-1');
      p.write(50);
      expect(t.label).toBe('a-5');
      const u = { label: 'a-1 1' };
      const q = createProgram();
      q.place(to(u, { label: 'a-1 5', duration: 100, ...lin }), { at: 0 });
      q.write(50);
      expect(u.label).toBe('a-1 3');
    });

    test('a non-ASCII character before digits is part of the word, as in CSS (Opus, round 1)', () => {
      // U+2212, the minus sign some locales write: `−5` is a word, so it
      // switches half way, never `−7`.
      const t = { label: '\u22125' };
      const p = createProgram();
      p.place(to(t, { label: '\u22129', duration: 100, ...lin }), { at: 0 });
      p.write(25);
      expect(t.label).toBe('\u22125');
      p.write(50);
      expect(t.label).toBe('\u22129');
      // `€100` and `€200` are words beside the glued `.00`: a mismatch.
      expect(() =>
        createProgram().place(
          to(
            { label: '\u20ac100.00' },
            { label: '\u20ac200.00', duration: 100, ...lin }
          ),
          { at: 0 }
        )
      ).toThrow(
        /does not match "\u20ac200\.00"; set switch to make it discrete/
      );
      // A number before the sign still tweens. A U+00A0 between them is
      // a name character, as in CSS, so it is part of the word after the
      // number and written as given; it was read as white space and
      // written as a space (Sol, moot round 5).
      const u = { label: '100\u00a0kr' };
      const q = createProgram();
      q.place(to(u, { label: '200\u00a0kr', duration: 100, ...lin }), {
        at: 0,
      });
      q.write(50);
      expect(u.label).toBe('150\u00a0kr');
    });

    test('a lone U+00A0 keeps the space after it, on a plain object and a custom property (Opus, Fable, Sol, Astra, moot round 6)', () => {
      // The space after it was dropped, so the number was glued on:
      // Score:U+00A015 and 2,U+00A03 (main wrote Score: 15, reading
      // U+00A0 as white space), and --x 2 U+00A07, which the page kept.
      const t = { a: 'Score:\u00a0 10', b: '1, \u00a0 2' };
      const p = createProgram();
      p.place(
        to(t, {
          a: 'Score:\u00a0 20',
          b: '3, \u00a0 4',
          duration: 100,
          ...lin,
        }),
        { at: 0 }
      );
      p.write(50);
      expect(t).toEqual({ a: 'Score:\u00a0 15', b: '2,\u00a0 3' });
      const e = el();
      const q = createProgram();
      q.place(
        fromTo(
          e,
          { '--x': '1 \u00a0 5' },
          { '--x': '3 \u00a0 9', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      q.write(50);
      expect(e.style.getPropertyValue('--x')).toBe('2 \u00a0 7');
    });

    test('path() inside another function, or inside quotes, is not at the top level (Fable)', () => {
      // Each holds a path() whose string parses as path data, so only the
      // scan's depth and quote tracking keeps the - with its word.
      for (const [a, b] of [
        ['var(--p, path("M-5 0L1 1")) 1', 'var(--p, path("M3 0L1 1")) 1'],
        // Inside quotes: the strings "path(" and ")" around unquoted path
        // data, which only the quote tracking keeps from reading as a
        // path() function whose string is "M-5 0L1 1".
        ['"path("M-5 0L1 1")" 1', '"path("M3 0L1 1")" 1'],
      ]) {
        expect(() =>
          createProgram().place(to({ v: a }, { v: b, duration: 100, ...lin }), {
            at: 0,
          })
        ).toThrow(/does not match/);
      }
    });
  });

  describe('a word and the number or digits after it (§5.3.3, writer glitches review, Fable)', () => {
    /** What a linear tween from `a` to `b` writes at each time. */
    const writes = (a: string, b: string, Ts: number[]) => {
      const t = { v: a };
      const p = createProgram();
      p.place(to(t, { v: b, duration: 100, ...lin }), { at: 0 });
      return Ts.map((T) => {
        p.write(T);
        return t.v;
      });
    };

    test('a number after a word by its . or + is written apart from it', () => {
      expect(
        writes('inset.5px 0 0', 'inset.9px 0 0', [0, 25, 50, 75, 100])
      ).toEqual([
        'inset.5px 0 0',
        'inset 0.6px 0 0',
        'inset 0.7px 0 0',
        'inset 0.8px 0 0',
        'inset.9px 0 0',
      ]);
      expect(writes('inset+5px 0', 'inset+9px 0', [25, 50, 75])).toEqual([
        'inset 6px 0',
        'inset 7px 0',
        'inset 8px 0',
      ]);
    });

    test('on a page: box-shadow inset.5px → inset.9px', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { boxShadow: 'inset.5px 0 0' },
          { boxShadow: 'inset.9px 0 0', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      for (const T of [25, 50, 75]) {
        p.write(T);
        expect(a.style.boxShadow, `${T}`).toBe(
          shown('box-shadow', `inset ${0.5 + (0.4 * T) / 100}px 0 0`)
        );
      }
    });

    test('digits right after a word, the same at both ends, are written as given', () => {
      expect(writes('var(--s2) 1px', 'var(--s2) 3px', [25, 50])).toEqual([
        'var(--s2) 1.5px',
        'var(--s2) 2px',
      ]);
      expect(
        writes('translate-x2 1px', 'translate-x2 3px', [25, 50, 75])
      ).toEqual([
        'translate-x2 1.5px',
        'translate-x2 2px',
        'translate-x2 2.5px',
      ]);
      expect(
        writes('calc(var(--s2) + 1px)', 'calc(var(--s2) + 3px)', [50])
      ).toEqual(['calc(var(--s2) + 2px)']);
    });

    test('a colour name followed by a digit is one word: grid-area gray50 → gray50', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { gridArea: 'gray50' },
          { gridArea: 'gray50', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      for (const T of [0, 25, 50, 75, 100]) {
        p.write(T);
        expect(a.style.gridArea, `${T}`).toBe(shown('grid-area', 'gray50'));
      }
    });

    // Digits after a name are part of it (word glue review, Fable): the
    // tokenizer read `gray` and 50, so grid-area was a bind error ("does
    // not accept gray52.5") and a plain object was written `gray52.5`.
    test('grid-area gray50 → gray60 switches half way, never gray52.5', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { gridArea: 'gray50' },
          { gridArea: 'gray60', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      for (const [T, v] of [
        [0, 'gray50'],
        [25, 'gray50'],
        [50, 'gray60'],
        [75, 'gray60'],
        [100, 'gray60'],
      ] as const) {
        p.write(T);
        expect(a.style.gridArea, `${T}`).toBe(shown('grid-area', v));
      }
    });

    test('on a plain object: gray50 → gray60 switches, and beside a number is a bind error', () => {
      expect(writes('gray50', 'gray60', [25, 50, 75])).toEqual([
        'gray50',
        'gray60',
        'gray60',
      ]);
      expect(() => writes('gray50 1px', 'gray60 1px', [50])).toThrow(
        TempoError
      );
    });

    // A point is part of a number only with a digit after it (Astra, moot
    // round 1): `1.gray50` was read as `1.` with the unit `gray` and 50,
    // and `1.gray50` → `1.gray60` wrote `1gray55`.
    test('1.gray50 → 1.gray60 is a bind error, on a plain object and a custom property', () => {
      expect(() => writes('1.gray50', '1.gray60', [50])).toThrow(
        /the captured value "1.gray50" does not match "1.gray60"/
      );
      expect(() =>
        createProgram().place(
          fromTo(
            el(),
            { '--x': '1.gray50' },
            { '--x': '1.gray60', duration: 100, ...lin }
          ),
          { at: 0 }
        )
      ).toThrow(/the endpoints do not match/);
      expect(writes('1.gray50', '3.gray50', [50])).toEqual(['2.gray50']);
    });

    // An escaped space at the end of a name (Astra, moot round 1) was
    // trimmed, and `fade2\` written, which the page reads as `fade2` and
    // U+FFFD.
    test('a name ending in an escaped space keeps it', () => {
      expect(writes('1s fade2\\ ', '3s fade2\\ ', [0, 50, 100])).toEqual([
        '1s fade2\\ ',
        '2s fade2\\ ',
        '3s fade2\\ ',
      ]);
    });

    test('a name whose digits are zero-padded is written as given', () => {
      expect(
        writes('var(--size-00) 1px', 'var(--size-00) 3px', [25, 50])
      ).toEqual(['var(--size-00) 1.5px', 'var(--size-00) 2px']);
      expect(writes('[col-01] 1fr', '[col-01] 3fr', [50])).toEqual([
        '[col-01] 2fr',
      ]);
      expect(writes('tan1e3 1px', 'tan1e3 3px', [50])).toEqual(['tan1e3 2px']);
    });
  });

  describe('a url() is one opaque token (§5.3.3)', () => {
    /** The value half way from `a` to `b` on a plain object, linear. */
    const half = (a: string, b: string, T = 50) => {
      const t = { v: a };
      const p = createProgram();
      p.place(to(t, { v: b, duration: 100, ...lin }), { at: 0 });
      p.write(T);
      return t.v;
    };
    const binds = (a: string, b: string) => () =>
      createProgram().place(
        fromTo({ v: a }, { v: a }, { v: b, duration: 100, ...lin }),
        { at: 0 }
      );

    test('the same url() at both ends is written as given (Fable)', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { background: 'url(bg1.png) 0px 0px' },
          { background: 'url(bg1.png) 10px 10px', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.background).toBe(
        shown('background', 'url(bg1.png) 5px 5px')
      );
      expect(half('url(bg1.png) 0px 0px', 'url(bg1.png) 10px 10px')).toBe(
        'url(bg1.png) 5px 5px'
      );
    });

    test('a background with a url() keeps it and moves its position', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { backgroundPosition: '0% 0%', backgroundImage: 'url(img-2.5x.png)' },
          {
            backgroundPosition: '100% 50%',
            backgroundImage: 'url(img-2.5x.png)',
            duration: 100,
            ...lin,
          }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.backgroundPosition).toBe('50% 25%');
      expect(a.style.backgroundImage).toBe(
        shown('background-image', 'url(img-2.5x.png)')
      );
      expect(
        half(
          'url(img-2.5x.png) no-repeat 0px 0px / 10px',
          'url(img-2.5x.png) no-repeat 20px -10px / 30px'
        )
      ).toBe('url(img-2.5x.png) no-repeat 10px -5px/20px');
    });

    test('differing url()s in a structured value are a bind error (Fable)', () => {
      expect(binds('url(a-1.png) 0px', 'url(a-3.png) 10px')).toThrow(
        /endpoints do not match \("url\(a-1\.png\) 0px" and "url\(a-3\.png\) 10px"\); set switch to make it discrete/
      );
      expect(binds('url(bg1.png) 0px', 'url(bg2.png) 10px')).toThrow(
        /do not match/
      );
      expect(binds('url(#m-5) blur(0px)', 'url(#m5) blur(10px)')).toThrow(
        /do not match/
      );
      // A hex escape takes up to 6 hex digits: \23a is U+023A, not #a.
      expect(binds('url(#a) 0px', 'url("\\23a") 10px')).toThrow(/do not match/);
      expect(binds('url(a.png) 0px', 'url(A.png) 10px')).toThrow(
        /do not match/
      );
      expect(binds('url(a.png) 0px', 'url("a.png" x) 10px')).toThrow(
        /do not match/
      );
    });

    test('a url() alone is a string: different ones switch, never a number between', () => {
      expect(half('url(a-1.png)', 'url(a-3.png)', 49)).toBe('url(a-1.png)');
      expect(half('url(a-1.png)', 'url(a-3.png)')).toBe('url(a-3.png)');
      expect(half('url(bg1.png)', 'url(bg1.png)')).toBe('url(bg1.png)');
    });

    test('url()s match by the URL they name, each written as spelt', () => {
      for (const b of [
        'url("#a")',
        "url( '#a' )",
        'url( #a )',
        'url(\\23 a)',
        'url("\\23 a")',
        'URL(#a)',
      ]) {
        expect(half('url(#a) blur(0px)', `${b} blur(10px)`)).toBe(
          'url(#a) blur(5px)'
        );
        expect(half(`${b} blur(0px)`, 'url(#a) blur(10px)')).toBe(
          `${b} blur(5px)`
        );
      }
      // A captured start, as the page spells it.
      const a = el();
      a.style.filter = 'url(#a) blur(0px)';
      const p = createProgram();
      p.place(to(a, { filter: 'url(#a) blur(10px)', duration: 100, ...lin }), {
        at: 0,
      });
      p.write(50);
      expect(a.style.filter).toBe(shown('filter', 'url(#a) blur(5px)'));
      p.write(100);
      expect(a.style.filter).toBe(shown('filter', 'url(#a) blur(10px)'));
    });

    test('filter: url(#m-5) blur()', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { filter: 'url(#m-5) blur(0px)' },
          { filter: 'url(#m-5) blur(10px)', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      expect(sampled(p, 50, a, 'filter')).toBe('url(#m-5) blur(5px)');
      p.write(50);
      expect(a.style.filter).toBe(shown('filter', 'url(#m-5) blur(5px)'));
      // A fragment that reads as a hex colour is no colour.
      expect(half('url(#beef) blur(0px)', 'url(#beef) blur(10px)')).toBe(
        'url(#beef) blur(5px)'
      );
      expect(half('blur(0px) url(#m-5)', 'blur(10px) url(#m-5)')).toBe(
        'blur(5px) url(#m-5)'
      );
    });

    test('quoted forms, spaces, escapes, digits and signs round-trip', () => {
      for (const u of [
        'url( "a b-1.png" )',
        "url('a-1.png')",
        'url("a\\"-1.png")',
        'url(a\\).png)',
        'url(a\\ 1.png)',
        'url( a-1.png )',
        'url(#m-5)',
        'url(img-2.5x.png)',
        'url(data:image/svg+xml;utf8,<svg width="1"></svg>)',
        'URL(a.5.png)',
        'url("a.png" crossorigin(anonymous) 1)',
      ]) {
        expect(half(`${u} 0px 0px`, `${u} 10px -4px`)).toBe(`${u} 5px -2px`);
        expect(half(`0px ${u}`, `10px ${u}`)).toBe(`5px ${u}`);
      }
    });

    test("other strings that hold URLs: src(), image-set()'s strings", () => {
      expect(half('src("a-1.png") 0px', 'src("a-1.png") 10px')).toBe(
        'src("a-1.png") 5px'
      );
      expect(
        half('image-set("a-1.png" 1x) 0px', 'image-set("a-1.png" 1x) 10px')
      ).toBe('image-set("a-1.png" 1x) 5px');
      expect(
        binds('image-set("a-1.png" 1x) 0px', 'image-set("a-3.png" 1x) 10px')
      ).toThrow(/do not match/);
      expect(binds("src('a-1.png') 0px", "src('a-3.png') 10px")).toThrow(
        /do not match/
      );
    });

    test('a quoted string is one token: numbers outside it tween (Sol)', () => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          {
            fontVariationSettings: '"wght" 400',
            '--features': '"ss01" 0',
          },
          {
            fontVariationSettings: '"wght" 800',
            '--features': '"ss01" 1',
            duration: 100,
            ...lin,
          }
        ),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.fontVariationSettings).toBe(
        shown('font-variation-settings', '"wght" 600')
      );
      // The tag keeps its 0: not "ss1". On a custom property: Chromium
      // (§6.18) takes no "ss01" 0.5 for font-feature-settings, which CSS
      // animates discretely, so tempo asks for switch there.
      expect(sampled(p, 50, a, '--features')).toBe('"ss01" 0.5');
      // A tag is no number: "ss01" and "ss02" do not match.
      expect(binds('"ss01" 0', '"ss02" 1')).toThrow(
        /endpoints do not match \("\\"ss01\\" 0" and "\\"ss02\\" 1"\)/
      );
      expect(half('"wght" 400, "wdth" 75', '"wght" 800, "wdth" 125')).toBe(
        '"wght" 600,"wdth" 100'
      );
    });

    test('a lone quoted string holding a number is a string, which switches (Fable)', () => {
      // A counter is text's job (§5.3.3).
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { '--label': '"0"', content: '"0"' },
          { '--label': '"100"', content: '"100"', duration: 100, ...lin }
        ),
        { at: 0 }
      );
      p.write(49);
      expect(a.style.getPropertyValue('--label')).toBe('"0"');
      expect(a.style.content).toBe(shown('content', '"0"'));
      p.write(50);
      expect(a.style.getPropertyValue('--label')).toBe('"100"');
      expect(a.style.content).toBe(shown('content', '"100"'));
      expect(half('"0"', '"100"', 49)).toBe('"0"');
      // A path() inside var() is not at the top level: its string is a
      // string, so the fallback switches too.
      const v = ['var(--p, path("M0 0L10 0"))', 'var(--p, path("M0 0L20 0"))'];
      expect(half(v[0]!, v[1]!, 49)).toBe(v[0]);
      expect(half(v[0]!, v[1]!)).toBe(v[1]);
    });

    test('a path() string is still path data', () => {
      expect(
        half(
          'url(a-1.png) path("M0 0 L10-5Z")',
          'url(a-1.png) path("M0 0 L10+5Z")',
          75
        )
      ).toBe('url(a-1.png) path("M0 0L10 2.5Z")');
      expect(half(`path('M-5 0L1 1')`, `path('M3 0L1 1')`)).toBe(
        `path("M-1 0L1 1")`
      );
      // An escaped ( in an unquoted url() opens no function: the path()
      // after it is at the top level.
      expect(
        half(
          'url(a\\(.png) path("M-5 0L1 1")',
          'url(a\\(.png) path("M3 0L1 1")'
        )
      ).toBe('url(a\\(.png) path("M-1 0L1 1")');
    });

    test('a url() is read with CSS whitespace only: U+00A0 is part of the URL (Sol)', () => {
      // Chromium loads two images for url(\u00a0a) and url(a).
      expect(binds('url(\u00a0a) 0px', 'url(a) 10px')).toThrow(/do not match/);
      expect(binds('url(a\u00a0) 0px', 'url(a) 10px')).toThrow(/do not match/);
      expect(binds('url(\u00a0"a") 0px', 'url("a") 10px')).toThrow(
        /do not match/
      );
      // Tab, LF, CR and FF are CSS whitespace.
      expect(half('url(\t\n\r\fa \f) 0px', 'url(a) 10px')).toBe(
        'url(\t\n\r\fa \f) 5px'
      );
    });

    test('escapes: at most six hex digits, and NUL, a surrogate or a lone surrogate are U+FFFD (Sol, Fable)', () => {
      // Six digits, then a plain 3: #3.
      expect(half('url(\\0000233) 0px', 'url("#3") 10px')).toBe(
        'url(\\0000233) 5px'
      );
      // \0 and \d800 both name U+FFFD.
      expect(half('url(\\0 ) 0px', 'url(\\d800 ) 10px')).toBe('url(\\0 ) 5px');
      // A raw NUL and a raw lone surrogate are U+FFFD before escapes are read.
      expect(half('url("a\u0000") 0px', 'url("a\\fffd") 10px')).toBe(
        'url("a\u0000") 5px'
      );
      expect(half('url("a\\\ud800") 0px', 'url("a\ufffd") 10px')).toBe(
        'url("a\\\ud800") 5px'
      );
      // A valid pair is kept.
      expect(
        binds('url("\ud83d\ude00") 0px', 'url("\ufffd\ufffd") 10px')
      ).toThrow(/do not match/);
    });

    test('a quoted url() drops a backslash before a newline, and CRLF is one newline (Sol, Fable)', () => {
      // Chromium reads url("a\⏎b") as url("ab").
      for (const a of [
        'url("a\\\nb")',
        'url("a\\\r\nb")',
        "url('a\\\rb')",
        'url("a\\\fb")',
      ]) {
        expect(half(`${a} 0px`, 'url("ab") 10px')).toBe(`${a} 5px`);
        expect(half('url(ab) 0px', `${a} 10px`)).toBe('url(ab) 5px');
      }
      // A hex escape takes one whitespace after it, and CRLF is one.
      for (const a of ['url("\\23\r\nb")', 'url(\\23\r\nb)']) {
        expect(half(`${a} 0px`, 'url(#b) 10px')).toBe(`${a} 5px`);
      }
      // An unquoted URL cannot hold an escaped newline: as spelt only.
      expect(binds('url(a\\\nb) 0px', 'url(ab) 10px')).toThrow(/do not match/);
    });

    test('src() is an ordinary function: it ends at its balanced ) (Fable)', () => {
      expect(half('src(var(--u, ")")) 0px', 'src(var(--u, ")")) 10px')).toBe(
        'src(var(--u, ")")) 5px'
      );
      expect(
        binds('src(var(--u, ")")) 0px', 'src(var(--v, ")")) 10px')
      ).toThrow(/do not match/);
    });

    test('a url() that cannot match is read in linear time (Fable)', () => {
      // The least CPU time of up to three parses (issue 1, item 218).
      const time = (s: string, bound = 50) =>
        leastMs(() => parseString(s), bound);
      const segs = 'dead beef cafe face fade bead deaf feed babe dada abba';
      // An unquoted URL with a space, and hex escapes before a quote:
      // neither names a URL, and a backtracking reader took 3.3 s and 96 s.
      expect(
        time(`url(C:\\${segs.split(' ').join('\\')}\\my logo.png) 0px 0px`)
      ).toBeLessThan(50);
      expect(time(`url(${'\\aaaaaa'.repeat(11)}"x) 0px`)).toBeLessThan(50);
      // 200,000 characters of escapes and text, valid and not: a reader
      // that is not linear takes far longer.
      const body = '\\aaaaaa\\e9 x\\)y'.repeat(12500);
      expect(time(`url(${body}) 0px`, 1000)).toBeLessThan(1000);
      expect(time(`url("${body}") 0px`, 1000)).toBeLessThan(1000);
      expect(time(`url(${body} x) 0px`, 1000)).toBeLessThan(1000);
      expect(time(`url(${body}"x) 0px`, 1000)).toBeLessThan(1000);
    });

    test('formatInCalc and a capture keep the url()', () => {
      const t = { v: 'url(a-1.png) 0px' };
      const p = createProgram();
      p.place(to(t, { v: 'url(a-1.png) 10px', duration: 100, ...lin }), {
        at: 0,
      });
      p.place(to(t, { v: 'url(a-1.png) 20px', duration: 100, ...lin }), {
        at: 50,
      });
      p.write(100);
      // Captured at 50 (5px), half way to 20px.
      expect(t.v).toBe('url(a-1.png) 12.5px');
      const mid = interpolate(
        parseString('url( "a b-1.png" ) 0px url(#beef)'),
        parseString('url( "a b-1.png" ) 10px url(#beef)'),
        1.5
      );
      expect(formatValue(mid)).toBe('url( "a b-1.png" ) 15px url(#beef)');
      expect(formatInCalc(mid)).toBe(
        'url( "a b-1.png" ) calc(15px) url(#beef)'
      );
    });
  });

  test('a path arc interpolates when its flags match, and every frame is path data', () => {
    const svg = el('<svg><path d="M50 100 A50 50 0 0 1 150 100"></path></svg>');
    const path = svg.querySelector('path')!;
    const p = createProgram();
    p.place(
      fromTo(
        path,
        { 'attr:d': 'M50 100 A50 50 0 0 1 150 100' },
        { 'attr:d': 'M50 100 A80 80 0 0 1 150 100', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.write(50);
    expect(path.getAttribute('d')).toBe('M50 100A65 65 0 0 1 150 100');
    expect(isPathData(path.getAttribute('d')!)).toBe(true);
  });

  test('compact arc flags are read one character each, as Chromium reads them', () => {
    // SVGO writes `0 012-2`: the flags 0 and 1, then x = 2.
    const svg = el('<svg><path d="M0 0a2 2 0 012-2"></path></svg>');
    const path = svg.querySelector('path')!;
    const p = createProgram();
    p.place(to(path, { 'attr:d': 'M0 0a4 4 0 014-4', duration: 100, ...lin }), {
      at: 0,
    });
    p.write(50);
    expect(path.getAttribute('d')).toBe('M0 0a3 3 0 0 1 3 -3');
    expect(isPathData(path.getAttribute('d')!)).toBe(true);
    // An implicit second arc, after the 7 numbers of the first, written
    // with its letter.
    p.reset({ at: 0 });
    const q = createProgram();
    q.place(
      fromTo(
        path,
        { 'attr:d': 'M0 0A1 1 0 0 1 2 2 1 1 0 1 0 4 4' },
        { 'attr:d': 'M0 0A3 3 0 0 1 2 2 3 3 0 1 0 4 4', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    q.write(50);
    expect(path.getAttribute('d')).toBe('M0 0A2 2 0 0 1 2 2A2 2 0 1 0 4 4');
  });

  test('discrete values switch at 0.5, or at switch', () => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { display: 'none' },
        { display: 'block', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.place(
      fromTo(
        a,
        { visibility: 'hidden' },
        { visibility: { to: 'visible', switch: 0 }, duration: 100, ...lin }
      ),
      { at: 0 }
    );
    expect(sampled(p, 49, a, 'display')).toBe('none');
    expect(sampled(p, 50, a, 'display')).toBe('block');
    expect(sampled(p, 0, a, 'visibility')).toBe('hidden');
    expect(sampled(p, 1, a, 'visibility')).toBe('visible');
  });
});

describe('baselines across periods (§5.5)', () => {
  test("the writer puts back the sampled period's baseline", () => {
    const o = { x: 1 };
    const p = createProgram();
    p.place(set(o, { x: 10 }), { at: 0 });
    p.reset({ at: 100 });
    p.update(100, () => (o.x = 2));
    const second = p.place(set(o, { x: 10 }), { at: 100 });
    p.release(second, { at: 200 });
    const seen: [number, number][] = [];
    for (const T of [250, 50, 150, 250]) {
      p.write(T);
      seen.push([T, o.x]);
    }
    expect(seen).toEqual([
      [250, 2],
      [50, 10],
      [150, 10],
      [250, 2],
    ]);
  });

  test('a baseline sampled after another period’s baseline is put back, whatever the seek order (round 3, finding 1)', () => {
    const run = (seeks: number[]) => {
      const o = { x: 1 };
      const p = createProgram();
      const a = p.place(set(o, { x: 10 }), { at: 0 });
      p.release(a, { at: 50 });
      p.reset({ at: 100 });
      p.update(100, () => (o.x = 2));
      const b = p.place(set(o, { x: 20 }), { at: 100 });
      p.release(b, { at: 150 });
      return seeks.map((T) => (p.write(T), [T, o.x]));
    };
    const want: Record<number, number> = { 25: 10, 75: 1, 125: 20, 175: 2 };
    for (const seeks of [
      [125, 175, 75],
      [75, 175, 75, 125, 25, 175],
      [175, 75, 175],
    ]) {
      expect(run(seeks)).toEqual(seeks.map((T) => [T, want[T]]));
    }
  });

  test('a baseline after a fill: none tween across periods (round 3, finding 1)', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      fromTo(o, { x: 0 }, { x: 10, duration: 10, ...lin, fill: 'none' }),
      {
        at: 0,
      }
    );
    p.reset({ at: 20 });
    p.update(20, () => (o.x = 50));
    p.place(
      fromTo(o, { x: 50 }, { x: 100, duration: 10, ...lin, fill: 'none' }),
      { at: 20 }
    );
    p.write(25);
    p.write(31);
    expect(o.x).toBe(50);
    p.write(11);
    expect(o.x).toBe(0);
    p.write(31);
    expect(o.x).toBe(50);
  });

  test('a style baseline and its priority come back across periods (round 3, finding 1)', () => {
    const a = el('<div style="opacity: 0.2"></div>');
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { opacity: 0 },
        { opacity: 1, duration: 10, ...lin, fill: 'none' }
      ),
      { at: 0 }
    );
    p.reset({ at: 20 });
    p.update(20, () => a.style.setProperty('opacity', '0.5', 'important'));
    p.place(
      fromTo(
        a,
        { opacity: 0 },
        { opacity: 1, duration: 10, ...lin, fill: 'none' }
      ),
      { at: 20 }
    );
    p.write(25);
    p.write(31);
    expect([a.style.opacity, a.style.getPropertyPriority('opacity')]).toEqual([
      '0.5',
      'important',
    ]);
    p.write(11);
    expect([a.style.opacity, a.style.getPropertyPriority('opacity')]).toEqual([
      '0.2',
      '',
    ]);
    p.write(31);
    expect([a.style.opacity, a.style.getPropertyPriority('opacity')]).toEqual([
      '0.5',
      'important',
    ]);
  });

  test('a style written with the same value in another period takes its priority', () => {
    const a = el('<div style="opacity: 0.5"></div>');
    const p = createProgram();
    p.place(set(a, { opacity: 1 }), { at: 0 });
    p.reset({ at: 100 });
    p.update(100, () => a.style.setProperty('opacity', '0.5', 'important'));
    p.place(set(a, { opacity: 1 }), { at: 100 });
    p.write(50);
    p.write(150);
    expect(a.style.getPropertyPriority('opacity')).toBe('important');
  });
});

describe('ownership (§5.5 rule 3, §5.6)', () => {
  test('check reports an owned channel the host changed, and invalidate rewrites it', () => {
    const a = el('<div style="opacity: 0.2"></div>');
    const p = createProgram();
    p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100 }), {
      at: 0,
    });
    p.write(100);
    a.style.opacity = '0.7';
    expect(p.check()).toHaveLength(1);
    p.write(100);
    expect(a.style.opacity).toBe('0.7');
    p.invalidate(a);
    p.write(100);
    expect(a.style.opacity).toBe('1');
    expect(p.check()).toHaveLength(0);
  });

  test('update: the render reads the program state, and an owned channel it touches is put back', () => {
    const a = el('<div style="width: 0px"></div>');
    const label = el('<span></span>');
    const p = createProgram();
    p.place(to(a, { width: '100px', duration: 1000, ...lin }), { at: 0 });
    const result = p.update(500, () => {
      label.textContent = a.style.width;
      a.style.width = '999px';
    });
    expect(result.time).toBe(500);
    expect(label.textContent).toBe('50px');
    expect(a.style.width).toBe('50px');
    expect(result.check).toHaveLength(1);
  });

  test('a render keeps its class only where the animation owns a separate attribute', () => {
    const a = el('<div class="frame a"></div>');
    const b = el('<div class="frame a"></div>');
    const p = createProgram();
    p.place(set(a, { 'attr:class': 'frame a big' }), { at: 0 });
    p.place(set(b, { 'attr:data-size': 'full' }), { at: 0 });
    p.update(50, () => {
      a.className = b.className = 'frame b';
    });
    expect(a.className).toBe('frame a big');
    expect(b.className).toBe('frame b');
    expect(b.getAttribute('data-size')).toBe('full');
    p.reset({ at: 100 });
    expect(a.className).toBe('frame a');
    expect(b.className).toBe('frame b');
    expect(b.hasAttribute('data-size')).toBe(false);
  });

  test('update rethrows a render error after the second write', () => {
    const a = el('<div style="opacity: 0"></div>');
    const p = createProgram();
    p.place(to(a, { opacity: 1, duration: 100, ...lin }), { at: 0 });
    expect(() =>
      p.update(50, () => {
        a.style.opacity = '0.9';
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(a.style.opacity).toBe('0.5');
  });

  test('a render that drops only !important is reported, and the priority comes back', () => {
    const a = el('<div style="opacity: 0 !important"></div>');
    const p = createProgram();
    p.place(to(a, { opacity: 1, duration: 100, ...lin }), { at: 0 });
    p.write(50);
    expect(a.style.getPropertyPriority('opacity')).toBe('important');
    const result = p.update(50, () => {
      const v = a.style.getPropertyValue('opacity');
      a.style.setProperty('opacity', v);
    });
    expect(result.check).toHaveLength(1);
    expect(a.style.getPropertyValue('opacity')).toBe('0.5');
    expect(a.style.getPropertyPriority('opacity')).toBe('important');
    a.style.setProperty('opacity', '0.5');
    expect(p.check()).toHaveLength(1);
    p.invalidate(a);
    p.write(50);
    expect(a.style.getPropertyPriority('opacity')).toBe('important');
    expect(p.check()).toHaveLength(0);
  });

  test('strict needs an inline baseline for a captured channel', () => {
    const a = el();
    const b = el('<div style="opacity: 0.5"></div>');
    const p = createProgram({ strict: true });
    expect(() => p.place(to(a, { opacity: 1 }), { at: 0 })).toThrow(/strict/);
    expect(() => p.place(to(b, { opacity: 1 }), { at: 0 })).not.toThrow();
  });

  test('strict takes relative array keyframes after an authored first value as authored (§4.3)', () => {
    const a = el();
    const p = createProgram({ strict: true });
    p.place(
      to(a, { opacity: [0, '+=0.5', '+=0.5'], duration: 200, ease: 'linear' }),
      { at: 0 }
    );
    p.write(150);
    expect(Number(a.style.opacity)).toBeCloseTo(0.75, 6);
    expect(() =>
      p.place(to(a, { opacity: ['+=0.1', '+=0.5'], duration: 200 }), {
        at: 300,
      })
    ).toThrow(/strict/);
  });

  test('strict is true or false: null, 1, a string, an object or a bigint is a build error naming the function, absent and false are not strict (§5.5 rule 2)', () => {
    const makers = [
      [
        'createProgram',
        (o: object) => {
          const program = createProgram(o);
          return { place: (anim: Animation) => program.place(anim, { at: 0 }) };
        },
      ],
      [
        'createPlayer',
        (o: object) => {
          const player = createPlayer({ clock: new FakeClock(), ...o });
          return { place: (anim: Animation) => player.play(anim) };
        },
      ],
    ] as const;
    for (const [name, make] of makers) {
      for (const [bad, shownAs] of [
        [null, 'null'],
        [1, '1'],
        ['yes', '"yes"'],
        [{}, 'an object'],
        [1n, '1n'],
      ] as const) {
        let thrown: unknown;
        try {
          make({ strict: bad });
        } catch (e) {
          thrown = e;
        }
        expect(thrown, `${name} ${shownAs}`).toBeInstanceOf(TempoError);
        expect((thrown as TempoError).code).toBe('build');
        expect((thrown as TempoError).message).toBe(
          `${name}: strict must be true or false, got ${shownAs}`
        );
      }
      for (const [options, strict] of [
        [{}, false],
        [{ strict: undefined }, false],
        [{ strict: false }, false],
        [{ strict: true }, true],
      ] as const) {
        // A stylesheet value: a capture strict refuses (no inline baseline).
        document.head.innerHTML = '<style>.s { opacity: 0.5 }</style>';
        const target = el('<div class="s"></div>');
        const place = () => make(options).place(to(target, { opacity: 1 }));
        if (strict) expect(place, name).toThrow(/strict/);
        else expect(place, name).not.toThrow();
      }
    }
  });

  test('a bind error appends nothing and keeps no baseline', () => {
    const a = el('<div style="opacity: 0.5"></div>');
    const p = createProgram();
    expect(() => p.place(to(a, { opacity: 1, foo: 2 }), { at: 0 })).toThrow();
    a.style.opacity = '0.8';
    p.place(to(a, { opacity: 1, duration: 100, ...lin }), { at: 0 });
    p.write(50);
    expect(a.style.opacity).toBe('0.9');
  });
});

/** A number as tempo writes it by default: 4 decimals. */
function round(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(r === 0 ? 0 : r);
}

describe('partial writes (round 3, finding 10)', () => {
  test('a write right after appends at its time equals a full write, on a page', () => {
    // Two worlds run the same random program; the second forces every
    // write to be a full one. Shorthands, transform components, counters,
    // baselines that change across periods, and targets a render detaches
    // and puts back.
    const ops = ['place', 'place', 'place', 'control', 'reset', 'render'];
    let compared = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const worlds = [0, 1].map(() => {
        const host = el('<div></div>');
        const a = document.createElement('div');
        a.style.cssText = 'translate: 2px 3px; margin: 1px; opacity: 0.5';
        const b = document.createElement('div');
        b.style.cssText = 'rotate: 10deg; padding: 4px';
        const c = document.createElement('span');
        c.textContent = '4';
        c.style.opacity = '1';
        host.append(a, b, c);
        return { host, a, b, c, o: { x: 1 }, p: createProgram(), placed: [] };
      });
      const snap = (w: (typeof worlds)[number]) =>
        JSON.stringify([
          w.a.getAttribute('style'),
          w.b.getAttribute('style'),
          w.c.getAttribute('style'),
          w.c.textContent,
          w.o.x,
        ]);
      const rand = rngOf(seed);
      let T = 0;
      for (let n = 0; n < 30; n++) {
        if (rand() < 0.4) T += [10, 50, 120][Math.floor(rand() * 3)]!;
        const op = ops[Math.floor(rand() * ops.length)]!;
        const k = Math.floor(rand() * 1000);
        for (const [i, w] of worlds.entries()) {
          const placed = w.placed as ReturnType<typeof w.p.place>[];
          const r = rngOf(k);
          const v = () => Math.floor(r() * 100);
          const anims = [
            () => to(w.a, { x: v(), y: v(), duration: 100, ...lin }),
            () => to(w.a, { margin: `${v()}px`, duration: 60, ...lin }),
            () =>
              fromTo(
                w.a,
                { opacity: 0 },
                { opacity: 1, duration: 80, ...lin, fill: 'none' }
              ),
            () => to(w.b, { rotate: v(), scaleX: 2, duration: 100, ...lin }),
            () => to(w.b, { paddingLeft: `${v()}px`, duration: 50, ...lin }),
            () => to(w.c, { text: v(), opacity: 0.3, duration: 90, ...lin }),
            () => set(w.o, { x: v() }),
            () => to(w.o, { x: `+=${v()}`, duration: 40, ...lin }),
          ];
          if (op === 'place') {
            try {
              placed.push(
                w.p.place(anims[Math.floor(r() * anims.length)]!(), {
                  at: T,
                })
              );
            } catch (e) {
              // The same bind error in both worlds.
              if (!(e instanceof Error && 'code' in e)) throw e;
            }
          } else if (op === 'control' && placed.length) {
            const pl = placed[Math.floor(r() * placed.length)]!;
            const kind = (['finish', 'cancel', 'release'] as const)[
              Math.floor(r() * 3)
            ]!;
            try {
              w.p[kind](pl, { at: T });
            } catch {
              // Not a placement of this program any more.
            }
          } else if (op === 'reset') {
            w.p.reset({ at: T });
          } else if (op === 'render') {
            // A host render: new baselines for the next period, or a
            // target detached or put back.
            w.p.update(T, () => {
              const x = r();
              if (x < 0.3) w.b.style.padding = `${v()}px`;
              else if (x < 0.5) w.o.x = v();
              else if (w.c.isConnected) w.c.remove();
              else w.host.append(w.c);
            });
          }
          if (i === 1) w.p.core.writer.touch();
          w.p.write(T);
        }
        expect(snap(worlds[1]!)).toBe(snap(worlds[0]!));
        compared++;
      }
    }
    expect(compared).toBe(1200);
  });
});

function rngOf(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
}

describe('property names Object.prototype holds (#1)', () => {
  // A channel's tables are looked up by the property's name, so one that
  // read Object.prototype gave `constructor` the Object function and threw a
  // plain TypeError (box.map is not a function). In the test DOM (happy-dom)
  // `constructor` and `__proto__` stay in the scratch declaration, so they
  // reach the table and then get "there is no value to capture", and with a
  // from value they bind; `toString` and `hasOwnProperty` are dropped there
  // and get the unknown-property error. Each name is an own key, as JSON or
  // a computed key makes it; `__proto__` in a literal would set the
  // prototype instead.
  const own = (name: string, v: unknown, rest: object = {}) =>
    Object.defineProperty({ ...rest }, name, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  const shapes = {
    'the vars': (name: string) => own(name, '10px', { duration: 1 }),
    'an object keyframe': (name: string) => ({
      keyframes: [own(name, '10px'), own(name, '20px')],
      duration: 1,
    }),
  };
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty'])
    for (const [shape, vars] of Object.entries(shapes))
      test(`${name} in ${shape} is a TempoError naming it`, () => {
        const box = el();
        let thrown: unknown;
        try {
          const p = createProgram();
          p.place(to(box, vars(name) as never), { at: 0 });
          p.write(1);
        } catch (e) {
          thrown = e;
        }
        expect(thrown).toBeInstanceOf(TempoError);
        expect((thrown as Error).message).toContain(`<div> ${name}:`);
      });
  test('constructor with a from value binds where the page keeps it, and is otherwise a TempoError naming it, never a plain TypeError', () => {
    const box = el();
    const bind = () => {
      const p = createProgram();
      p.place(
        fromTo(
          box,
          own('constructor', '0px') as never,
          own('constructor', '10px', { duration: 1 }) as never
        ),
        { at: 0 }
      );
      p.write(1);
    };
    // The test DOM keeps `constructor` in a declaration; Chromium (§6.18)
    // drops it, an unknown property.
    if (shown('constructor', '0px') !== '') {
      expect(bind).not.toThrow();
      return;
    }
    let thrown: unknown;
    try {
      bind();
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(TempoError);
    expect((thrown as Error).message).toContain('<div> constructor:');
  });
});

describe("a length's units are own keys on a plain object (#1, proto options review, Sol, Fable)", () => {
  /** What `{ v: a }` holds at each time, linear from `a` to `b`. */
  const writes = (a: string, b: string, extra: object = {}) => {
    const t = { v: a };
    const p = createProgram();
    p.place(to(t, { v: b, duration: 100, ...lin, ...extra }), { at: 0 });
    return [0, 50, 100].map((T) => (p.write(T), t.v));
  };

  test("'5px' to '10constructor' writes the constructor term as a number", () => {
    expect(writes('5px', '10constructor')).toEqual([
      '5px',
      'calc(2.5px + 5constructor)',
      '10constructor',
    ]);
  });

  test('calc(1constructor + 2px) binds, as calc(1foo + 2px) does', () => {
    expect(writes('0px', 'calc(1constructor + 2px)')[1]).toBe(
      'calc(1px + 0.5constructor)'
    );
    expect(writes('0px', 'calc(1foo + 2px)')[1]).toBe('calc(1px + 0.5foo)');
  });

  test("compose: 'add' with a constructor unit", () => {
    expect(writes('5px', '10constructor', { compose: 'add' })).toEqual([
      '5px',
      'calc(5px + 5constructor)',
      'calc(5px + 10constructor)',
    ]);
  });

  test('with Object.prototype.px set, calc(1px + 2px) reads 3px and 5px to 10px writes 7.5px', () => {
    const had = Object.getOwnPropertyDescriptor(Object.prototype, 'px');
    (Object.prototype as Record<string, unknown>).px = 10;
    try {
      // Half of 3px; the end is written as given.
      expect(writes('0px', 'calc(1px + 2px)')).toEqual([
        '0px',
        '1.5px',
        'calc(1px + 2px)',
      ]);
      expect(writes('5px', '10px')[1]).toBe('7.5px');
      expect(writes('5em', '10%')[1]).toBe('calc(2.5em + 5%)');
    } finally {
      if (had) Object.defineProperty(Object.prototype, 'px', had);
      else delete (Object.prototype as Record<string, unknown>).px;
    }
  });

  test('with a read-only Object.prototype.em, 5px to 10em writes calc(2.5px + 5em) at 50%', () => {
    const had = Object.getOwnPropertyDescriptor(Object.prototype, 'em');
    Object.defineProperty(Object.prototype, 'em', {
      value: 10,
      writable: false,
      configurable: true,
    });
    try {
      expect(writes('5px', '10em')).toEqual([
        '5px',
        'calc(2.5px + 5em)',
        '10em',
      ]);
    } finally {
      if (had) Object.defineProperty(Object.prototype, 'em', had);
      else delete (Object.prototype as Record<string, unknown>).em;
    }
  });
});

describe("an attribute's string is written as given (issue 1, item 115)", () => {
  /** The attribute `name` of `e` at each of `times`. */
  const attrAt = (
    p: ReturnType<typeof createProgram>,
    e: Element,
    name: string,
    times: number[]
  ) =>
    times.map((t) => {
      p.write(t);
      return e.getAttribute(name);
    });

  test.each(['6e193002', '-1e400', '1e999px', '0 0 1e999 5', '#1e999'])(
    'a set writes %j, whose numbers overflow, as given',
    (id) => {
      const e = el();
      const p = createProgram();
      p.place(timeline().set(e, { 'attr:data-loop': id }, 0), { at: 0 });
      p.write(0);
      expect(e.getAttribute('data-loop')).toBe(id);
    }
  );

  test('a set, and a tween at its ends, write the spaces around a string', () => {
    const e = el();
    const p = createProgram();
    p.place(set(e, { 'attr:data-a': ' a b ', 'attr:data-n': ' 5 ' }), {
      at: 0,
    });
    p.place(
      fromTo(
        e,
        { 'attr:data-n': ' 0 ' },
        { 'attr:data-n': ' 1.50 ', duration: 100, ...lin }
      ),
      { at: 100 }
    );
    expect(attrAt(p, e, 'data-a', [0])).toEqual([' a b ']);
    // Between the ends the number is written as tempo writes numbers.
    expect(attrAt(p, e, 'data-n', [0, 100, 140, 200])).toEqual([
      ' 5 ',
      ' 0 ',
      '0.6',
      ' 1.50 ',
    ]);
  });

  test('a tween between two such strings switches at eased progress 0.5, or at switch', () => {
    const e = el();
    const p = createProgram();
    p.place(
      fromTo(
        e,
        { 'attr:data-a': '6e193002', 'attr:data-b': '6e193002' },
        {
          'attr:data-a': '7e193002',
          'attr:data-b': { to: '7e193002', switch: 1 },
          duration: 100,
          ...lin,
        }
      ),
      { at: 0 }
    );
    expect(attrAt(p, e, 'data-a', [0, 40, 50, 100])).toEqual([
      '6e193002',
      '6e193002',
      '7e193002',
      '7e193002',
    ]);
    expect(attrAt(p, e, 'data-b', [0, 50, 99, 100])).toEqual([
      '6e193002',
      '6e193002',
      '6e193002',
      '7e193002',
    ]);
  });

  test('a tween from a number to one is a mismatch that switch makes discrete; a captured one switches too', () => {
    const e = el('<div data-a="0" data-c="6e193002"></div>');
    const p = createProgram();
    expect(() =>
      p.place(to(e, { 'attr:data-a': '6e193002', duration: 100 }), { at: 0 })
    ).toThrow(
      '<div> attr:data-a: the captured value "0" does not match "6e193002"; set switch to make it discrete'
    );
    p.place(
      to(e, {
        'attr:data-a': { to: '6e193002', switch: 0.5 },
        'attr:data-c': 'abc',
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    expect(attrAt(p, e, 'data-a', [0, 50])).toEqual(['0', '6e193002']);
    expect(attrAt(p, e, 'data-c', [0, 40, 50])).toEqual([
      '6e193002',
      '6e193002',
      'abc',
    ]);
  });

  test('a relative amount that overflows is still refused as not finite (Opus)', () => {
    const e = el('<div data-x="0"></div>');
    expect(() =>
      createProgram().place(
        to(e, { 'attr:data-x': '+=1e999', duration: 100 }),
        { at: 0 }
      )
    ).toThrow('<div> attr:data-x: "1e999" is not a finite number');
  });

  test('numbers, lengths and lists of numbers in an attribute tween as before', () => {
    const e = el('<svg><rect x="0"></rect></svg>').querySelector('rect')!;
    const p = createProgram();
    p.place(
      fromTo(
        e,
        {
          'attr:viewBox': '0 0 100 50',
          'attr:width': '10px',
        },
        {
          'attr:x': '100',
          'attr:viewBox': '0 0 200 100',
          'attr:width': '20px',
          duration: 100,
          ...lin,
        }
      ),
      { at: 0 }
    );
    const times = [0, 40, 100];
    expect(attrAt(p, e, 'x', times)).toEqual(['0', '40', '100']);
    expect(attrAt(p, e, 'viewBox', times)).toEqual([
      '0 0 100 50',
      '0 0 140 70',
      '0 0 200 100',
    ]);
    expect(attrAt(p, e, 'width', times)).toEqual(['10px', '14px', '20px']);
  });
});

describe("a plain object's string and a custom property whose numbers overflow are discrete (issue 1, item 118)", () => {
  test.each(['6e193002', '-1e400', '1e999px', '0 0 1e999 5'])(
    'a set writes %j as given, on a plain object and a custom property',
    (id) => {
      const o = { id: 'x' };
      const e = el();
      const p = createProgram();
      p.place(set(o, { id }), { at: 0 });
      p.place(set(e, { '--id': id }), { at: 0 });
      p.write(0);
      expect(o.id).toBe(id);
      expect(e.style.getPropertyValue('--id')).toBe(id);
    }
  );

  test("on a plain object it is trimmed, as the object's other strings are", () => {
    const o = { a: '', b: '' };
    const p = createProgram();
    p.place(set(o, { a: ' 6e193002 ', b: ' abc ' }), { at: 0 });
    p.write(0);
    expect(o).toEqual({ a: '6e193002', b: 'abc' });
    // Read from the object, as a captured start.
    const q = { a: ' 6e193002 ' };
    const r = createProgram();
    r.place(to(q, { a: 'abc', duration: 100, ...lin }), { at: 0 });
    r.write(40);
    expect(q.a).toBe('6e193002');
  });

  test('a tween between two such strings switches at eased progress 0.5, or at switch', () => {
    const o = { a: '6e193002', b: '6e193002' };
    const e = el();
    const p = createProgram();
    p.place(
      to(o, {
        a: '7e193002',
        b: { to: '7e193002', switch: 1 },
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    p.place(
      fromTo(
        e,
        { '--a': '6e193002' },
        { '--a': '7e193002', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    const at = (t: number) => {
      p.write(t);
      return [o.a, o.b, e.style.getPropertyValue('--a')];
    };
    expect(at(40)).toEqual(['6e193002', '6e193002', '6e193002']);
    expect(at(50)).toEqual(['7e193002', '6e193002', '7e193002']);
    expect(at(100)).toEqual(['7e193002', '7e193002', '7e193002']);
  });

  test('a captured one switches too; from a number it is a mismatch that switch makes discrete', () => {
    const o = { a: '6e193002', n: 0 };
    const e = el('<div style="--c: 6e193002"></div>');
    expect(() =>
      createProgram().place(to(o, { n: '6e193002', duration: 100 }), {
        at: 0,
      })
    ).toThrow('does not match "6e193002"; set switch to make it discrete');
    const p = createProgram();
    p.place(
      to(o, {
        a: 'abc',
        n: { to: '6e193002', switch: 0.5 },
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    p.place(to(e, { '--c': 'abc', duration: 100, ...lin }), { at: 0 });
    p.write(40);
    expect([o.a, o.n, e.style.getPropertyValue('--c')]).toEqual([
      '6e193002',
      0,
      '6e193002',
    ]);
    p.write(50);
    expect([o.a, o.n, e.style.getPropertyValue('--c')]).toEqual([
      'abc',
      '6e193002',
      'abc',
    ]);
  });

  test('a relative amount that overflows is still refused as not finite', () => {
    const e = el('<div style="--x: 0"></div>');
    expect(() =>
      createProgram().place(to({ x: '0' }, { x: '+=1e999', duration: 100 }), {
        at: 0,
      })
    ).toThrow('object x: "1e999" is not a finite number');
    expect(() =>
      createProgram().place(to(e, { '--x': '+=1e999', duration: 100 }), {
        at: 0,
      })
    ).toThrow('<div> --x: "1e999" is not a finite number');
  });

  test('numbers and lists of numbers tween as before', () => {
    const o = { a: '0 0 100 50', b: '10px' };
    const e = el();
    const p = createProgram();
    p.place(to(o, { a: '0 0 200 100', b: '20px', duration: 100, ...lin }), {
      at: 0,
    });
    p.place(
      fromTo(
        e,
        { '--a': '0 0 100 50', '--b': ' 10px ' },
        { '--a': '0 0 200 100', '--b': '20px', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.write(40);
    expect(o).toEqual({ a: '0 0 140 70', b: '14px' });
    expect(e.style.getPropertyValue('--a')).toBe('0 0 140 70');
    expect(e.style.getPropertyValue('--b')).toBe('14px');
  });
});
