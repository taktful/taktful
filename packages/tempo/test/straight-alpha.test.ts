import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createProgram,
  formatValue,
  fromTo,
  set,
  timeline,
  to,
  type Value,
} from '../src/index.ts';
import { mixOklab, mixSrgb, parseColor, rgbToOklab } from '../src/color.ts';
import { morph } from '../src/morph.ts';
import { exportFrames, live } from './support/live.ts';

// Straight alpha (issue 1, item 106): `alpha: 'straight'` interpolates a
// colour's coordinates and its alpha each on their own.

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

function sampled(
  p: ReturnType<typeof createProgram>,
  T: number,
  t: object,
  ch: string
): string {
  const v = p.sample(T).get(t)?.get(ch);
  return v === undefined
    ? 'missing'
    : typeof v === 'string'
      ? v
      : formatValue(v as Value);
}

/** A number as tempo writes it by default: 4 decimals. */
function round(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(r === 0 ? 0 : r);
}

/** A tween of `prop` from `from` to `to` with these options, sampled at `at` of 100. */
function mid(
  from: string,
  to: string,
  options: object,
  at = 50,
  prop = '--c'
): string {
  const a = el();
  const p = createProgram();
  p.place(
    fromTo(
      a,
      { [prop]: from },
      { [prop]: { to, ...options }, duration: 100, ...lin }
    ),
    { at: 0 }
  );
  return sampled(p, at, a, prop);
}

const srgb = { space: 'srgb', alpha: 'straight' } as const;

const oklabOf = (L: number, A: number, B: number, alpha: number) =>
  `oklab(${round(L)} ${round(A)} ${round(B)}${alpha === 1 ? '' : ` / ${round(alpha)}`})`;

/** Two colours' straight OKLab mix at p, as tempo writes it. */
function straightOklab(x: string, y: string, p: number): string {
  const a = rgbToOklab(parseColor(x)!);
  const b = rgbToOklab(parseColor(y)!);
  const l = (u: number, v: number) => u + (v - u) * p;
  return oklabOf(l(a.L, b.L), l(a.a, b.a), l(a.b, b.b), l(a.alpha, b.alpha));
}

describe('the mixes', () => {
  test('straight sRGB and OKLab interpolate every channel and the alpha', () => {
    const x = parseColor('rgba(255, 0, 0, 0.2)')!;
    const y = parseColor('rgba(0, 0, 255, 0.8)')!;
    const s = mixSrgb(x, y, 0.25, true);
    expect([s.r, s.g, s.b]).toEqual([0.75, 0, 0.25]);
    expect(s.alpha).toBeCloseTo(0.35, 12);
    const a = rgbToOklab(x);
    const b = rgbToOklab(y);
    const m = mixOklab(x, y, 0.25, true);
    expect(m.L).toBeCloseTo(a.L + (b.L - a.L) * 0.25, 12);
    expect(m.a).toBeCloseTo(a.a + (b.a - a.a) * 0.25, 12);
    expect(m.b).toBeCloseTo(a.b + (b.b - a.b) * 0.25, 12);
    expect(m.alpha).toBeCloseTo(0.35, 12);
    // Premultiplied by default.
    expect(mixSrgb(x, y, 0.25)).toEqual(mixSrgb(x, y, 0.25, false));
    expect(mixSrgb(x, y, 0.25).r).toBeCloseTo(0.15 / 0.35, 12);
  });
});

describe("alpha: 'straight' on a track (issue 1, item 106)", () => {
  test('a transparent white end keeps its white: GSAP mix in sRGB', () => {
    expect(mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', srgb)).toBe(
      'rgb(231.5 231.5 231.5 / 0.5)'
    );
    // Premultiplied, the end's colour has no weight.
    expect(
      mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', { space: 'srgb' })
    ).toBe('rgb(208 208 208 / 0.5)');
    expect(
      mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', {
        space: 'srgb',
        alpha: 'premultiplied',
      })
    ).toBe('rgb(208 208 208 / 0.5)');
  });

  test('a transparent black end darkens on the way', () => {
    expect(mid('rgb(208, 208, 208)', 'rgba(0, 0, 0, 0)', srgb)).toBe(
      'rgb(104 104 104 / 0.5)'
    );
    // CSS reads transparent as black at 0.
    expect(mid('rgb(208, 208, 208)', 'transparent', srgb)).toBe(
      'rgb(104 104 104 / 0.5)'
    );
  });

  test('two fully transparent ends interpolate their hidden colours', () => {
    expect(mid('rgba(255, 0, 0, 0)', 'rgba(0, 0, 255, 0)', srgb)).toBe(
      'rgb(127.5 0 127.5 / 0)'
    );
    expect(
      mid('rgba(255, 0, 0, 0)', 'rgba(0, 0, 255, 0)', { space: 'srgb' })
    ).toBe('rgb(0 0 0 / 0)');
  });

  test('unequal translucent alphas: each channel on its own', () => {
    expect(mid('rgba(255, 0, 0, 0.2)', 'rgba(0, 0, 255, 0.8)', srgb)).toBe(
      'rgb(127.5 0 127.5 / 0.5)'
    );
    expect(
      mid('rgba(255, 0, 0, 0.2)', 'rgba(0, 0, 255, 0.8)', { space: 'srgb' })
    ).toBe('rgb(51 0 204 / 0.5)');
  });

  test('opaque ends interpolate as premultiplied ones do, in both spaces', () => {
    for (const space of ['srgb', 'oklab'] as const) {
      for (const at of [30, 50, 85]) {
        expect(
          mid(
            'rgb(255 0 0)',
            'rgb(0 128 255)',
            { space, alpha: 'straight' },
            at
          )
        ).toBe(mid('rgb(255 0 0)', 'rgb(0 128 255)', { space }, at));
      }
    }
  });

  test('in OKLab, L, a, b and alpha each interpolate', () => {
    for (const [x, y] of [
      ['rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)'],
      ['rgba(255, 0, 0, 0.2)', 'rgba(0, 0, 255, 0.8)'],
      ['rgba(255, 0, 0, 0)', 'rgba(0, 0, 255, 0)'],
    ] as const) {
      expect(mid(x, y, { alpha: 'straight' }, 30)).toBe(
        straightOklab(x, y, 0.3)
      );
    }
    // Premultiplied, a transparent white end gives the start's coordinates.
    const gray = rgbToOklab(parseColor('rgb(208, 208, 208)')!);
    expect(mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', {})).toBe(
      oklabOf(gray.L, gray.a, gray.b, 0.5)
    );
  });

  test('every colour in a structured value, a gradient or a shadow', () => {
    const g = (c: string) => `linear-gradient(${c}, rgb(0, 0, 255))`;
    const straight = mid(
      g('rgb(208, 208, 208)'),
      g('rgba(255, 255, 255, 0)'),
      srgb,
      50,
      'background-image'
    );
    expect(straight).toContain('rgb(231.5 231.5 231.5 / 0.5)');
    const pre = mid(
      g('rgb(208, 208, 208)'),
      g('rgba(255, 255, 255, 0)'),
      { space: 'srgb' },
      50,
      'background-image'
    );
    expect(pre).toContain('rgb(208 208 208 / 0.5)');
    expect(pre).not.toContain('231.5');
    const s = (c: string) => `0px 0px 4px ${c}`;
    const shadow = mid(
      s('rgba(255, 0, 0, 0.2)'),
      s('rgba(0, 0, 255, 0.8)'),
      srgb,
      50,
      'box-shadow'
    );
    expect(shadow).toContain('rgb(127.5 0 127.5 / 0.5)');
    // In OKLab too.
    const ok = mid(
      g('rgba(255, 0, 0, 0)'),
      g('rgba(0, 0, 255, 0)'),
      { alpha: 'straight' },
      30,
      'background-image'
    );
    expect(ok).toContain(
      straightOklab('rgba(255, 0, 0, 0)', 'rgba(0, 0, 255, 0)', 0.3)
    );
  });

  test('a captured start mixes by the mode of the track that captures it', () => {
    for (const [alpha, want] of [
      ['straight', 'rgb(231.5 231.5 231.5 / 0.5)'],
      ['premultiplied', 'rgb(208 208 208 / 0.5)'],
    ] as const) {
      const a = el('<div style="--c: rgb(208, 208, 208)"></div>');
      const p = createProgram();
      p.place(
        to(a, {
          '--c': { to: 'rgba(255, 255, 255, 0)', space: 'srgb', alpha },
          duration: 100,
          ...lin,
        }),
        { at: 0 }
      );
      p.write(50);
      expect(a.style.getPropertyValue('--c')).toBe(want);
      // Captured from a set below it, in an earlier placement.
      const b = el();
      const q = createProgram();
      q.place(set(b, { '--c': 'rgb(208, 208, 208)' }), { at: 0 });
      q.place(
        to(b, {
          '--c': { to: 'rgba(255, 255, 255, 0)', space: 'srgb', alpha },
          duration: 100,
          ...lin,
        }),
        { at: 100 }
      );
      q.write(150);
      expect(b.style.getPropertyValue('--c')).toBe(want);
    }
  });

  test("the page checks a straight track's values between its ends though a premultiplied one with the same ends passed", () => {
    // One bind checks a CSS track's ends once for every target with the
    // same ends and options (BindContext.passed): the alpha mode is one of
    // the options, so the straight track is probed too.
    // happy-dom gives a new CSS object on each read, so the global is
    // stubbed whole.
    const css = globalThis.CSS as unknown as {
      supports: (p: string, v: string) => boolean;
    };
    const asked: string[] = [];
    vi.stubGlobal('CSS', {
      supports: (prop: string, value: string) => {
        asked.push(`${prop}: ${value}`);
        return css.supports(prop, value);
      },
    });
    try {
      const a = el();
      const b = el();
      const track = (t: HTMLElement, alpha: 'premultiplied' | 'straight') =>
        fromTo(
          t,
          { color: 'rgb(208, 208, 208)' },
          {
            color: { to: 'rgba(255, 255, 255, 0)', space: 'srgb', alpha },
            duration: 100,
            ...lin,
          }
        );
      createProgram().place(
        timeline()
          .add(track(a, 'premultiplied'), 0)
          .add(track(b, 'straight'), 0),
        { at: 0 }
      );
      expect(asked).toContain('color: rgb(208 208 208 / 0.5)');
      expect(asked).toContain('color: rgb(231.5 231.5 231.5 / 0.5)');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('an unknown alpha is a build error, and a morph refuses alpha', () => {
    expect(() =>
      to(el(), { color: { to: 'red', alpha: 'linear' as never } })
    ).toThrow(
      /^to color: unknown alpha "linear"; give 'premultiplied' or 'straight'$/
    );
    expect(() =>
      to(el(), {
        d: { to: 'M0 0 L10 0', morph: morph(), alpha: 'straight' },
      })
    ).toThrow(
      /^to d: morph with alpha; alpha mixes colours, a morph has none$/
    );
  });
});

describe("channels: 'whole' (issue 1, item 128)", () => {
  const whole = { ...srgb, channels: 'whole' } as const;

  test('writes the red, green and blue of a mixed sRGB colour whole, rounded as written with the precision, and the alpha as before', () => {
    // 231.5 rounds up, as Chrome 115 rounds it when it parses it.
    expect(mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', whole)).toBe(
      'rgb(232 232 232 / 0.5)'
    );
    // The alpha keeps its decimals.
    expect(mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', whole, 30)).toBe(
      'rgb(222 222 222 / 0.7)'
    );
    expect(mid('rgba(255, 0, 0, 0.2)', 'rgba(0, 0, 255, 0.8)', whole, 25)).toBe(
      'rgb(191 0 64 / 0.35)'
    );
    // Premultiplied, as `space: 'srgb'` alone mixes.
    const pre = { space: 'srgb', channels: 'whole' } as const;
    expect(mid('rgba(255, 0, 0, 0.2)', 'rgba(0, 0, 255, 0.8)', pre, 25)).toBe(
      'rgb(109 0 146 / 0.35)'
    );
    expect(
      mid('rgba(255, 0, 0, 0.2)', 'rgba(0, 0, 255, 0.8)', { space: 'srgb' }, 25)
    ).toBe('rgb(109.2857 0 145.7143 / 0.35)');
    // Opaque: no alpha.
    expect(mid('rgb(0, 0, 0)', 'rgb(255, 255, 255)', pre, 50)).toBe(
      'rgb(128 128 128)'
    );
    // Inside a structured value; and with precision 1 the alpha keeps one
    // decimal, the channels rounded from one (191.3 and 63.8).
    const g = (c: string) => `linear-gradient(${c}, ${c})`;
    expect(
      mid(
        g('rgb(208, 208, 208)'),
        g('rgba(255, 255, 255, 0)'),
        whole,
        50,
        'background-image'
      )
    ).toBe('linear-gradient(rgb(232 232 232 / 0.5),rgb(232 232 232 / 0.5))');
    expect(
      mid(
        'rgba(255, 0, 0, 0.2)',
        'rgba(0, 0, 255, 0.8)',
        { ...whole, precision: 1 },
        25
      )
    ).toBe('rgb(191 0 64 / 0.4)');
    // The ends are written as authored.
    expect(mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', whole, 0)).toBe(
      'rgb(208, 208, 208)'
    );
  });

  test("by default the channels keep their decimals; channels: 'whole' needs space: 'srgb', and an unknown value or a morph is a build error", () => {
    expect(
      mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', {
        ...srgb,
        channels: 'fractional',
      })
    ).toBe('rgb(231.5 231.5 231.5 / 0.5)');
    expect(() => to(el(), { color: { to: 'red', channels: 'whole' } })).toThrow(
      /^to color: channels: 'whole' needs space: 'srgb'; a colour mixed in OKLab is written as oklab\(\), which has no sRGB channels$/
    );
    expect(() =>
      to(el(), {
        color: { to: 'red', space: 'srgb', channels: 'round' as never },
      })
    ).toThrow(
      /^to color: unknown channels "round"; give 'fractional', 'whole' or '8-bit'$/
    );
    expect(() =>
      to(el(), {
        d: { to: 'M0 0 L10 0', morph: morph(), channels: 'fractional' },
      })
    ).toThrow(
      /^to d: morph with channels; channels writes mixed colours, a morph has none$/
    );
  });

  test('the page is asked about the values as written whole', () => {
    const css = globalThis.CSS as unknown as {
      supports: (p: string, v: string) => boolean;
    };
    const asked: string[] = [];
    vi.stubGlobal('CSS', {
      supports: (prop: string, value: string) => {
        asked.push(`${prop}: ${value}`);
        return css.supports(prop, value);
      },
    });
    try {
      createProgram().place(
        fromTo(
          el(),
          { color: 'rgb(208, 208, 208)' },
          {
            color: { to: 'rgba(255, 255, 255, 0)', ...whole },
            duration: 100,
            ...lin,
          }
        ),
        { at: 0 }
      );
      expect(asked).toContain('color: rgb(232 232 232 / 0.5)');
      expect(asked.join('\n')).not.toContain('231.5');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("channels: '8-bit' (issue 1, item 153)", () => {
  const eight = { ...srgb, channels: '8-bit' } as const;
  /** The alpha a written colour gives, or 1 without one. */
  const alphaOf = (text: string) =>
    Number(/\/ ([\d.]+)\)/.exec(text)?.[1] ?? 1);

  test('writes the red, green and blue whole, as whole does, and the alpha as a whole number of 255ths, rounded as written with the precision, with 6 decimals', () => {
    // 0.9 is 229.5 255ths: 230, as Chrome 115 rounds it.
    expect(mid('rgba(232, 232, 232, 0.8)', 'rgb(232, 232, 232)', eight)).toBe(
      'rgb(232 232 232 / 0.901961)'
    );
    expect(mid('rgb(208, 208, 208)', 'rgba(255, 255, 255, 0)', eight)).toBe(
      'rgb(232 232 232 / 0.501961)'
    );
    // 0.2 is 51 255ths exactly.
    expect(
      mid('rgba(232, 232, 232, 0)', 'rgba(232, 232, 232, 0.4)', eight)
    ).toBe('rgb(232 232 232 / 0.2)');
    // 0.3 is 76.5 255ths: 77, half up, as Chrome 115 rounds it (not to even).
    expect(
      mid('rgba(232, 232, 232, 0.2)', 'rgba(232, 232, 232, 0.4)', eight)
    ).toBe('rgb(232 232 232 / 0.301961)');
    // A 255th of 1 is opaque, of 0 transparent.
    expect(mid('rgba(232, 232, 232, 0.998)', 'rgb(232, 232, 232)', eight)).toBe(
      'rgb(232 232 232)'
    );
    expect(
      mid('rgba(232, 232, 232, 0)', 'rgba(232, 232, 232, 0.002)', eight)
    ).toBe('rgb(232 232 232 / 0)');
    // Premultiplied, as space: 'srgb' alone mixes.
    expect(
      mid(
        'rgba(255, 0, 0, 0.2)',
        'rgba(0, 0, 255, 0.8)',
        {
          space: 'srgb',
          channels: '8-bit',
        },
        25
      )
    ).toBe('rgb(109 0 146 / 0.34902)');
    // With precision 1, rounded from the alpha as written with one
    // decimal (0.35 as 0.4, 102 255ths; 0.86 as 0.9, 230 255ths), still
    // with 6 decimals.
    expect(
      mid(
        'rgba(255, 0, 0, 0.2)',
        'rgba(0, 0, 255, 0.8)',
        { ...eight, precision: 1 },
        25
      )
    ).toBe('rgb(191 0 64 / 0.4)');
    expect(
      mid(
        'rgba(232, 232, 232, 0.8)',
        'rgb(232, 232, 232)',
        { ...eight, precision: 1 },
        30
      )
    ).toBe('rgb(232 232 232 / 0.901961)');
    // Inside a structured value.
    const g = (c: string) => `linear-gradient(${c}, ${c})`;
    expect(
      mid(
        g('rgba(232, 232, 232, 0.8)'),
        g('rgb(232, 232, 232)'),
        eight,
        50,
        'background-image'
      )
    ).toBe(
      'linear-gradient(rgb(232 232 232 / 0.901961),rgb(232 232 232 / 0.901961))'
    );
    // The ends are written as authored.
    expect(
      mid('rgba(232, 232, 232, 0.8)', 'rgb(232, 232, 232)', eight, 0)
    ).toBe('rgba(232, 232, 232, 0.8)');
  });

  test('every alpha is written as the 255th Chrome 115 reads from the alpha written with the precision, and reads back as that 255th', () => {
    // One tween each, sampled at every 1000th of the fade: building a
    // program per sample took about 3 s here (issue 1, item 190).
    const fade = (options: object) => {
      const a = el();
      const p = createProgram();
      p.place(
        fromTo(
          a,
          { '--c': 'rgba(232, 232, 232, 0)' },
          {
            '--c': { to: 'rgb(232, 232, 232)', ...options },
            duration: 100,
            ...lin,
          }
        ),
        { at: 0 }
      );
      return (at: number) => alphaOf(sampled(p, at, a, '--c'));
    };
    const inEight = fade(eight);
    const inSrgb = fade(srgb);
    for (let i = 0; i <= 1000; i++) {
      const at = i / 10;
      const written = inEight(at);
      // As today's string has it, with 4 decimals.
      const today = inSrgb(at);
      const step = Math.round(today * 255);
      expect(written, `at ${at}`).toBe(Number((step / 255).toFixed(6)));
      expect(Math.round(written * 255), `at ${at}`).toBe(step);
      expect(Math.abs(written * 255 - step), `at ${at}`).toBeLessThan(0.001);
    }
  });

  test("needs space: 'srgb', and the page is asked about the values as written", () => {
    expect(() => to(el(), { color: { to: 'red', channels: '8-bit' } })).toThrow(
      /^to color: channels: '8-bit' needs space: 'srgb'; a colour mixed in OKLab is written as oklab\(\), which has no sRGB channels$/
    );
    const css = globalThis.CSS as unknown as {
      supports: (p: string, v: string) => boolean;
    };
    const asked: string[] = [];
    vi.stubGlobal('CSS', {
      supports: (prop: string, value: string) => {
        asked.push(`${prop}: ${value}`);
        return css.supports(prop, value);
      },
    });
    try {
      createProgram().place(
        fromTo(
          el(),
          { color: 'rgb(208, 208, 208)' },
          {
            color: { to: 'rgba(255, 255, 255, 0)', ...eight },
            duration: 100,
            ...lin,
          }
        ),
        { at: 0 }
      );
      expect(asked).toContain('color: rgb(232 232 232 / 0.501961)');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("live equals export with alpha: 'straight' (§6.4)", () => {
  test('a straight fade, a captured one above it, and a release', () => {
    const a = el(
      '<div style="background-color: rgb(208, 208, 208); --c: rgba(255, 0, 0, 0.2)"></div>'
    );
    const load = () =>
      a.setAttribute(
        'style',
        'background-color: rgb(208, 208, 208); --c: rgba(255, 0, 0, 0.2)'
      );
    const run = live(() => [a]);
    const { clock, player } = run;
    clock.advance(16);
    clock.tick();
    const fade = player.play(
      fromTo(
        a,
        { backgroundColor: 'rgb(208, 208, 208)' },
        {
          backgroundColor: {
            to: 'rgba(255, 255, 255, 0)',
            space: 'srgb',
            alpha: 'straight',
          },
          '--c': { to: 'rgba(0, 0, 255, 0.8)', alpha: 'straight' },
          duration: 300,
          ...lin,
        }
      )
    );
    for (let t = 33; t < 200; t += 13 + (t % 5)) {
      clock.advance(t);
      clock.tick();
    }
    // Captured mid-fade, mixed straight to a transparent end.
    player.play(
      to(a, {
        backgroundColor: {
          to: 'rgba(0, 0, 0, 0)',
          space: 'srgb',
          alpha: 'straight',
        },
        duration: 200,
        ...lin,
      })
    );
    for (let t = 200; t < 320; t += 17 + (t % 7)) {
      clock.advance(t);
      clock.tick();
    }
    fade.release();
    for (let t = 320; t < 600; t += 19 + (t % 3)) {
      clock.advance(t);
      clock.tick();
    }
    const states = new Set(run.frames.map((f) => f.state));
    expect(states.size).toBeGreaterThan(10);
    expect([...states].some((s) => /\d\.\d/.test(s))).toBe(true);
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected, actual } = exportFrames(run, load, () => [a], order);
      expect(actual).toEqual(expected);
    }
  });
});
