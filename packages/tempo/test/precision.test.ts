import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  acceptsValue,
  createProgram,
  formatValue,
  fromTo,
  set,
  TempoError,
  timeline,
  to,
  type Program,
  type Value,
} from '../src/index.ts';
import { morph } from '../src/path.ts';
import { BASELINE } from '../src/model.ts';
import { Reference } from './support/reference.ts';

// Precision (§4.3, §5.3.1): every number tempo writes is rounded to 4
// decimals by default, a clip-path's too; a tween's or a property's
// `precision` sets another number of decimals, the property's winning.
// Every check that reads what is written goes by the same precision.

const lin = { ease: 'linear' } as const;

function el(style = ''): HTMLElement {
  const e = document.createElement('div');
  if (style) e.setAttribute('style', style);
  document.body.append(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function code(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TempoError);
    return { code: (e as TempoError).code, message: (e as Error).message };
  }
  throw new Error('expected an error');
}

function buildError(fn: () => unknown, pattern: RegExp): void {
  const e = code(fn);
  expect(e.code).toBe('build');
  expect(e.message).toMatch(pattern);
}

function bindError(fn: () => unknown, pattern: RegExp): void {
  const e = code(fn);
  expect(e.code).toBe('bind');
  expect(e.message).toMatch(pattern);
}

/** A channel's written string at T, on the library and the reference, which must agree. */
function written(p: Program, T: number, target: object, ch: string): string {
  const v = p.sample(T).get(target)?.get(ch);
  const ref = new Reference(p.core).sample(T);
  const chan = [...ref.keys()].find(
    (c) => c.target === target && c.name === ch
  );
  const rv = chan ? ref.get(chan) : undefined;
  if (v === undefined || v === 'baseline') {
    expect(rv === undefined || rv === BASELINE).toBe(true);
    return 'baseline';
  }
  expect(formatValue(rv as Value)).toBe(formatValue(v));
  return formatValue(v);
}

/** The page refuses a number with more than `n` decimals on `prop`. */
function decimalsAtMost(prop: string, n: number): void {
  const many = new RegExp(`\\d\\.\\d{${n + 1},}`);
  vi.stubGlobal('CSS', {
    supports: (p: string, v: string) => p !== prop || !many.test(v),
  });
}

describe('the default: 4 decimals (§5.3.1)', () => {
  test('a clip-path inset, as another library writes it', () => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { clipPath: 'inset(0% 0% 0% 0%)' },
        { clipPath: 'inset(0% 0% 0% 61.04%)', duration: 3000, ...lin }
      ),
      { at: 0 }
    );
    // 61.04 / 3 is 20.346666…
    expect(written(p, 1000, a, 'clip-path')).toBe('inset(0% 0% 0% 20.3467%)');
    p.write(1000);
    expect(a.style.clipPath).toBe('inset(0% 0% 0% 20.3467%)');
  });

  test('a transform near its end writes 0, not 0.000004', () => {
    const a = el();
    const p = createProgram();
    p.place(fromTo(a, { scaleX: 1 }, { scaleX: 0, duration: 1000, ...lin }), {
      at: 0,
    });
    p.write(999.996);
    expect(a.style.scale).toBe('0 1');
    p.write(500);
    expect(a.style.scale).toBe('0.5 1');
    p.write(1000 / 3);
    expect(a.style.scale).toBe('0.6667 1');
  });

  test('a translate, with no -0', () => {
    const a = el();
    const p = createProgram();
    p.place(fromTo(a, { x: -1 }, { x: 1, duration: 1000, ...lin }), {
      at: 0,
    });
    // -0.000002px is written 0px, never -0px.
    p.write(499.999);
    expect(a.style.translate).toBe('0px 0px');
    p.write(1000 / 3);
    expect(a.style.translate).toBe('-0.3333px 0px');
  });

  test('an opacity', () => {
    const a = el();
    const p = createProgram();
    p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 3, ...lin }), {
      at: 0,
    });
    expect(written(p, 1, a, 'opacity')).toBe('0.3333');
    // An authored number is written with the precision too.
    const q = createProgram();
    const b = el();
    q.place(set(b, { opacity: 1 / 3 }), { at: 0 });
    q.write(0);
    expect(b.style.opacity).toBe('0.3333');
  });

  test("a colour's channels and alpha", () => {
    const o = { c: 'rgb(10 0 0)', k: 'rgb(0 0 0 / 0)' };
    const p = createProgram();
    p.place(
      to(o, {
        c: { to: 'rgb(11 0 0)', space: 'srgb' },
        k: { to: 'rgb(0 0 0 / 1)', space: 'srgb' },
        duration: 3,
        ...lin,
      }),
      { at: 0 }
    );
    expect(written(p, 1, o, 'c')).toBe('rgb(10.3333 0 0)');
    expect(written(p, 1, o, 'k')).toBe('rgb(0 0 0 / 0.3333)');
    // In OKLab too, and a colour inside a structured value.
    const q = createProgram();
    const s = { c: 'red', sh: '0 0 4px red' };
    q.place(to(s, { c: 'blue', sh: '0 0 8px blue', duration: 2, ...lin }), {
      at: 0,
    });
    expect(written(q, 1, s, 'c')).toBe('oklab(0.54 0.0962 -0.0928)');
    expect(written(q, 1, s, 'sh')).toBe('0 0 6px oklab(0.54 0.0962 -0.0928)');
  });

  test('path data, plain and morphed', () => {
    const o = { d: 'M0 0L10 0' };
    const p = createProgram();
    p.place(to(o, { d: 'M0 0L10 10', duration: 3, ...lin }), { at: 0 });
    expect(written(p, 1, o, 'd')).toBe('M0 0L10 3.3333');
    const m = { d: 'M0 0C10 0 20 0 30 0' };
    const q = createProgram();
    q.place(
      to(m, {
        d: { to: 'M0 20C10 20 20 20 30 20', morph: morph() },
        duration: 3,
        ...lin,
      }),
      { at: 0 }
    );
    expect(written(q, 1, m, 'd')).toBe(
      'M0 6.6667C10 6.6667 20 6.6667 30 6.6667'
    );
  });

  test('a length in calc() and an attribute', () => {
    const o = { w: 'calc(0px + 0%)' };
    const p = createProgram();
    p.place(to(o, { w: 'calc(1px + 1%)', duration: 3, ...lin }), { at: 0 });
    expect(written(p, 1, o, 'w')).toBe('calc(0.3333px + 0.3333%)');
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('width', '0');
    document.body.append(r);
    const q = createProgram();
    q.place(to(r, { 'attr:width': 1, duration: 3, ...lin }), { at: 0 });
    q.write(1);
    expect(r.getAttribute('width')).toBe('0.3333');
  });
});

describe('the precision option (§4.3)', () => {
  const inset = (precision?: number, own?: number) => {
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { clipPath: 'inset(0% 0% 0% 0%)', opacity: 0 },
        {
          clipPath:
            own === undefined
              ? 'inset(0% 0% 0% 61.04%)'
              : { to: 'inset(0% 0% 0% 61.04%)', precision: own },
          opacity: 1,
          duration: 3000,
          ...lin,
          ...(precision !== undefined && { precision }),
        }
      ),
      { at: 0 }
    );
    return {
      clip: written(p, 1000, a, 'clip-path'),
      opacity: written(p, 1000, a, 'opacity'),
    };
  };

  test('on a tween, for every value it writes', () => {
    expect(inset(2)).toEqual({
      clip: 'inset(0% 0% 0% 20.35%)',
      opacity: '0.33',
    });
    expect(inset(6)).toEqual({
      clip: 'inset(0% 0% 0% 20.346667%)',
      opacity: '0.333333',
    });
    expect(inset(0)).toEqual({ clip: 'inset(0% 0% 0% 20%)', opacity: '0' });
    expect(inset(4)).toEqual(inset());
  });

  test("a property's own wins over the tween's, the default too", () => {
    expect(inset(2, 6)).toEqual({
      clip: 'inset(0% 0% 0% 20.346667%)',
      opacity: '0.33',
    });
    expect(inset(2, 4)).toEqual({
      clip: 'inset(0% 0% 0% 20.3467%)',
      opacity: '0.33',
    });
    expect(inset(undefined, 1)).toEqual({
      clip: 'inset(0% 0% 0% 20.3%)',
      opacity: '0.3333',
    });
  });

  test('precision 0 rounds a moving start but keeps the page’s text on the start frame', () => {
    const page = el('left: 3.37px');
    const moving = el('left: 3.37px');
    const p = createProgram();
    p.place(
      fromTo(
        moving,
        { left: '0px' },
        { left: '33.7px', duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    p.place(
      to([page, moving], {
        left: { to: '100px', precision: 0 },
        duration: 1000,
        ...lin,
      }),
      { at: 500 }
    );
    p.write(500);
    expect(page.style.left).toBe('3.37px');
    expect(moving.style.left).toBe('17px');
    p.write(501);
    expect(page.style.left).toBe('3px');
    p.write(1000);
    // Interpolation starts from 16.85, even though the first write was 17.
    expect(moving.style.left).toBe('58px');
  });

  test('on a set, a timeline default, keyframes and a stagger', () => {
    const a = el();
    const p = createProgram();
    p.place(set(a, { opacity: 1 / 3, precision: 2 }), { at: 0 });
    p.write(0);
    expect(a.style.opacity).toBe('0.33');

    const b = el();
    const c = el();
    const tl = timeline({ defaults: { precision: 1 } })
      .to(b, { opacity: 1, duration: 3, ...lin })
      .to(c, { opacity: 1, duration: 3, ...lin, precision: 3 }, 0);
    const q = createProgram();
    b.style.opacity = '0';
    c.style.opacity = '0';
    q.place(tl, { at: 0 });
    expect(written(q, 1, b, 'opacity')).toBe('0.3');
    expect(written(q, 1, c, 'opacity')).toBe('0.333');

    const k = el('opacity: 0');
    const r = createProgram();
    r.place(
      to(k, {
        keyframes: [{ opacity: 1 }],
        duration: 3,
        ease: 'linear',
        precision: 2,
      }),
      { at: 0 }
    );
    expect(written(r, 1, k, 'opacity')).toBe('0.33');

    const s = [el('opacity: 0'), el('opacity: 0')];
    const u = createProgram();
    u.place(
      to(s, {
        opacity: 1,
        duration: 3,
        stagger: 1,
        ...lin,
        precision: 2,
      }),
      { at: 0 }
    );
    expect(written(u, 2, s[1]!, 'opacity')).toBe('0.33');
  });

  test("an add track's sum is written with the adding track's precision", () => {
    const a = el('opacity: 0.1');
    const p = createProgram();
    p.place(
      to(a, {
        opacity: 1 / 3,
        duration: 1,
        compose: 'add',
        precision: 2,
      }),
      { at: 0 }
    );
    expect(written(p, 1, a, 'opacity')).toBe('0.43');
  });

  test('is checked: a whole number from 0 to 10, named where it was given', () => {
    const a = el();
    for (const bad of [1.5, -1, 11, '2', NaN, Infinity, null]) {
      const shown = typeof bad === 'string' ? '"2"' : String(bad);
      buildError(
        () => to(a, { opacity: 1, precision: bad as never }),
        new RegExp(
          `^to: precision must be a whole number from 0 to 10, got ${shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
        )
      );
      buildError(
        () => to(a, { clipPath: { to: 'inset(1%)', precision: bad as never } }),
        /^to clipPath: precision must be a whole number from 0 to 10, got /
      );
    }
    buildError(
      () => timeline({ defaults: { precision: 2.5 } }),
      /^timeline defaults: precision must be a whole number from 0 to 10, got 2\.5$/
    );
    // A tween option, never a property, so not in an object keyframe.
    buildError(
      () =>
        to(a, {
          keyframes: [{ opacity: 0 }, { opacity: 1, precision: 2 } as never],
        }),
      /precision/
    );
    expect(() => to(a, { opacity: 1, precision: 0 })).not.toThrow();
    expect(() => to(a, { opacity: 1, precision: 10 })).not.toThrow();
  });
});

describe('a value map is rounded after it runs (§4.3)', () => {
  test('to the default, the tween’s precision or its own', () => {
    const a = el('left: 0px');
    const run = (opts: object) => {
      const p = createProgram();
      p.place(
        to(a, {
          left: {
            from: 0,
            to: 1,
            map: (v: number) => v / 3,
            unit: 'px',
            ...opts,
          },
          opacity: { from: 0, to: 1, map: (v: number) => v / 3, ...opts },
          duration: 1,
          ...lin,
        }),
        { at: 0 }
      );
      return [written(p, 1, a, 'left'), written(p, 1, a, 'opacity')];
    };
    expect(run({})).toEqual(['0.3333px', '0.3333']);
    expect(run({ precision: 2 })).toEqual(['0.33px', '0.33']);
    // A map that rounds keeps working.
    const p = createProgram();
    p.place(
      to(a, {
        left: { from: 0, to: 100, map: Math.round, unit: 'px' },
        duration: 3,
        ...lin,
      }),
      { at: 0 }
    );
    expect(written(p, 1, a, 'left')).toBe('33px');
  });
});

describe('every check reads what is written with the same precision (§5.3.3)', () => {
  test("bind's check between the ends", () => {
    // The page takes at most 3 decimals: the probe between 0px and 1.111px
    // is 0.5555px, written 0.5555px by default and 0.556px or 0.555px with
    // precision 3.
    decimalsAtMost('width', 3);
    bindError(
      () =>
        createProgram().place(
          fromTo(el(), { width: '0px' }, { width: '1.111px', duration: 1 }),
          { at: 0 }
        ),
      /width: the page does not accept 0\.5555px between the ends/
    );
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { width: '0px' },
        { width: '1.111px', duration: 3, ...lin, precision: 3 }
      ),
      { at: 0 }
    );
    expect(written(p, 1, a, 'width')).toBe('0.37px');
  });

  test("a value map's probe and the write chain", () => {
    decimalsAtMost('width', 3);
    const map = (v: number) => v / 3;
    bindError(
      () =>
        createProgram().place(
          to(el(), { width: { from: 0, to: 1, map, unit: 'px' } }),
          { at: 0 }
        ),
      /width: the page does not accept 0\.3333px at the map's to/
    );
    const a = el();
    const p = createProgram();
    p.place(
      to(a, {
        width: { from: 0, to: 1, map, unit: 'px', precision: 3 },
        duration: 1,
        ...lin,
      }),
      { at: 0 }
    );
    // Written down the write chain, which goes by the same text.
    p.write(0.5);
    expect(a.style.width).toBe('0.167px');
  });

  test('a relative end resolved at bind', () => {
    decimalsAtMost('width', 3);
    bindError(
      () =>
        createProgram().place(
          fromTo(el(), { width: '10px' }, { width: '+=0.33333px' }),
          { at: 0 }
        ),
      /width: \+=0\.33333px resolves to 10\.3333px, which the page does not accept/
    );
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { width: '10px' },
        { width: '+=0.33333px', duration: 1, precision: 3 }
      ),
      { at: 0 }
    );
    expect(written(p, 1, a, 'width')).toBe('10.333px');
  });

  test('an integer property with precision 0', () => {
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        p === 'z-index' ? /^-?\d+$|^auto$/.test(v) : true,
    });
    const e = el('z-index: 0; position: relative');
    const p = createProgram();
    p.place(to(e, { zIndex: 10, duration: 100, ...lin, precision: 0 }), {
      at: 0,
    });
    p.write(37);
    expect(e.style.zIndex).toBe('4');
  });

  test('a capture read again keeps its unrounded numbers at its precision', () => {
    // Half way from 4e-3 to 8e-3 is 6e-3, written 0.01 at 2 decimals; from
    // the capture's text rounded to 2 decimals, 0, it would be 4e-3,
    // written 0.
    const t = { d: 'M0 0.004 0 2e39' };
    const p = createProgram();
    p.place(
      fromTo(
        t,
        { d: 'M0 0.004 0 2e39' },
        { d: 'M0 0.004 0 -2e39', duration: 1000, ...lin, precision: 2 }
      ),
      { at: 0 }
    );
    p.place(
      to(t, { d: 'M0 0.008 0 20', duration: 1000, ...lin, precision: 2 }),
      { at: 500 }
    );
    expect(written(p, 1000, t, 'd')).toBe('M0 0.01L0 10');
  });

  test("a plain tween reads a morph's held value at its own precision", () => {
    // The held value at a third is 20/3; with precision 2 its written form
    // reads 6.67, which still gives the unrounded number back, so the plain
    // tween interpolates from 20/3, not from 6.67.
    const P0 = 'M0 0C10 0 20 0 30 0';
    const P20 = 'M0 20C10 20 20 20 30 20';
    const P30 = 'M0 30C10 30 20 30 30 30';
    const t = { d: P0 };
    const p = createProgram();
    p.place(
      fromTo(
        t,
        { d: P0 },
        { d: { to: P20, morph: morph() }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    p.place(to(t, { d: P30, duration: 1000, ...lin, precision: 2 }), {
      at: 1000 / 3,
    });
    const y = (20 / 3 + (30 - 20 / 3) * 0.5).toFixed(2);
    expect(y).toBe('18.33');
    expect(written(p, 1000 / 3 + 500, t, 'd')).toBe(
      `M0 ${y}C10 ${y} 20 ${y} 30 ${y}`
    );
  });
});

describe('review round 1: checks go by the precision before they format (§5.3.3)', () => {
  test('precision 0 keeps an integer property rounding (finding 1)', () => {
    // grid-row-start takes whole numbers but 0. With precision 0 the probe
    // 0.5 is written 1, which the page takes; the property still rounds,
    // so -0.5 at 75 goes down the write chain to 1, never 0.
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        p !== 'grid-row-start' || (/^-?\d+$/.test(v) && Number(v) !== 0),
    });
    const a = el();
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { gridRowStart: 1 },
        { gridRowStart: -1, duration: 100, ...lin, precision: 0 }
      ),
      { at: 0 }
    );
    for (const t of [0, 100, 75, 25, 75]) {
      p.write(t);
      expect(a.style.gridRowStart).not.toBe('0');
    }
    p.write(75);
    expect(a.style.gridRowStart).toBe('1');
  });

  test('an integer property rounds when its ends are whole as written', () => {
    // With precision 0, -1.4 and -1.01 are written -1, and with precision 1,
    // 1.01 and 3.01 are written 1 and 3, so the ends are whole as written
    // and the values round: never a refused 0, nor 2.5.
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        (p !== 'grid-row-start' && p !== 'order') ||
        (/^-?\d+$/.test(v) && (p === 'order' || Number(v) !== 0)),
    });
    const cases = [
      ['gridRowStart', 3, -1.4, 0],
      ['gridRowStart', 1.2, -0.8, 0],
      ['gridRowStart', 1.01, -0.99, 1],
      ['gridRowStart', 1.001, -0.999, 2],
      ['gridRowStart', 1.4, -1.2, 0],
      ['gridRowStart', 1.01, -1.02, 1],
      ['gridRowStart', 1.001, -1.004, 2],
      ['gridRowStart', 1.01, -1.01, 0],
      ['gridRowStart', 1.01, -1.01, 1],
      ['order', 1.01, 3.01, 1],
    ] as const;
    for (const [name, from, to, precision] of cases) {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { [name]: from },
          { [name]: to, duration: 100, ...lin, precision }
        ),
        { at: 0 }
      );
      for (const t of [0, 100, 50, 60, 75, 25, 50]) {
        p.write(t);
        const written = a.style.getPropertyValue(
          name === 'order' ? 'order' : 'grid-row-start'
        );
        expect(written, `${name} ${from} → ${to} at ${t}`).toMatch(/^-?\d+$/);
        expect(written).not.toBe(name === 'order' ? '' : '0');
      }
    }
  });

  test('a negative made 0 keeps the precision (finding 2)', () => {
    // The page refuses a negative number and calc() here, so a value from
    // an undershooting ease has its negatives made 0; the rest is written
    // with the track's precision.
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        (p !== 'grid-template-columns' && p !== 'clip-path') ||
        !(/-\d|-\.\d/.test(v) || v.includes('calc(')),
    });
    const g = el();
    const p = createProgram();
    p.place(
      fromTo(
        g,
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
    p.write(30);
    expect(g.style.gridTemplateColumns).toBe('0fr 0.33fr');
    for (const precision of [2, 6]) {
      const c = el();
      const q = createProgram();
      q.place(
        fromTo(
          c,
          { clipPath: 'inset(10% 0% 0% 0.123456%)' },
          {
            clipPath: 'inset(0% 0% 0% 20.654321%)',
            duration: 100,
            ease: 'outBack',
            precision,
          }
        ),
        { at: 0 }
      );
      q.write(70);
      // The top undershoots 0%; the left is written with the precision.
      const left = /^inset\(0% 0% 0% (\d+\.(\d+))%\)$/.exec(c.style.clipPath);
      expect(left, c.style.clipPath).not.toBeNull();
      expect(left![2]!.length).toBeGreaterThan(precision === 2 ? 0 : 4);
      expect(left![2]!.length).toBeLessThanOrEqual(precision);
    }
  });

  test("an object's relative end is checked with the precision (finding 3)", () => {
    const seen: unknown[] = [];
    const o = {
      x: '0',
      [acceptsValue](_p: string, v: unknown) {
        seen.push(v);
        if (/\.\d{3,}/.test(String(v))) throw new Error('two decimals at most');
      },
    };
    const p = createProgram();
    p.place(
      fromTo(o, { x: '0' }, { x: '+=0.33333', duration: 1, precision: 2 }),
      { at: 0 }
    );
    expect(seen).toContain('0.33');
    p.write(1);
    expect(o.x).toBe('0.33');
    bindError(
      () =>
        createProgram().place(
          fromTo({ ...o, x: '0' }, { x: '0' }, { x: '+=0.33333' }),
          { at: 0 }
        ),
      /x: "0\.3333" is refused: two decimals at most/
    );
  });

  test('a number end is checked as written, the cache keyed by precision (finding 4)', () => {
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        p !== 'z-index' || /^-?\d+$|^auto$/.test(v),
    });
    const a = el('position: relative');
    const p = createProgram();
    p.place(set(a, { zIndex: 1 / 3, precision: 0 }), { at: 0 });
    p.write(0);
    expect(a.style.zIndex).toBe('0');
    // One bind: the first end's check must not answer for the second,
    // which is written 0.3333.
    bindError(
      () =>
        createProgram().place(
          timeline()
            .add(set(el('position: relative'), { zIndex: 1 / 3, precision: 0 }))
            .add(set(el('position: relative'), { zIndex: 1 / 3 })),
          { at: 0 }
        ),
      /zIndex: the page does not accept 0\.3333$/
    );
  });
  /** An object whose value check refuses a string with more than two decimals. */
  const twoDecimals = (x: string) => {
    const seen: unknown[] = [];
    const o = {
      x,
      [acceptsValue](_p: string, v: unknown) {
        seen.push(v);
        if (typeof v === 'string' && /\.\d{3,}/.test(v))
          throw new Error('two decimals at most');
      },
    };
    return { o, seen };
  };

  test("an object's relative end over a capture is checked with the precision (finding 5)", () => {
    const { o, seen } = twoDecimals('0');
    const p = createProgram();
    p.place(to(o, { x: '+=0.33333', duration: 1, ...lin, precision: 2 }), {
      at: 0,
    });
    p.write(1);
    expect(seen).toContain('0.33');
    expect(o.x).toBe('0.33');
  });

  test("an object's keyword stand-in is checked with the precision (finding 5)", () => {
    const { o, seen } = twoDecimals('auto');
    const p = createProgram();
    p.place(
      to(o, {
        x: { to: '1', captured: { auto: 1 / 3 } },
        duration: 100,
        ...lin,
        precision: 2,
      }),
      { at: 0 }
    );
    expect(seen).toContain('0.33');
    p.write(0);
    expect(o.x).toBe('0.33');
  });
});
