import { describe, expect, test } from 'vitest';
import { cpuClock, cpuMs, leastMs } from './support/cpu-clock.ts';
import {
  addValue,
  arcFlagsWhose,
  clampNegative,
  compatible,
  finiteValue,
  formatInCalc,
  formatValue,
  interpolate,
  mappedValue,
  neutral,
  numberOf,
  offsetValue,
  parseString,
  parseValue,
  pathCommandsDiffer,
  tokenize,
  withoutText,
  type Token,
  type Value,
} from '../src/values.ts';

// A value from update data (a ticker's text, a scoreboard's string) is
// parsed at bind, so a long or hostile string must not stall a graphic.
// `parseString` used to take quadratic time on a long run of digits that
// failed to end a number (`\d+\.?\d*` splits a run n ways), in
// `parseUnitNumber`, `parseCalcSum` and parseColor's arguments, and on
// nested colour functions (one scan to the `)` and one parseColor try for
// each `rgb(`).

/**
 * How many times a SLOW row's bound a parse may take where it is timed by
 * wall time (`within`), which counts the time a parse waits for the CPU. With
 * six busy and five allocating loops and vitest on one CPU, `rgb(` 50,000
 * times read 569 and 599 ms at best on wall time against its 500 ms bound, and
 * passed on the CPU clock (Sol); single parses of it there took 13 to 45
 * times their CPU time, up to 1.7 s inside vitest. Eight times leaves room
 * for that, and each row with its pattern undone still takes 2.4 to 12 times
 * its wall bound (9.6 s for `rgb(` 50,000 times and `)` against 4 s), and
 * also fails a scaling row, which does not depend on the clock's bound.
 * Contention past that can still fail a row on wall time, which only
 * runtimes without `process.threadCpuUsage` use.
 */
const WALL = 8;
const within = (bound: number) => (cpuClock ? bound : WALL * bound);

/**
 * The least time of up to five parses of `make(n)`, stopping at one under
 * `within(bound)`, or after two over 10 × `bound` (a regression, so a red run
 * stays short; one over it can be a pause on a shared machine). The stops
 * are at the row's own `bound` on both clocks: on wall time 10 ×
 * `within(bound)` is 40 s for the 500 ms rows, and with the nested-colour
 * guard undone their 9.6–20 s parses would be tried five times. Even so,
 * the slower of them fails in 41 s on wall time, as its quarter passes the
 * wider bound, where it fails in 2.7 s on the CPU clock. On the CPU clock it
 * also stops after one parse over 2 s, which no pause explains beside
 * parses of 1–60 ms (Sol: with the guard undone, a quarter can pass
 * and a full parse take 11 s, and a second try doubled that; for the 500 ms
 * rows, parses of 2–5 s were not over 10 × `bound` and were tried five
 * times); on wall time a wait for the CPU can last 2 s. First a parse of
 * `make(n / 4)`, which compiles the code the value takes: if that and a
 * second try both take over `within(bound)`, the lesser is returned, as a
 * quadratic regression takes a sixteenth of its time there (0.1–1.6 s for
 * these rows), not the 2–19 s of a full parse. Timed by `cpuMs`, as a parse
 * can wait for the CPU far longer than it takes.
 */
function parseTime(
  make: (n: number) => string,
  n: number,
  bound: number
): number {
  const limit = within(bound);
  const part = make(Math.round(n / 4));
  let quarter = Infinity;
  for (let round = 0; round < 2 && quarter > limit; round++) {
    const t0 = cpuMs();
    parseString(part);
    quarter = Math.min(quarter, cpuMs() - t0);
  }
  if (quarter > limit) return quarter;
  const s = make(n);
  let best = Infinity;
  let over = 0;
  for (let round = 0; round < 5 && best >= limit; round++) {
    const t0 = cpuMs();
    parseString(s);
    const ms = cpuMs() - t0;
    best = Math.min(best, ms);
    if (cpuClock && ms > 2000) break;
    if (ms > 10 * bound && ++over === 2) break;
  }
  return best;
}

/**
 * The shortest round `growth` counts. The CPU clock advances at the
 * scheduler's ticks, 1 ms at Linux's HZ=1000 and 4 ms at HZ=250, so its rounds
 * are at least 20 ms, chosen for Linux: a 4 ms tick is at most a fifth of one
 * (Opus: with rounds of 5 ms on an emulated 4 ms clock, ratios went in steps
 * of 4 and read 35.3 once on correct code). Windows' thread times step in
 * 15.6 ms, about four fifths of a round, so there rounds stay coarse (Opus,
 * emulated: ratios in steps of 4, `rgb( repeated` 16.0 against about 10, still
 * under 30). Wall time has a microsecond's grain, and 5 ms is enough.
 */
const FLOOR = cpuClock ? 20 : 5;

/**
 * How many times as long a parse of `long` takes as a parse of `short`.
 * Each round times a run of calls on each, back to back and in turn
 * first, so the two are timed under much the same load: timing all of
 * one's rounds and then all of the other's let a stretch of load fall on
 * one only (one tenfold value read 36.5 against 30 beside another test
 * file). A run has enough calls to take at least
 * `FLOOR` ms, so the clock's grain is small beside it. A shorter one
 * doubles its calls and starts the rounds again: a first run can take
 * longer than its calls, compiling or collecting garbage (on a loaded
 * machine one read 5 ms for calls that took 0.3), and later runs of too
 * few calls read as no time at all. The ratio is of the least time a
 * call took on each in six rounds, or fewer: it stops once at least two
 * rounds are in, `long`'s best run is over 250 ms, and the ratio is over
 * `limit`, which a pause does not explain beside runs of `FLOOR` ms to
 * tens of ms, so a regression is not parsed again and fails in seconds
 * (Sol: with the nested-colour guard undone, the longer parse was
 * repeated for over a minute). The best of two, not one round: the first
 * parse of a new long string can take five times as long, and more on a
 * loaded machine (Opus).
 */
function growth(short: string, long: string, limit: number): number {
  const run = (s: string, k: number) => {
    const t0 = cpuMs();
    for (let i = 0; i < k; i++) parseString(s);
    return cpuMs() - t0;
  };
  const k = [1, 1];
  const best = [Infinity, Infinity];
  for (let round = 0; round < 6;) {
    const ms = [0, 0];
    for (const j of round % 2 ? [1, 0] : [0, 1])
      ms[j] = run(j ? long : short, k[j]!);
    if (ms[0]! < FLOOR || ms[1]! < FLOOR) {
      for (const j of [0, 1]) if (ms[j]! < FLOOR) k[j]! *= 2;
      best.fill(Infinity);
      round = 0;
      continue;
    }
    for (const j of [0, 1]) best[j] = Math.min(best[j]!, ms[j]! / k[j]!);
    round++;
    const ratio = best[1]! / best[0]!;
    if (round >= 2 && best[1]! * k[1]! > 250 && ratio > limit) break;
  }
  return best[1]! / best[0]!;
}

const digits = (n: number) => '1'.repeat(n);

/**
 * Values that took seconds, each with what it took before the fix, made
 * from a count, and the bound it must now parse under on the CPU clock: 50 ms,
 * or 500 ms for the three that do 27–58 ms of linear work on an idle machine
 * and up to twice that under load (Fable), still a twentieth of what they
 * took. On wall time it is `WALL` times that.
 */
const SLOW: readonly (readonly [
  string,
  (n: number) => string,
  number,
  number?,
])[] = [
  // 4.9 s.
  ['32,000 digits and !', (n) => digits(n) + '!', 32_000],
  // 1.9 s.
  ['20,000 digits then 0px', (n) => digits(n) + ' 0px', 20_000],
  // A word now reads its digits and escapes (word glue review); never slow,
  // here so it stays one pass.
  ['a name with 32,000 digits and !', (n) => 'a' + digits(n) + '!', 32_000],
  ['a name with 20,000 hex escapes', (n) => 'a' + '\\31 '.repeat(n), 20_000],
  // 9.7 s: nested colour functions, no `)`.
  ['rgb( 50,000 times', (n) => 'rgb('.repeat(n), 50_000, 500],
  // About 19 s, from 4,001 characters in 11 ms and 16,001 in 122.
  ['rgb( 50,000 times and )', (n) => 'rgb('.repeat(n) + ')', 50_000, 500],
  // About 12 s, from 24,001 characters in 0.8 s.
  ['rgb(1 20,000 times and )', (n) => 'rgb(1 '.repeat(n) + ')', 20_000, 500],
  // Each of these about 6 s, from 1,010 characters in 8 ms and 4,010 in
  // 125: parseColor's number and hue, a calc() term, and a colour function
  // inside a structured value.
  ['rgb() with 20,000 digits', (n) => `rgb(${digits(n)}! 0 0)`, 20_000],
  ['hsl() hue with 20,000 digits', (n) => `hsl(${digits(n)}! 50% 50%)`, 20_000],
  [
    'color() with 20,000 digits',
    (n) => `color(srgb ${digits(n)}! 0 0)`,
    20_000,
  ],
  ['calc() with 20,000 digits', (n) => `calc(${digits(n)}!px + 1px)`, 20_000],
  // Each path() followed by a comment left open scanned to the value's end
  // for its `*/`, twice (moot round 3, Sol, Fable): path(/*) 8,000 times,
  // 64,000 characters, took 1.1 s (2.3 s to say why paths differ), and
  // path("a"/*) and path(evenodd/*) 0.7 and 0.6 s at as many characters.
  ['path(/*) 8,000 times', (n) => 'path(/*)'.repeat(n), 8_000],
  // Valid clip-path in Chromium 158 and Chrome 115 (Sol): 0.5 s.
  [
    'path(/*) 8,000 times, then */"M0 0")',
    (n) => 'path(/*)'.repeat(n) + '*/"M0 0")',
    8_000,
  ],
  ['path("a"/*) 5,800 times', (n) => 'path("a"/*)'.repeat(n), 5_800],
  ['path(evenodd/*) 4,300 times', (n) => 'path(evenodd/*)'.repeat(n), 4_300],
  // A guard (moot round 4): white space beside each comment is read into
  // its token, and the value's end is scanned for one left open.
  [
    '1 /**/  10,000 times, then white space',
    (n) => '1 /**/ '.repeat(n) + ' ',
    10_000,
  ],
  // Guards (moot round 7): a colour function with a comment in it is one
  // token, found by one scan that knows strings and comments. 6b7cc31's
  // scan for a commented colour's ) took 2.1 s for the first and 8.9 s for
  // the second (Fable).
  ['rgb("/*")  20,000 times', (n) => 'rgb("/*") '.repeat(n), 20_000, 500],
  ['rgb("*/ /*")  20,000 times', (n) => 'rgb("*/ /*") '.repeat(n), 20_000, 500],
  [
    'rgb(/**/1 2 3)  20,000 times',
    (n) => 'rgb(/**/1 2 3) '.repeat(n),
    20_000,
    500,
  ],
  ['rgb(/*(*/ 20,000 times', (n) => 'rgb(/*(*/'.repeat(n), 20_000],
  [
    'a word and rgb() with 20,000 digits',
    (n) => `x rgb(${digits(n)}! 0 0)`,
    20_000,
  ],
];

/**
 * Vitest's default 5 s is too short for these tests on a loaded machine: a
 * scaling row does about 0.35 s of CPU work, but took 5.7 s of wall time with
 * eleven busy processes (Opus), and Sol's pinned runs timed out on correct
 * code. Under heavier load the slowest correct scaling row took 21.2 s, so
 * the limit is 60 s, not 30 (Opus). A failing run stops early (`parseTime`,
 * `growth`), so the longer limit does not lengthen a red run.
 */
const TIMEOUT = 60_000;

describe('long values parse in linear time', () => {
  // The bound is in the name: vitest's `%` formats have no `%3$i`.
  test.each(
    SLOW.map(
      ([name, make, n, bound = 50]) =>
        [
          `${name}: under ${within(bound)} ms of ${cpuClock ? 'CPU' : 'wall'} time`,
          make,
          n,
          bound,
        ] as const
    )
  )(
    '%s',
    (_, make, n, bound) => {
      expect(parseTime(make, n, bound)).toBeLessThan(within(bound));
    },
    TIMEOUT
  );

  // Each from a length n to 10n. Before the fix the ratio was about 100, and
  // for `rgb(` alone, whose quadratic part was a fast `indexOf`, about 50 to
  // 65 from 16,000 (32 to 35 from 8,000, too near 30); now it is about 11.
  // `rgb(1 ` starts at 500 (3,001 characters): without the nested-colour
  // guard 5,000 of them take about 2 s, and 30,000 a minute. The digit rows
  // start at 1,000: with the old digit patterns 30,000 digits took 4–13 s a
  // parse, 10,000 a ninth.
  test.each([
    ['digits and !', 1_000, (n: number) => digits(n) + '!'],
    ['rgb( repeated', 16_000, (n: number) => 'rgb('.repeat(n)],
    ['rgb(1 repeated and )', 500, (n: number) => 'rgb(1 '.repeat(n) + ')'],
    ['rgb() with digits', 1_000, (n: number) => `rgb(${digits(n)}! 0 0)`],
    // Path data is read by the grammar once, and given as its segments.
    ['path data', 2_000, (n: number) => 'M0 0' + 'L1-1'.repeat(n)],
    ['path() strings', 1_000, (n: number) => 'path("M0 0L1 1") '.repeat(n)],
  ])(
    '%s: 10 times as long takes under 30 times as long',
    (_, n, make) => {
      expect(growth(make(n), make(10 * n), 30)).toBeLessThan(30);
    },
    TIMEOUT
  );

  // Writing, not parsing (moot round 5; Opus, Fable, Sol, Astra): the `/ *`
  // rule read the text written so far for the backslashes before each `/`,
  // and V8 flattened it on each read, so `1/ *` 40,000 times took 1.7 s to
  // write half way (20 ms on main), and in calc() form 2.8 s at 25,600.
  // The value is parsed and mixed first; only the write is timed, the
  // least of up to five, stopping at one under the bound or one over 2 s.
  test.each([
    ['formatValue', 40_000, formatValue],
    ['formatInCalc', 25_600, formatInCalc],
  ] as const)(
    `%s of 1/ * %i times, half way: under ${within(250)} ms`,
    (_, n, write) => {
      const s = '1/ *'.repeat(n);
      const v = interpolate(parseString(s), parseString(s), 0.5);
      let best = Infinity;
      for (let round = 0; round < 5 && best >= within(250); round++) {
        const t0 = cpuMs();
        write(v);
        const ms = cpuMs() - t0;
        best = Math.min(best, ms);
        if (ms > 2000) break;
      }
      expect(best).toBeLessThan(within(250));
    },
    TIMEOUT
  );
});

const shown = (tokens: readonly Token[]) =>
  tokens.map((t) =>
    t.k === 'str' ? t.s : t.k === 'num' ? `${t.n}${t.unit}` : `[${t.text}]`
  );

describe('tokens are as before', () => {
  test('a long run of digits ends a number where the digits end', () => {
    const v = parseString(digits(20) + '!');
    expect(v.type).toBe('struct');
    expect(v.type === 'struct' && shown(v.tokens)).toEqual([
      String(Number(digits(20))),
      '!',
    ]);
  });

  test('numbers keep their points, exponents and units', () => {
    // A point is part of a number only with a digit after it, as in CSS:
    // `1.e2` is 1, a `.` and the word `e2` (Astra, moot round 1).
    expect(shown(tokenize('1.5e3px 1.e2 .5E-1% 12e 1e+x'))).toEqual([
      '1500px',
      ' ',
      '1',
      '.',
      'e2',
      ' ',
      '0.05%',
      ' ',
      '12e',
      ' ',
      '1e',
      '+',
      'x',
    ]);
  });

  test('a colour function with a ( inside is not a colour, and the colour inside it is', () => {
    expect(shown(tokenize('rgb(rgb(1 2 3) 0 0)'))).toEqual([
      'rgb',
      '(',
      '[rgb(1 2 3)]',
      ' ',
      '0',
      ' ',
      '0',
      ')',
    ]);
    expect(shown(tokenize('rgb(1 2 (3)) red'))).toEqual([
      'rgb',
      '(',
      '1',
      ' ',
      '2',
      '(',
      '3',
      ')',
      ')',
      ' ',
      '[red]',
    ]);
  });

  test('colour functions side by side, and one left open', () => {
    expect(shown(tokenize('rgb(1 2 3)rgb(4 5 6)'))).toEqual([
      '[rgb(1 2 3)]',
      '[rgb(4 5 6)]',
    ]);
    expect(shown(tokenize('hsl(1 2% 3%) rgb(1 2'))).toEqual([
      '[hsl(1 2% 3%)]',
      ' ',
      'rgb',
      '(',
      '1',
      ' ',
      '2',
    ]);
  });
});

describe('names from update data are never Object.prototype members (Fable)', () => {
  test('color() with constructor or __proto__ as its space is not a colour, and does not throw', () => {
    for (const s of [
      'color(constructor 1 2 3)',
      'color(__proto__ 1 2 3)',
      'x color(toString 1 2 3) 0px',
    ]) {
      expect(() => parseString(s)).not.toThrow();
      expect(() => tokenize(s)).not.toThrow();
      expect(parseString(s).type).not.toBe('color');
    }
  });

  test('a number with a unit named after a prototype member is not an angle', () => {
    for (const s of ['1constructor', '1toString', '1__proto__']) {
      const v = parseString(s);
      expect(v.type).not.toBe('angle');
    }
  });
});

// The written value's tokens, spaces left out: the same as the ends' when
// nothing is glued.
const shape = (s: string) =>
  tokenize(s)
    .filter((t) => !(t.k === 'str' && t.s === ' '))
    .map((t) => (t.k === 'str' ? t.s : t.k));

describe('a number and a colour side by side are written apart (§5.3.3, glued numbers review, Fable)', () => {
  const PROGRESS = [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5];
  const grey = 'oklab(0.5 0 0)';

  test.each([
    ['0 0 10px#fff', '0 0 20px#000', `0 0 15px ${grey}`],
    ['0 0 0#fff', '0 0 0#000', `0 0 0 ${grey}`],
    ['0 0 10#fff', '0 0 20#000', `0 0 15 ${grey}`],
    ['0 0 10%#fff', '0 0 20%#000', `0 0 15% ${grey}`],
    ['10px#fff 0 0', '20px#000 0 0', `15px ${grey} 0 0`],
  ])('%s → %s', (a, b, half) => {
    const va = parseString(a);
    const vb = parseString(b);
    expect(formatValue(interpolate(va, vb, 0.5))).toBe(half);
    for (const p of PROGRESS) {
      const v = interpolate(va, vb, p);
      expect(shape(formatValue(v)), `${p}`).toEqual(shape(a));
      expect(shape(formatInCalc(v)!), `calc ${p}`).toEqual(
        shape(formatInCalc(va)!)
      );
    }
  });

  test('in sRGB the colour is rgb()', () => {
    const v = interpolate(
      parseString('0 0 10px#fff'),
      parseString('0 0 20px#000'),
      0.5,
      { srgb: true }
    );
    expect(formatValue(v)).toBe('0 0 15px rgb(127.5 127.5 127.5)');
  });

  test('a number after a named or hex colour, written without its text', () => {
    for (const [s, written, inCalc] of [
      ['red.5px 0 0', 'red 0.5px 0 0', 'red calc(0.5px) 0 0'],
      ['#fff.5px 0 0', '#fff 0.5px 0 0', '#fff calc(0.5px) 0 0'],
      ['#fff+5px 0 0', '#fff 5px 0 0', '#fff calc(5px) 0 0'],
      ['0 0 2px#fff', '0 0 2px#fff', '0 0 calc(2px)#fff'],
      ['rgb(1 2 3).5px 0', 'rgb(1 2 3)0.5px 0', 'rgb(1 2 3)calc(0.5px) 0'],
    ]) {
      const v = parseString(s!);
      expect(formatValue(withoutText(v)), s).toBe(written);
      expect(formatInCalc(v), s).toBe(inCalc);
      expect(shape(written!), s).toEqual(shape(s!));
    }
  });

  test('every colour form after a number with and without a unit, and before one', () => {
    // Only a hex colour follows a number in a parsed value (`10pxred` is
    // one unit), so the rest are built.
    const struct = (...tokens: Token[]): Value => ({ type: 'struct', tokens });
    const n = (v: number, unit = ''): Token => ({ k: 'num', n: v, unit });
    const red = parseString('red');
    const c = (text: string): Token => ({
      k: 'color',
      c: red.type === 'color' ? red.c : { r: 1, g: 0, b: 0, alpha: 1 },
      text,
    });
    for (const colour of ['red', 'oklab(0.6 0.2 0.1)', 'rgb(255 0 0)']) {
      for (const unit of ['', 'px', '%', 'em']) {
        expect(formatValue(struct(n(15, unit), c(colour)))).toBe(
          `15${unit} ${colour}`
        );
        const after = formatValue(struct(c(colour), n(15, unit)));
        expect(after).toBe(
          colour.endsWith(')') ? `${colour}15${unit}` : `${colour} 15${unit}`
        );
      }
    }
    expect(formatValue(struct(n(15, 'px'), c('#f00')))).toBe('15px#f00');
    expect(formatValue(struct(c('#f00'), n(-15, 'px')))).toBe('#f00 -15px');
  });
});

describe('a word and the number after it (§5.3.3, writer glitches review, Fable)', () => {
  const PROGRESS = [0.1, 0.25, 0.5, 0.75, 0.9, -0.5, 1.5];
  // The word is written whole: no name character after it, which would
  // continue it in CSS (`inset0.7px` is the ident `inset0` and `.7px`).
  const whole = (s: string, w: string) =>
    new RegExp(`(^|[^\\w-])${w}(?![\\w\\-\\u0080-\\uffff])`).test(s);

  test.each([
    ['inset.5px 0 0', 'inset.9px 0 0', 'inset 0.7px 0 0', 'inset'],
    ['inset+5px 0', 'inset+9px 0', 'inset 7px 0', 'inset'],
    ['inset.5 0', 'inset.9 0', 'inset 0.7 0', 'inset'],
    ['0 0 inset.5px', '0 0 inset.9px', '0 0 inset 0.7px', 'inset'],
    ['café.5px', 'café.9px', 'café 0.7px', 'café'],
    ['a_.5px', 'a_.9px', 'a_ 0.7px', 'a_'],
  ])('%s → %s', (a, b, half, w) => {
    const va = parseString(a);
    const vb = parseString(b);
    expect(formatValue(interpolate(va, vb, 0.5))).toBe(half);
    for (const p of PROGRESS) {
      const v = interpolate(va, vb, p);
      expect(formatValue(v), `${p}`).toSatisfy((s: string) => whole(s, w));
      expect(formatInCalc(v), `calc ${p}`).toSatisfy((s: string) =>
        whole(s, w)
      );
    }
    expect(formatValue(withoutText(va))).toSatisfy((s: string) => whole(s, w));
    expect(formatInCalc(va)).toSatisfy((s: string) => whole(s, w));
  });

  // A name with digits in it (`col2a`, one word), and a number with a unit
  // before the next number: the mark is by the character before the
  // number, so it stays apart in both. formatInCalc no longer wraps the
  // digits of a name (it wrote `colcalc(2a)`).
  test.each([
    ['chapter2a+5', 'chapter2a+9', 'chapter2a 7', 'chapter2a'],
    ['col2a.5fr 1fr', 'col2a.9fr 1fr', 'col2a 0.7fr 1fr', 'col2a'],
    ['a1b.5px', 'a1b.9px', 'a1b 0.7px', 'a1b'],
    ['1em.5', '1em.9', '1em 0.7', '1em'],
    ['10px+5px', '10px+15px', '10px 10px', '10px'],
  ])('%s → %s', (a, b, half, w) => {
    const va = parseString(a);
    const vb = parseString(b);
    expect(formatValue(interpolate(va, vb, 0.5))).toBe(half);
    for (const p of PROGRESS) {
      const v = interpolate(va, vb, p);
      expect(formatValue(v), `${p}`).toSatisfy((s: string) => whole(s, w));
      expect(formatInCalc(v), `calc ${p}`).toSatisfy((s: string) =>
        whole(s, w)
      );
    }
    expect(formatValue(withoutText(va))).toSatisfy((s: string) => whole(s, w));
  });

  // An escape before the number: a hex escape's own space and then a
  // separating one (Fable), and an escaped space, a name character (Sol).
  // Without the second space the number would continue the ident.
  test.each([
    ['a\\31 .5px', 'a\\31 .9px', 'a\\31  0.7px', 'a\\31  '],
    ['a\\ .5s', 'a\\ .9s', 'a\\  0.7s', 'a\\  '],
  ])('%s → %s', (a, b, half, start) => {
    const va = parseString(a);
    const vb = parseString(b);
    expect(formatValue(interpolate(va, vb, 0.5))).toBe(half);
    for (const p of PROGRESS) {
      const v = interpolate(va, vb, p);
      expect(formatValue(v).startsWith(start), `${p}`).toBe(true);
    }
  });

  test('with a number that goes negative', () => {
    const v = interpolate(
      parseString('inset.5px'),
      parseString('inset.9px'),
      -2
    );
    expect(formatValue(v)).toBe('inset -0.3px');
    // clampNegative keeps the mark: not `inset0px`.
    expect(formatValue(clampNegative(v))).toBe('inset 0px');
  });

  test('an interpolated number is marked when either end is', () => {
    // In `1em+5` the 5 follows the unit by its `+`, while in `1em-5` the
    // -5 is read by its sign, which stays when it is written. Half way
    // the number is 0, written apart from `1em` (not the unit `em0`),
    // from either end. (A number after a word is always marked now: a
    // digit after it is part of the word.)
    for (const [a, b] of [
      ['1em-5', '1em+5'],
      ['1em+5', '1em-5'],
    ] as const) {
      expect(
        formatValue(interpolate(parseString(a), parseString(b), 0.5)),
        a
      ).toBe('1em 0');
    }
  });

  test('digits right after a word, the same at both ends, are written as given', () => {
    for (const [a, b, half] of [
      ['var(--s2) 1px', 'var(--s2) 3px', 'var(--s2) 2px'],
      ['translate-x2 1px', 'translate-x2 3px', 'translate-x2 2px'],
      [
        'calc(var(--s2) + 1px)',
        'calc(var(--s2) + 3px)',
        'calc(var(--s2) + 2px)',
      ],
    ] as const) {
      expect(
        formatValue(interpolate(parseString(a), parseString(b), 0.5)),
        a
      ).toBe(half);
    }
  });

  test('in path data a command is no word', () => {
    expect(
      formatValue(
        interpolate(parseString('M.5.5L1 1'), parseString('M1.5.5L1 1'), 0.5)
      )
    ).toBe('M1 0.5L1 1');
    expect(
      formatValue(
        interpolate(
          parseString('path("M.5 0L1 1")'),
          parseString('path("M.9 0L1 1")'),
          0.5
        )
      )
    ).toBe('path("M0.7 0L1 1")');
  });
});

describe('a colour name is a colour only as a whole ident (§5.3.3, writer glitches review, Fable)', () => {
  const kinds = (s: string) =>
    tokenize(s).map((t) => (t.k === 'str' ? t.s : t.k));

  test('a name character or an escape after it continues the word', () => {
    expect(kinds('gray50')).toEqual(['gray50']);
    expect(kinds('red500')).toEqual(['red500']);
    expect(kinds('tan2 1px')).toEqual(['tan2', ' ', 'num']);
    expect(kinds('redé')).toEqual(['redé']);
    expect(kinds('red\\31')).toEqual(['red\\31']);
    expect(parseString('red_').type).toBe('discrete');
    expect(parseString('red-').type).toBe('discrete');
  });

  test('a name character, an escape or a # before it started the ident earlier', () => {
    // Each is one word, as in CSS: `blåtan` and `ébleu` are idents, `\31 `
    // takes its space and continues into `red`, and `\.` is a name
    // character.
    expect(kinds('blåtan')).toEqual(['blåtan']);
    expect(kinds('ébleu red')).toEqual(['ébleu', ' ', 'color']);
    expect(kinds('\\31 red')).toEqual(['\\31 red']);
    expect(kinds('\\.red')).toEqual(['\\.red']);
    expect(kinds('#red')).toEqual(['#', 'red']);
    // A hex colour's digits before it: tempo reads the colour `#fff` and
    // the word `red`, where CSS reads the one hash `#fffred` (no colour);
    // this pins tempo's split.
    expect(kinds('#fffred')).toEqual(['color', 'red']);
    // An escaped space is a name character (Sol), and a backslash right
    // before escapes the name's first letter (`a\\red` is `ared`; Fable).
    expect(kinds('a\\ red')).not.toContain('color');
    expect(kinds('a\\red 1px')).not.toContain('color');
    expect(parseString('a\\ red').type).toBe('discrete');
    expect(parseString('blåtan').type).toBe('discrete');
    expect(parseString('#red').type).toBe('discrete');
    // A space, or a hex escape's digits alone, start no ident before it.
    expect(kinds('é red')).toEqual(['é', ' ', 'color']);
    expect(kinds('a red')).toEqual(['a', ' ', 'color']);
    expect(kinds('\\\\31 red')).toEqual(['\\\\31', ' ', 'color']);
  });

  test('anything else after it ends the word, and the colour stands', () => {
    expect(kinds('red 50px')).toEqual(['color', ' ', 'num']);
    expect(kinds('red,50px')).toEqual(['color', ',', 'num']);
    expect(kinds('red/50')).toEqual(['color', '/', 'num']);
    expect(kinds('red.5px')).toEqual(['color', 'num']);
    expect(kinds('red+5px')).toEqual(['color', 'num']);
    expect(kinds('red%')).toEqual(['color', '%']);
    expect(kinds('red)')).toEqual(['color', ')']);
    expect(kinds('red')).toEqual(['color']);
  });

  test('gray50 → gray50 writes gray50 at every progress', () => {
    const v = parseString('gray50');
    for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1, -0.5, 1.5]) {
      expect(formatValue(interpolate(v, v, p)), `${p}`).toBe('gray50');
      expect(formatValue(withoutText(interpolate(v, v, p))), `${p}`).toBe(
        'gray50'
      );
    }
    expect(
      formatValue(
        interpolate(parseString('red500 1px'), parseString('red500 3px'), 0.5)
      )
    ).toBe('red500 2px');
  });
});

describe('digits after a name are part of the word (§5.3.3, word glue review, Fable)', () => {
  const kinds = (s: string) =>
    tokenize(s).map((t) => (t.k === 'str' ? t.s : t.k));
  const half = (a: string, b: string, p = 0.5) =>
    formatValue(interpolate(parseString(a), parseString(b), p));

  test('gray50, --size-00, col-01, tan1e3, h1 and a\\31 b are words', () => {
    expect(kinds('gray50')).toEqual(['gray50']);
    expect(kinds('var(--size-00)')).toEqual(['var', '(', '--size-00', ')']);
    expect(kinds('[col-01] 1fr')).toEqual(['[', 'col-01', ']', ' ', 'num']);
    expect(kinds('tan1e3')).toEqual(['tan1e3']);
    expect(kinds('h1 h2')).toEqual(['h1', ' ', 'h2']);
    expect(kinds('a-0 x_9')).toEqual(['a-0', ' ', 'x_9']);
    // A `-` before a letter, a `-` or an escape starts a word.
    expect(kinds('-x2 --a1 -\\31')).toEqual(['-x2', ' ', '--a1', ' ', '-\\31']);
    expect(kinds('translate3d(1px)')).toEqual(['translate3d', '(', 'num', ')']);
    // A hex escape takes one whitespace, and the name goes on after it.
    expect(kinds('a\\31 b 1px')).toEqual(['a\\31 b', ' ', 'num']);
    expect(kinds('a\\31\r\nb 1px')).toEqual(['a\\31\r\nb', ' ', 'num']);
    for (const s of ['gray50', 'tan1e3', 'h1', 'var(--size-00)']) {
      expect(parseString(s).type, s).toBe('discrete');
    }
  });

  test('a url() or src() is known with its escapes read, other names as written (Sol, Opus, rounds 1–3)', () => {
    // `\url(` is `url(`: one opaque token, matching by its URL.
    const u = tokenize('\\url(1)');
    expect(u).toEqual([{ k: 'str', s: '\\url(1)', key: 'url("1")' }]);
    expect(tokenize('\\75 rl( "1" )')).toEqual([
      { k: 'str', s: '\\75 rl( "1" )', key: 'url("1")' },
    ]);
    expect(parseString('\\url(1)').type).toBe('discrete');
    // Its `#001` is no colour, and the blur tweens.
    expect(half('\\url(#001) blur(1px)', '\\url(#001) blur(3px)')).toBe(
      '\\url(#001) blur(2px)'
    );
    // `s\72 c(` is `src(`: an ordinary function read to its balanced `)`,
    // strings skipped, one opaque token, and the number after it tweens
    // (Sol).
    const src = 's\\72 c(var(--u, ")"), 123)';
    expect(tokenize(`${src} 5px`)).toEqual([
      { k: 'str', s: src },
      { k: 'str', s: ' ' },
      { k: 'num', n: 5, unit: 'px' },
    ]);
    expect(half(`${src} 5px`, `${src} 7px`)).toBe(`${src} 6px`);
    // Other names are matched as written: an escaped colour function or
    // colour name is a word (as before; CSS reads it by its value).
    expect(kinds('\\72 gb(0 0 0) 1px')[0]).toBe('\\72 gb');
    expect(kinds('r\\65 d 1px')).toEqual(['r\\65 d', ' ', 'num']);
    // ASCII case only: U+212A KELVIN SIGN is not k.
    expect(kinds('blac\u212a 2')).toEqual(['blac\u212a', ' ', 'num']);
    expect(kinds('o\u212alab(0 0 0) 2')[0]).toBe('o\u212alab');
    expect(kinds('BLACK 2')).toEqual(['color', ' ', 'num']);
    expect(parseString('blac\u212a').type).toBe('discrete');
    expect(parseString('BLACK').type).toBe('color');
  });

  test('a word ending in a hex escape gets two spaces before a number or a colour (Opus, round 3)', () => {
    // The escape takes one space, so one alone would continue the name.
    expect(half('a\\31.5s', 'a\\31.9s')).toBe('a\\31  0.7s');
    expect(half('a\\31#fff', 'a\\31#000')).toMatch(/^a\\31 {2}oklab\(/);
    // An escaped backslash before the digits is no escape: one space.
    expect(half('a\\\\31#fff', 'a\\\\31#000')).toMatch(/^a\\\\31 oklab\(/);
  });

  test('a percentage ends at its % (Sol, round 1)', () => {
    expect(kinds('20%gray50')).toEqual(['num', 'gray50']);
    expect(compatible(parseString('20%gray50'), parseString('20%gray60'))).toBe(
      false
    );
    expect(half('20%gray50', '40%gray50')).toBe('30%gray50');
    expect(kinds('10px%')).toEqual(['num', '%']);
  });

  test('numbers that start a token are numbers, as before', () => {
    const nums = (s: string) =>
      tokenize(s).flatMap((t) => (t.k === 'num' ? [`${t.n}${t.unit}`] : []));
    expect(nums('10px -5 .5 +1e3 -.5em')).toEqual([
      '10px',
      '-5',
      '0.5',
      '1000',
      '-0.5em',
    ]);
    // After a separator or an operator.
    expect(nums('calc(1px - 2px) a,3 b/4 (5)')).toEqual([
      '1px',
      '2px',
      '3',
      '4',
      '5',
    ]);
  });

  test('gray50 → gray60 switches, never gray52.5', () => {
    const a = parseString('gray50');
    const b = parseString('gray60');
    expect(compatible(a, b)).toBe(true);
    for (const p of [0, 0.25, 0.49, 0.5, 0.75, 1, -0.5, 1.5]) {
      expect(['gray50', 'gray60'], `${p}`).toContain(
        formatValue(interpolate(a, b, p))
      );
    }
    expect(formatValue(interpolate(a, b, 0.25))).toBe('gray50');
    expect(formatValue(interpolate(a, b, 0.75))).toBe('gray60');
  });

  test('words that differ beside a number are a mismatch, as any words are', () => {
    for (const [a, b] of [
      ['gray50 1px', 'gray60 1px'],
      ['var(--s1) 1px', 'var(--s2) 1px'],
      ['[col-01] 1fr', '[col-02] 1fr'],
      ['a 1px', 'b 1px'],
    ] as const) {
      expect(compatible(parseString(a), parseString(b)), a).toBe(false);
    }
  });

  test('equal words are written as given at every progress', () => {
    for (const [a, b, mid] of [
      ['var(--size-00) 1px', 'var(--size-00) 3px', 'var(--size-00) 2px'],
      ['[col-01] 1fr', '[col-01] 3fr', '[col-01] 2fr'],
      ['tan1e3 1px', 'tan1e3 3px', 'tan1e3 2px'],
      ['h1 1px', 'h1 3px', 'h1 2px'],
    ] as const) {
      expect(half(a, b), a).toBe(mid);
      const v = withoutText(parseString(a));
      expect(formatValue(v), a).toBe(a);
      expect(formatInCalc(v), a).toBe(a.replace(/ (\d+\w+)$/, ' calc($1)'));
    }
    const v = parseString('gray50');
    expect(formatValue(interpolate(v, v, 0.5))).toBe('gray50');
  });

  test('a word ending in a non-ASCII character or an escape is written apart from a colour after it', () => {
    // CSS reads `caféoklab(` and `a\\31 oklab(` as one function name.
    const grey = 'oklab(0.5 0 0)';
    expect(half('café#fff', 'café#000')).toBe(`café ${grey}`);
    expect(half('a\\31 #fff', 'a\\31 #000')).toBe(`a\\31  ${grey}`);
    expect(half('inset#fff', 'inset#000')).toBe(`inset ${grey}`);
    expect(half('a)#fff', 'a)#000')).toBe(`a)${grey}`);
  });

  test('past its range, a number is wrapped in calc() and a word is not', () => {
    for (const [a, b, inCalc] of [
      ['var(--s2) 1px', 'var(--s2) 3px', 'var(--s2) calc(-1px)'],
      ['gray50 1px', 'gray50 3px', 'gray50 calc(-1px)'],
      ['translate3d(1px)', 'translate3d(3px)', 'translate3d(calc(-1px))'],
      ['col2a.5fr', 'col2a.9fr', 'col2a calc(0.1fr)'],
    ] as const) {
      const v = interpolate(parseString(a), parseString(b), -1);
      expect(formatInCalc(v), a).toBe(inCalc);
    }
  });

  test('a number after a name by its . or + is the name and the number (x2.5px is x2 and .5px)', () => {
    expect(kinds('x2.5px')).toEqual(['x2', 'num']);
    for (const [a, b, mid] of [
      ['x2.5px', 'x2.9px', 'x2 0.7px'],
      ['fade2.5s', 'fade2.9s', 'fade2 0.7s'],
      ['rec2020.5', 'rec2020.9', 'rec2020 0.7'],
      ['chapter2e+5', 'chapter2e+9', 'chapter2e 7'],
    ] as const) {
      expect(half(a, b), a).toBe(mid);
    }
    // The name is no longer split at its digits: `x2.5px` and `x3.5px`
    // differ in their word, as `fade2.5s` and `fade3.5s` do.
    expect(compatible(parseString('x2.5px'), parseString('x3.5px'))).toBe(
      false
    );
  });

  test('a point is part of a number only with a digit after it (Astra, moot round 1)', () => {
    // CSS reads `1.gray50` as 1, a `.` and the ident `gray50`, not `1.`
    // with the unit `gray` and 50.
    expect(kinds('1.gray50')).toEqual(['num', '.', 'gray50']);
    expect(kinds('1.e3px 2')).toEqual(['num', '.', 'e3px', ' ', 'num']);
    expect(kinds('1. 2')).toEqual(['num', '.', ' ', 'num']);
    expect(tokenize('1.e3px')[0]).toEqual({ k: 'num', n: 1, unit: '' });
    // Two different words beside a number: a structure that does not
    // match, never 1gray55.
    for (const [a, b] of [
      ['1.gray50', '1.gray60'],
      ['1.gray50 2px', '1.gray60 2px'],
    ] as const) {
      expect(compatible(parseString(a), parseString(b)), a).toBe(false);
    }
    // The same word: the number tweens, the point written as given.
    expect(half('1.gray50', '3.gray50')).toBe('2.gray50');
    expect(half('1.e3px 1px', '2.e3px 1px')).toBe('1.5.e3px 1px');
    expect(half('M0 4.', 'M0 8.')).toBe('M0 6.');
    // A point with a digit after it is as before.
    expect(half('1.5 2px', '1.9 2px')).toBe('1.7 2px');
    expect(half('1.5e1px', '2.5e1px')).toBe('20px');
    // A colour's argument as well: `1.` is no number there.
    expect(parseString('rgb(1. 2 3)').type).not.toBe('color');
    expect(parseString('hsl(10. 20% 30%)').type).not.toBe('color');
    expect(parseString('rgb(1.5 2 3)').type).toBe('color');
  });

  test('a literal . before a number is written apart from it (Astra, Fable, moot round 2)', () => {
    // Each wrote the point glued to the number after it, which read back
    // as one number: 1.3, 2.4px, and 2.0 and .7 for 2, ., 0.7; x.7 is the
    // word x and the number .7 (Fable).
    for (const [a, b, mid] of [
      ['1.+2', '1.+4', '1. 3'],
      ['a 1.+2px', 'a 3.+6px', 'a 2. 4px'],
      ['1..5', '3..9', '2. 0.7'],
      ['x.+5', 'x.+9', 'x. 7'],
    ] as const) {
      expect(half(a, b), a).toBe(mid);
      // Read back: the point is a token of its own, the number whole.
      expect(kinds(mid).filter((k) => k === '.').length, mid).toBe(1);
    }
    // A sign first keeps the number apart already, and a fraction is
    // written with its 0.
    expect(half('1.-2', '1.-4')).toBe('1.-3');
    expect(half('x..5', 'x..9')).toBe('x. 0.7');
    // The ends are written as given.
    expect(
      formatValue(interpolate(parseString('1.+2'), parseString('1.+4'), 0))
    ).toBe('1.+2');
  });

  test('a space an unescaped backslash escapes at the end is part of the word (Astra, moot round 1)', () => {
    // `fade2\ ` is the ident `fade2 `; trimmed, `fade2\` ends in an
    // escape at the end, which CSS reads as U+FFFD.
    expect(half('1s fade2\\ ', '3s fade2\\ ')).toBe('2s fade2\\ ');
    expect(half('1s fade2\\  ', '3s fade2\\ \t')).toBe('2s fade2\\ ');
    expect(half('1s fade2\\\t', '3s fade2\\\t')).toBe('2s fade2\\\t');
    expect(parseString('1s fade2\\ ').text).toBe('1s fade2\\ ');
    expect(kinds('1s fade2\\ ')).toEqual(['num', ' ', 'fade2\\ ']);
    // An escaped backslash escapes nothing after it, and a newline cannot
    // be escaped: both are trimmed.
    expect(half('1s fade2\\\\ ', '3s fade2\\\\ ')).toBe('2s fade2\\\\');
    expect(parseString('1s fade2\\\n').text).toBe('1s fade2\\');
  });
});

describe('arc flags are read only in path data (§5.3.3, glued numbers review, Fable)', () => {
  const flags = (s: string) =>
    tokenize(s).filter((t) => t.k === 'num' && t.flag).length;

  test('outside path data, a 0 0 0 01-5 is plain numbers', () => {
    expect(flags('a 0 0 0 01-5')).toBe(0);
    expect(shown(tokenize('a 0 0 0 01-5'))).toEqual([
      'a',
      ' ',
      '0',
      ' ',
      '0',
      ' ',
      '0',
      ' ',
      '1',
      '-5',
    ]);
    expect(flags('x 10a 1 1 0 01-5')).toBe(0);
    // `+5` is read apart from the `1` by its sign, so it is marked and
    // written apart from it with a space, as tempo writes a number with a
    // digit or `-` first; `1 -2.5` reads as `1-2.5` does.
    for (const [p, written] of [
      [0.25, 'a 0 0 0 1 -2.5'],
      [0.5, 'a 0 0 0 1 0'],
      [0.75, 'a 0 0 0 1 2.5'],
    ] as const) {
      const v = interpolate(
        parseString('a 0 0 0 01-5'),
        parseString('a 0 0 0 01+5'),
        p
      );
      expect(formatValue(v)).toBe(written);
    }
  });

  test('in path data they are flags, as before', () => {
    expect(flags('M0 0 a5 5 0 01-5 3')).toBe(2);
    expect(flags('M0 0 A5 5 0 0110-5')).toBe(2);
    expect(flags('path("M0 0 a5 5 0 01-5 3")')).toBe(2);
    // The path() string is path data, the arc after it is not.
    expect(flags('path("M0 0 a5 5 0 01-5 3") a 0 0 0 01-5')).toBe(2);
  });
});

describe('a quoted string matches by what it holds (§5.3.3, url review round 1, Fable)', () => {
  /** Whether `a` and `b` interpolate. */
  const match = (a: string, b: string) =>
    compatible(parseString(a), parseString(b));
  /** The value written at `p` from `a` to `b`. */
  const at = (a: string, b: string, p: number) =>
    formatValue(interpolate(parseString(a), parseString(b), p));

  test('either quote: "wght" 400 matches \'wght\' 700, written as spelt', () => {
    expect(match(`"wght" 400`, `'wght' 700`)).toBe(true);
    expect(match(`'wght' 400`, `"wght" 700`)).toBe(true);
    // Between the ends the from spelling, at the ends each as given.
    expect(at(`"wght" 400`, `'wght' 700`, 0.5)).toBe('"wght" 550');
    expect(at(`'wght' 400`, `"wght" 700`, 0.5)).toBe("'wght' 550");
    expect(at(`"wght" 400`, `'wght' 700`, 1)).toBe("'wght' 700");
    expect(at(`"wght" 400`, `'wght' 700`, 1.5)).toBe('"wght" 850');
    // A quote inside the other kind, escaped or not.
    expect(match(`'a"b' 1`, `"a\\"b" 2`)).toBe(true);
    expect(match(`"a'b" 1`, `'a\\'b' 2`)).toBe(true);
    // Several strings, and a font family.
    expect(at(`"wght" 400, "wdth" 75`, `'wght' 800, 'wdth' 125`, 0.5)).toBe(
      '"wght" 600,"wdth" 100'
    );
    expect(match(`italic 16px "Foo Bar"`, `italic 24px 'Foo Bar'`)).toBe(true);
    expect(at(`16px "Foo Bar"`, `24px 'Foo Bar'`, 0.5)).toBe('20px "Foo Bar"');
  });

  test('different strings still do not match', () => {
    expect(match(`"ss01" 0`, `'ss02' 1`)).toBe(false);
    expect(match(`"wght" 400`, `'Wght' 700`)).toBe(false);
    expect(match(`"wght" 400`, `'wght ' 700`)).toBe(false);
    expect(match(`"" 1`, `'' 2`)).toBe(true);
    expect(match(`"" 1`, `' ' 2`)).toBe(false);
    // A lone string is still a string, which switches.
    expect(parseString(`"wght"`).type).toBe('discrete');
    expect(at(`"0"`, `'100'`, 0.49)).toBe('"0"');
    expect(at(`"0"`, `'100'`, 0.5)).toBe("'100'");
  });

  test('escapes are read: "\\77ght" matches "wght"', () => {
    for (const b of [
      `"\\77ght"`,
      `'\\77 ght'`,
      `"\\000077ght"`,
      `"\\77\tght"`,
      `"w\\ght"`,
      `"\\w\\g\\h\\t"`,
      `"\\57ght"`.replace('57', '77'),
    ]) {
      expect(match(`"wght" 400`, `${b} 700`), b).toBe(true);
      expect(at(`${b} 400`, `"wght" 700`, 0.5), b).toBe(`${b} 550`);
    }
    // At most six hex digits: \0000770 is w and 0.
    expect(match(`"\\0000770" 1`, `"w0" 2`)).toBe(true);
    // One whitespace after a hex escape is part of it, a second is not.
    expect(match(`"\\77  ght" 1`, `"w ght" 2`)).toBe(true);
    expect(match(`"\\77 ght" 1`, `"w ght" 2`)).toBe(false);
    // A hex escape is a code point, not a letter of another case.
    expect(match(`"\\57ght" 1`, `"wght" 2`)).toBe(false);
    // NUL, a surrogate and an escape past U+10FFFF are U+FFFD.
    expect(match(`"\\0" 1`, `"\\d800" 2`)).toBe(true);
    expect(match(`"\\110000" 1`, `"\ufffd" 2`)).toBe(true);
    expect(match(`"a\u0000" 1`, `"a\\fffd" 2`)).toBe(true);
  });

  test('a backslash and the newline after it are dropped, CRLF one newline', () => {
    for (const a of [
      `"wg\\\nht"`,
      `"wg\\\r\nht"`,
      `'wg\\\rht'`,
      `"wg\\\fht"`,
    ]) {
      expect(match(`${a} 400`, `'wght' 700`), JSON.stringify(a)).toBe(true);
      expect(at(`${a} 400`, `'wght' 700`, 0.5)).toBe(`${a} 550`);
    }
    // A hex escape takes CRLF as its one whitespace.
    expect(match(`"\\77\r\nght" 1`, `"wght" 2`)).toBe(true);
  });

  test('a string CSS does not read matches only as spelt', () => {
    // A raw newline ends a CSS string as a bad string; after a backslash
    // it is a continuation, read.
    expect(match(`"wg\\\nht" 400`, `'wght' 700`)).toBe(true);
    expect(match(`"wg\nht" 400`, `'wght' 700`)).toBe(false);
    expect(match(`"wg\nht" 400`, `"wg\nht" 700`)).toBe(true);
    expect(at(`"wg\nht" 400`, `"wg\nht" 700`, 0.5)).toBe(`"wg\nht" 550`);
    expect(match(`"wg\nht" 400`, `'wg\nht' 700`)).toBe(false);
    expect(match(`"wg\nht" 400`, `"wght" 700`)).toBe(false);
    expect(match(`"wg\r\nht" 400`, `"wg\nht" 700`)).toBe(false);
    // Left open: it runs to the end of the value.
    expect(match(`400 "wght`, `700 "wght`)).toBe(true);
    expect(match(`400 "wght`, `700 'wght`)).toBe(false);
    expect(match(`400 "wght\\`, `700 "wght`)).toBe(false);
    // An unread string never matches a read one with the same spelling as
    // its key: "a\"b" is read, and keyed as spelt.
    expect(match(`"a\\"b" 1`, `"a\\"b" 2`)).toBe(true);
  });

  test('a path() string that is path data is read as path data', () => {
    expect(at(`path("M0 0L10 0")`, `path("M0 0L20 0")`, 0.5)).toBe(
      'path("M0 0L15 0")'
    );
    // Its quotes do not matter, and between the ends they are written `"`.
    expect(at(`path('M0 0L10 0')`, `path('M0 0L20 0')`, 0.5)).toBe(
      'path("M0 0L15 0")'
    );
    expect(match(`path("M0 0L10 0")`, `path('M0 0L20 0')`)).toBe(true);
    // A path() string that is no path data is a string, read by content.
    expect(match(`path("x") 1`, `path('x') 2`)).toBe(true);
  });
});

describe('path data matches by its commands, not its spelling (§5.3.3, #1, morph impl moot rounds 2–4, Opus, Fable)', () => {
  /** Whether `a` and `b` interpolate. */
  const match = (a: string, b: string) =>
    compatible(parseString(a), parseString(b));
  /** The value written at `p` from `a` to `b`. */
  const at = (a: string, b: string, p: number) =>
    formatValue(interpolate(parseString(a), parseString(b), p));

  // Each was a bind error: its tokens differed in spelling alone.
  test.each([
    // A separator before a command.
    ['M0 0 L10 10', 'M0 0L20 20', 'M0 0L15 15'],
    // A missing separator, where the sign stands in for one.
    ['M0 0L5-3', 'M0 0L5 3', 'M0 0L5 0'],
    // Compact decimals.
    ['M.5.5L1 1', 'M1.5 1.5L1 1', 'M1 1L1 1'],
    // The quotes of path().
    [`path('M0 0L10 10')`, 'path("M0 0L20 20")', 'path("M0 0L15 15")'],
    // Chromium's spelling of a path() it was given (measured in 158 and
    // 115: `path("M-10 -10C1,2 …")` reads back `path("M -10 -10 C 1 2 …")`).
    [
      'path("M -10 -10 C 1 2 3 4 5 6")',
      'path("M-30 -10C3,2 3,4 5,6")',
      'path("M-20 -10C2 2 3 4 5 6")',
    ],
    // A sign change in a later number changes the separator.
    ['M-5-3a5 5 0 0 1 10 10', 'M15 3a5 5 0 0 1 10 10', 'M5 0a5 5 0 0 1 10 10'],
    // Commas and other white space.
    ['M0,0\tL10,10', 'M0 0\nL20 20', 'M0 0L15 15'],
    // A rule and a box around it, matched as before.
    [
      `border-box path(evenodd, 'M0 0 L10 10z')`,
      'border-box path(evenodd,"M0,0L20,20Z")',
      'border-box path(evenodd,"M0 0L15 15Z")',
    ],
  ])('%s → %s', (a, b, half) => {
    expect(match(a, b)).toBe(true);
    expect(match(b, a)).toBe(true);
    expect(at(a, b, 0.5)).toBe(half);
    // The ends are written as given.
    expect(at(a, b, 0)).toBe(a);
    expect(at(a, b, 1)).toBe(b);
  });

  test('an implicit repeat is the command written out: M0 0 10 10 is M0 0 L10 10, L1 1 2 2 is L1 1 L2 2', () => {
    // Chromium writes the letter of each repeat (`M0 0L1 1 2 2` reads back
    // `M 0 0 L 1 1 L 2 2`), so a capture of a path an author wrote with
    // repeats is spelt with letters.
    expect(at('M0 0 10 10', 'M0 0 L20 20', 0.5)).toBe('M0 0L15 15');
    expect(at('m0 0 10 10', 'm0 0 l20 20', 0.5)).toBe('m0 0l15 15');
    expect(at('M0 0L1 1 2 2', 'M0 0L3 3L4 4', 0.5)).toBe('M0 0L2 2L3 3');
    expect(
      at(
        'M0 0A1 1 0 0 1 2 2 1 1 0 1 0 4 4',
        'M0 0A3 3 0 0 1 2 2A3 3 0 1 0 4 4',
        0.5
      )
    ).toBe('M0 0A2 2 0 0 1 2 2A2 2 0 1 0 4 4');
    // A repeat of m is l, not L.
    expect(match('m0 0 10 10', 'm0 0 L10 10')).toBe(false);
    expect(match('M0 0 10 10', 'M0 0 l10 10')).toBe(false);
    // A repeat is one more segment.
    expect(match('M0 0L1 1 2 2', 'M0 0L1 1')).toBe(false);
  });

  test('z and Z are one command', () => {
    expect(at('M0 0L10 0z', 'M0 0L20 0Z', 0.5)).toBe('M0 0L15 0Z');
  });

  test('another command, its case, another count or flags that differ do not match', () => {
    for (const [a, b] of [
      ['M0 0L10 10', 'M0 0C1 1 2 2 10 10'],
      ['M0 0L10 10', 'M0 0l10 10'],
      ['M0 0H10', 'M0 0L10 0'],
      ['M0 0L10 10', 'M0 0L10 10L20 20'],
      ['M0 0L10 10Z', 'M0 0L10 10'],
      ['M0 0A5 5 0 0 1 10 10', 'M0 0A5 5 0 1 1 10 10'],
      ['M0 0A5 5 0 01 10 10', 'M0 0A5 5 0 0 0 10 10'],
      // Around the path data, as before.
      ['path(evenodd, "M0 0L1 1")', 'path("M0 0L1 1")'],
      ['path("M0 0L1 1") border-box', 'border-box path("M0 0L1 1")'],
      // Path data against a value that is not, whose tokens are alike.
      ['M0,0', 'M0 1px'],
      ['M0,0', 'M0 1e39'],
      ['M0,0', 'M0 8.'],
      ['path("M0 0")', 'path(M0 0)'],
    ] as const) {
      expect([a, b, match(a, b)]).toEqual([a, b, false]);
    }
  });

  test('an inherited mark is not a mark (Sol, round 2)', () => {
    const proto = Object.prototype as { path?: boolean };
    proto.path = true;
    try {
      expect(match('M0,0', 'M0 1px')).toBe(false);
      // An inherited mark would make every number a path number.
      expect(match('0 10px', '0 20px')).toBe(true);
    } finally {
      delete proto.path;
    }
  });

  test('why paths differ counts every path() written, and says when one end does not parse', () => {
    expect(
      pathCommandsDiffer(
        parseString('path("M0 0 Q") path("M0 0L1 1") path("M0 0")'),
        parseString('path("M0 0 Q") path("M0 0H1") path("M0 0")')
      )
    ).toBe(
      "segment 2 of their 2nd path()'s data is L at one end and H at the other"
    );
    expect(
      pathCommandsDiffer(parseString('M0 0L1e39 0'), parseString('M0 0L0 0'))
    ).toBe('the first is written like path data but does not parse as it');
    expect(pathCommandsDiffer(parseString('M0,0'), parseString('M0 1px'))).toBe(
      'the second is written like path data but does not parse as it'
    );
    // A path() that parses at one end only, where none parses at the
    // other (a string, without numbers): named, in either order (Sol,
    // round 6).
    expect(
      pathCommandsDiffer(
        parseString('path("M0 5e+38") path("bad")'),
        parseString('path("M0 0") path("bad")')
      )
    ).toBe(
      "the first's 1st path() is written like path data but does not parse as it"
    );
    expect(
      pathCommandsDiffer(
        parseString('path("bad") path("M0 0")'),
        parseString('path("bad") path("M0 5e+38")')
      )
    ).toBe(
      "the second's 2nd path() is written like path data but does not parse as it"
    );
    // A word, M0 alone, written like path data (Sol, ident digits round 3).
    expect(pathCommandsDiffer(parseString('M2 4'), parseString('M0'))).toBe(
      'the second is written like path data but does not parse as it'
    );
    // Path data in different path()s at the two ends: the one that parses
    // at one end only is named.
    expect(
      pathCommandsDiffer(
        parseString('path("M0 0L1 1") path("bad")'),
        parseString('path("bad") path("M0 0H1")')
      )
    ).toBe(
      "the second's 1st path() is written like path data but does not parse as it"
    );
    // Several path()s written at either end: named in either order.
    expect(
      pathCommandsDiffer(
        parseString('path("M0 0L1 1")'),
        parseString('path("M0 0H1") path("bad")')
      )
    ).toBe(
      "segment 2 of their 1st path()'s data is L at one end and H at the other"
    );
    // A valid first path() and an invalid second: the first is named.
    expect(
      pathCommandsDiffer(
        parseString('path("M0 0L1 1") path("bad")'),
        parseString('path("M0 0H1") path("bad")')
      )
    ).toBe(
      "segment 2 of their 1st path()'s data is L at one end and H at the other"
    );
    // Not written like path data: a word starting with m, a quoted or a
    // nested path(.
    for (const other of [
      'matrix(1,0,0,1,0,0)',
      'match-parent 5px',
      'm-auto 5px',
      '"path(" 5px',
      'var(--p, path("M0 0")) 5px',
    ]) {
      expect(
        pathCommandsDiffer(parseString('M0 0'), parseString(other)),
        other
      ).toBe(null);
    }
    // A value not written like path data gets no reason.
    expect(
      pathCommandsDiffer(
        parseString('path("M0 0")'),
        parseString('circle(5px)')
      )
    ).toBe(null);
  });

  test('written like path data: a moveto and a whole number, then a number, a command or the end (Sol, Opus, moot round 1)', () => {
    // A word that only starts so is not.
    for (const w of [
      'm2widget',
      'M1x',
      'm2e',
      // A command letter that starts a word.
      'm2cat',
      'm2circle',
      'M1abc',
      'm2large',
      'M2Small',
      'm3top',
      'm1-a',
      'm2-style',
      // A sign or point after a command letter, with no digit after it,
      // and a command letter at the end.
      'm2c-theme',
      'm2a-style',
      'm2c+x',
      'm2c.x',
      'm2s',
      'm3a',
      'm2t',
      'M1z',
      'M0L',
      'M0 L',
      // The first number is read whole, not backed up into: 2.3px is no
      // 2 and .3 (Sol).
      'm2.3px',
      'M1.5e',
      // After a separator, as right after the number (Opus).
      'm2 auto',
      'm2 -auto',
    ]) {
      expect(pathCommandsDiffer(parseString('M3 5'), parseString(w)), w).toBe(
        null
      );
    }
    // Written like path data, an upper-case exponent too.
    for (const w of [
      'M0',
      'M0,',
      'M1E2 1px',
      'M1e2 1px',
      'm-1-1a',
      'M0L1',
      'M0L+1',
      'M0L.5',
      'M0L-.5',
      'M0-.5x',
      'M0L 1px',
      'M0 1px',
      'M0 L 1px',
      'm2.3.4px',
    ]) {
      expect(pathCommandsDiffer(parseString('M3 5'), parseString(w)), w).toBe(
        'the second is written like path data but does not parse as it'
      );
    }
    // Linear in a run of digits, and in a run of spaces.
    for (const long of [`M${'1'.repeat(32000)}x`, `M1${' '.repeat(32000)}x`]) {
      const ms = leastMs(() => {
        expect(pathCommandsDiffer(parseString('M3 5'), parseString(long))).toBe(
          null
        );
      }, 200);
      expect(ms).toBeLessThan(200);
    }
  });

  test('an escaped path() string is read as CSS reads it (Astra, moot round 1)', () => {
    // Chromium 158 and 115 read path("\4d 0 0L10 10") as path("M 0 0 L 10
    // 10"): it is path data, and matches however the other end spells it.
    const e = (rest: string) => `path("\\4d 0 0${rest}")`;
    expect(at(e('L10 10'), e('L20 20'), 0.5)).toBe('path("M0 0L15 15")');
    expect(at(e('L10 10'), 'path("M0 0L20 20")', 0.5)).toBe(
      'path("M0 0L15 15")'
    );
    expect(at(`path('\\4d 0 0L10 10')`, e('L20 20'), 0.5)).toBe(
      'path("M0 0L15 15")'
    );
    // The ends are written as given.
    expect(at(e('L10 10'), e('L20 20'), 0)).toBe(e('L10 10'));
    // An escape anywhere in it, a backslash before a newline dropped.
    expect(at('path("M0 0\\4c 10 10")', 'path("M0 0L20 20")', 0.5)).toBe(
      'path("M0 0L15 15")'
    );
    expect(at('path("M0 0\\\nL10 10")', 'path("M0 0L20 20")', 0.5)).toBe(
      'path("M0 0L15 15")'
    );
    // A rule before it, as before.
    expect(
      at(
        `path(evenodd, ${e('L10 10').slice(5)}`,
        'path(evenodd, "M0 0L20 20")',
        0.5
      )
    ).toBe('path(evenodd,"M0 0L15 15")');
    // What it holds decides: an escape that makes it no path data, or an
    // escaped quote, is a string as before.
    expect(match('path("\\78 0 0") 1', 'path("M0 0") 2')).toBe(false);
    expect(match('path("M0 0\\"") 1', 'path("M0 0") 2')).toBe(false);
    // A capture between escaped ends, written in a morph's form, matches
    // them.
    const mid = interpolate(
      parseString(e('L10 10')),
      parseString(e('L20 20')),
      0.5
    );
    expect(compatible(mid, parseString(e('L30 30')))).toBe(true);
    expect(compatible(parseString(e('L30 30')), mid)).toBe(true);
    expect(formatValue(interpolate(mid, parseString(e('L25 25')), 0.5))).toBe(
      'path("M0 0L20 20")'
    );
  });

  test('a raw newline ends a path() string, as CSS ends one (Astra, Sol, moot round 2)', () => {
    // Chromium 158 and Chrome 115 refuse path("M0⏎0L10 10") as clip-path:
    // the string ends at the newline. It is no path data, and does not
    // match path data.
    for (const nl of ['\n', '\r', '\f', '\r\n']) {
      expect(
        match(`path("M0${nl}0L10 10")`, 'path("M0,0L20,20")'),
        JSON.stringify(nl)
      ).toBe(false);
    }
    expect(
      pathCommandsDiffer(
        parseString('path("M0\n0L10 10")'),
        parseString('path("M0,0L20,20")')
      )
    ).toBe('the first is written like path data but does not parse as it');
    // A backslash before the newline continues the string.
    for (const nl of ['\n', '\r', '\f', '\r\n']) {
      expect(
        at(`path("M0 0\\${nl}L10 10")`, 'path("M0,0L20,20")', 0.5),
        JSON.stringify(nl)
      ).toBe('path("M0 0L15 15")');
    }
  });

  test('comments around a path() string are allowed where white space is (Astra, moot round 2)', () => {
    // Chromium 158 and Chrome 115 read path(/**/"M0 0L10 10") as path data:
    // it tweened as a switch, L20 20 half way.
    expect(at('path(/**/"M0 0L10 10")', 'path(/**/"M0 0L20 20")', 0.5)).toBe(
      'path(/**/"M0 0L15 15")'
    );
    expect(at('path("M0 0L10 10"/**/)', 'path("M0 0L20 20"/**/)', 0.5)).toBe(
      'path("M0 0L15 15"/**/)'
    );
    // Around a fill rule and its comma, with spaces, written as given.
    const ruled = (d: string) =>
      `path( /* a */ evenodd /**/ , /* " */ "M0 0L${d}" /* b */ )`;
    expect(at(ruled('10 10'), ruled('20 20'), 0.5)).toBe(
      'path( /* a */ evenodd /**/ , /* " */ "M0 0L15 15" /* b */ )'
    );
    // The comments are tokens of the rest of the value, which match as
    // any structured value's do: at one end only, they do not match.
    expect(match('path(/**/"M0 0L10 10")', 'path("M0 0L20 20")')).toBe(false);
    // An unclosed comment holds the rest: no path data.
    expect(at('path(/*"M0 0L10 10")', 'path(/*"M0 0L20 20")', 0.5)).toBe(
      'path(/*"M0 0L20 20")'
    );
    // Linear in a long or unclosed comment, and in many path()s each
    // followed by one left open (SLOW holds their parse times; these are
    // the reason's): path(/*) 4,000 times took 546 ms here, 2.3 s at
    // 8,000. Each timed as the least CPU time of up to three parses
    // (`leastMs`): one parse read 281 ms in a full run on a loaded machine
    // (issue 1, item 218).
    for (const long of [
      `path(/*${'*'.repeat(32000)}`,
      `path(/*${'a*'.repeat(16000)}`,
      `path(${'/**/'.repeat(8000)}`,
      `path(/*${'*a'.repeat(16000)})"M0 0")`,
      'path(/*)'.repeat(4000),
      'path("a"/*)'.repeat(2900),
      'path(evenodd/*)'.repeat(2100),
    ]) {
      const ms = leastMs(() => {
        expect(pathCommandsDiffer(parseString('M0 0'), parseString(long))).toBe(
          'the second is written like path data but does not parse as it'
        );
      }, 200);
      expect(ms, long.slice(0, 20)).toBeLessThan(200);
    }
    // Sol's: valid clip-path in both browsers, path data.
    const ms = leastMs(() => {
      const sol = parseString('path(/*)'.repeat(4000) + '*/"M0 0")');
      expect(pathCommandsDiffer(sol, parseString('path("M0 0L1 1")'))).toBe(
        'their path data has 1 and 2 segments'
      );
    }, 200);
    expect(ms).toBeLessThan(200);
  });

  test('a comment is opaque: nothing in it is read, and it matches any comment (Sol, Astra, Fable, moot round 3)', () => {
    // The ends spelt apart, so they match only as path data. A quote in a
    // comment opened a string: /*'*/ switched to the end half way (as
    // Chromium 158 and Chrome 115 read both ends as path data), and /*"*/
    // was a bind error.
    for (const c of [`/*'*/`, `/*"*/`, '/* * / */', '/*)*/', '/*(*/']) {
      expect(
        at(`path(${c}"M0 0L10 10")`, `path(${c}"M0,0 L20,20")`, 0.5),
        c
      ).toBe(`path(${c}"M0 0L15 15")`);
    }
    // White space in one is kept: /*keep * / inside*/ lost the space
    // between * and /, closing the comment early, and the midpoint did
    // not match its ends.
    const kept = at('a /*keep * / inside*/ 1', 'a /*keep * / inside*/ 3', 0.5);
    expect(kept).toBe('a /*keep * / inside*/ 2');
    expect(match(kept, 'a /*keep * / inside*/ 3')).toBe(true);
    // A parenthesis in one is no syntax: path() after a comment holding
    // `(` is still at the top level, and one inside f() after a comment
    // holding `)` is not.
    expect(
      at(
        'path(/*(*/"M0 0L10 10") path("M0 0L10 10")',
        'path(/*(*/"M0,0L20,20") path("M0,0L20,20")',
        0.5
      )
    ).toBe('path(/*(*/"M0 0L15 15") path("M0 0L15 15")');
    expect(
      match('f(/*)*/ path("M0 0L10 10")) 1', 'f(/*)*/ path("M0,0L20,20")) 2')
    ).toBe(false);
    // A comment's body never tweens: CSS ignores it, so one matches any
    // other, and between the ends the start's is written as spelt (/*1*/
    // to /*3*/ wrote /*2*/, and /*red*/ to /*blue*/ an oklab() colour).
    expect(at('/*1*/ 10px', '/*3*/ 20px', 0.5)).toBe('/*1*/ 15px');
    expect(at('/*red*/ 10px', '/*blue*/ 20px', 0.5)).toBe('/*red*/ 15px');
    expect(at('/*1*/ 10px', '/*3*/ 20px', 1)).toBe('/*3*/ 20px');
    expect(match('/*a*/ 1', '/**/ 2')).toBe(true);
    // One left open runs to the value's end, as CSS closes it there.
    expect(at('1 /*2 3', '5 /*6 7', 0.5)).toBe('3 /*2 3');
    // A `/*` in an unquoted url() is part of the URL, no comment: the
    // path() after it is path data.
    expect(
      at('url(a/*) path("M0 0L10 10")', 'url(a/*) path("M0,0L20,20")', 0.5)
    ).toBe('url(a/*) path("M0 0L15 15")');
    // An escaped `/` starts no comment, so what follows is read.
    expect(match('a\\/*b*/ 1', 'a\\/*c*/ 2')).toBe(false);
  });

  test('white space around a path() string is CSS white space, not \\s (Astra, moot round 3)', () => {
    // Chromium 158 and Chrome 115 refuse a path() with a U+00A0 or U+000B
    // between its ( and its string: no path data. It matched path data and
    // wrote L15 15.
    for (const ws of ['\u00a0', '\u000b', '\u3000']) {
      expect(
        match(`path(${ws}"M0 0L10 10")`, 'path("M0,0 L20,20")'),
        JSON.stringify(ws)
      ).toBe(false);
      expect(
        match(`path(evenodd,${ws}"M0 0L10 10")`, 'path(evenodd,"M0,0L20,20")'),
        JSON.stringify(ws)
      ).toBe(false);
    }
    // CSS's own: space, tab and the newlines.
    for (const ws of [' ', '\t', '\n', '\r\n', '\f']) {
      expect(
        at(
          `path(${ws}"M0 0L10 10"${ws})`,
          `path(${ws}"M0,0 L20,20"${ws})`,
          0.5
        ),
        JSON.stringify(ws)
      ).toMatch(/L15 15/);
    }
  });

  test('a path() the value ends inside is path data, as CSS closes it there (Fable, moot round 3)', () => {
    // Chromium 158 and Chrome 115 read path("M0 0L10 10"/* and
    // path("M0 0L10 10" as path("M 0 0 L 10 10").
    expect(at('path("M0,0L10,10"/*', 'path("M0 0 L20 20"/*', 0.5)).toBe(
      'path("M0 0L15 15"/*'
    );
    expect(at('path("M0,0L10,10"', 'path("M0 0 L20 20"', 0.5)).toBe(
      'path("M0 0L15 15"'
    );
    // A comment left open before the string holds it: no path data.
    expect(
      pathCommandsDiffer(parseString('M0 0'), parseString('path(/*"M0 0")'))
    ).toBe('the second is written like path data but does not parse as it');
  });

  test('white space beside a comment is part of its token (Sol, Astra, Fable, moot round 4)', () => {
    // Each pair is accepted by Chromium 158 and Chrome 115, and each was a
    // bind error: the white space on one side of a comment was a token at
    // one end only. The first tweened on 8ae3d64, the second on f962abf
    // and the fourth on main.
    expect(
      at('blur(1px)/**/ contrast(1)', 'blur(3px)/**/contrast(2)', 0.5)
    ).toBe('blur(2px)/**/ contrast(1.5)');
    expect(at('path(/**/ "M0 0L10 10")', 'path(/**/"M0,0L20,20")', 0.5)).toBe(
      'path(/**/ "M0 0L15 15")'
    );
    expect(at('path("M0 0L10 10"/**/)', 'path("M0,0L20,20" /**/)', 0.5)).toBe(
      'path("M0 0L15 15"/**/)'
    );
    expect(at('10px /*a*/ 20px', '30px/*a*/40px', 0.5)).toBe('20px /*a*/ 30px');
    expect(tokenize('10px /*a*/ 20px').map((t) => t.k)).toEqual([
      'num',
      'str',
      'num',
    ]);
    // The from end's white space is written, which calc() can need: main
    // wrote calc(2px/*a*/+ 3px), which both browsers refuse.
    const sum = interpolate(
      parseString('calc(1px /*a*/ + /*b*/ 2px)'),
      parseString('calc(3px/*a*/ + /*b*/4px)'),
      0.5
    );
    expect(formatValue(sum)).toBe('calc(2px /*a*/ + /*b*/ 3px)');
    expect(formatInCalc(sum)).toBe('calc(calc(2px) /*a*/ + /*b*/ calc(3px))');
    expect(at('calc(3px/*a*/ + /*b*/4px)', 'calc(1px /*a*/ + 2px)', 0)).toBe(
      'calc(3px/*a*/ + /*b*/4px)'
    );
    // Several in a row, and at the value's start and end.
    expect(at('1px /*a*/ /*b*/ 2px', '3px/*a*//*b*/4px', 0.5)).toBe(
      '2px /*a*/ /*b*/ 3px'
    );
    expect(at('/*a*/ 1px /*b*/', '/*a*/3px/*b*/', 0.5)).toBe('/*a*/ 2px /*b*/');
    // White space inside a comment the value ends inside is kept, as is
    // the comment (it lost its two spaces).
    expect(at('1px/* start  ', '3px/* end  ', 0.5)).toBe('2px/* start  ');
    expect(formatValue(parseString(' 1px/* start  '))).toBe('1px/* start  ');
    // Trimmed as before where the value does not end inside one.
    expect(formatValue(parseString(' 1px/**/  '))).toBe('1px/**/');
    expect(formatValue(parseString(' "/*" 1px  '))).toBe('"/*" 1px');
    // A value that is only a comment holds no number and switches; with a
    // number it interpolates and writes the from end's.
    expect(at('/*1*/', '/*3*/', 0.5)).toBe('/*3*/');
    expect(at('/*1*/ 10px', '/*3*/ 20px', 0.5)).toBe('/*1*/ 15px');
  });

  test('white space beside a comment is CSS white space, not U+00A0 (Sol, moot round 5)', () => {
    // U+00A0 is no white space in CSS, so it is not the comment's: it
    // was read into the comment's token, and /**/U+00A050 matched
    // /**/ 60, where CSS reads U+00A050 as an ident.
    for (const nb of ['/**/\u00a050', '50\u00a0/**/']) {
      const sp = nb.replace('\u00a0', ' ');
      expect(match(nb, sp.replace('50', '60')), nb).toBe(false);
      const comment = tokenize(nb).find(
        (t) => t.k === 'str' && t.s.includes('/*')
      );
      expect(comment, nb).toEqual({ k: 'str', s: '/**/' });
    }
    expect(tokenize('/**/\u00a0 \t1')[0]).toEqual({ k: 'str', s: '/**/' });
    // U+00A0 is a name character, and the word it starts ends at the
    // space; the space before the comment is the comment's.
    expect(tokenize('1 \u00a0 /**/')).toEqual([
      { k: 'num', n: 1, unit: '' },
      { k: 'str', s: ' ' },
      { k: 'str', s: '\u00a0' },
      { k: 'str', s: ' /**/', key: '/**/' },
    ]);
    // Both browsers take animation-name /**/U+00A050 and /**/U+00A060
    // (Sol): CSS reads U+00A0 and the digits as one ident, so the names
    // switch, where tempo took the space into the comment and tweened 50
    // and 60.
    expect(at('/**/\u00a050', '/**/\u00a060', 0.5)).toBe('/**/\u00a060');
    expect(at('/**/ \u00a050', '/**/ \u00a060', 0.5)).toBe('/**/ \u00a060');
    expect(at('/**/\u00a050 1', '/**/\u00a050 3', 0.5)).toBe('/**/\u00a050 2');
  });

  test('a word that is a lone non-ASCII space keeps the space after it (Opus, Fable, Sol, Astra, moot round 6)', () => {
    // The space token was tested with \s, so a word that is only U+00A0
    // (or U+3000, U+FEFF, U+2028) passed for one, and the space after it
    // was dropped: the next token was glued on when written, and the
    // value no longer had its ends' structure ([a U+00A0b] 20px: three
    // line names read as two).
    const shape = (v: string) =>
      tokenize(v).map((t) => (t.k === 'num' ? t.unit : t));
    for (const [a, b, mid] of [
      ['[a \u00a0 b] 10px', '[a \u00a0 b] 30px', '[a \u00a0 b] 20px'],
      ['[\u00a0 item] 10px', '[\u00a0 item] 30px', '[\u00a0 item] 20px'],
      ['1 \u00a0 5', '3 \u00a0 9', '2 \u00a0 7'],
      ['Score:\u00a0 10', 'Score:\u00a0 20', 'Score:\u00a0 15'],
      ['1, \u00a0 2', '3, \u00a0 4', '2,\u00a0 3'],
      ['a \u3000 1', 'a \u3000 3', 'a \u3000 2'],
      ['a \ufeff 1', 'a \ufeff 3', 'a \ufeff 2'],
      ['a \u2028 1', 'a \u2028 3', 'a \u2028 2'],
      ['a \u000b 1', 'a \u000b 3', 'a \u000b 2'],
    ] as const) {
      expect(at(a, b, 0.5), a).toBe(mid);
      expect(shape(mid), a).toEqual(shape(a));
    }
  });

  test('url() and path() are known by one rule in the path scan and tokenize (Sol, Opus, Fable, moot round 4)', () => {
    // éurl( is a function of its own in CSS, so the path() in it is not at
    // the top level: c01d26d took url( for a url() whose ) is a()'s, and
    // wrote L15 15 half way in both browsers.
    expect(
      match('éurl(a() path("M0 0L10 10")) 1', 'éurl(a() path("M0,0 L20,20")) 2')
    ).toBe(false);
    // Its /* opens a comment, which holds the rest: both browsers refuse
    // it as clip-path, and it was path data, L15 15 half way. It holds no
    // number now, and switches.
    expect(
      at('éurl(a/*) path("M0 0L10 10")', 'éurl(a/*) path("M0,0L20,20")', 0.5)
    ).toBe('éurl(a/*) path("M0,0L20,20")');
    expect(tokenize('éurl(a/*) 1').at(-1)).toEqual({
      k: 'str',
      s: '/*) 1',
      key: '/**/',
    });
    // A name character or an escape before path( makes another function.
    for (const pre of ['é', 'x', '\\']) {
      expect(
        match(`${pre}path("M0 0L10 10") 1`, `${pre}path("M0,0L20,20") 2`),
        pre
      ).toBe(false);
    }
    // At a word's start both are what they were.
    expect(
      at('%url(a/*) path("M0 0L10 10")', '%url(a/*) path("M0,0L20,20")', 0.5)
    ).toBe('%url(a/*) path("M0 0L15 15")');
    expect(at('Path("M0 0L10 10")', 'Path("M0,0L20,20")', 0.5)).toBe(
      'Path("M0 0L15 15")'
    );
  });

  test('a # or @ before url( or path( makes a hash or an at-keyword, not a function (Opus, Sol, moot round 5)', () => {
    // In CSS #url is a hash token and @path an at-keyword, so the ( after
    // them opens a plain block: on a custom property 4a533ff wrote L15 15
    // half way for each pair below in Chromium 158 and Chrome 115, where
    // main switched.
    for (const [a, b] of [
      ['#url(a() path("M0 0L10 10"))', '#url(a() path("M0,0 L20,20"))'],
      ['#path("M0 0L10 10")', '#path("M0,0 L20,20")'],
      ['@path("M0 0L10 10")', '@path("M0,0 L20,20")'],
      ['@url(a() path("M0 0L10 10"))', '@url(a() path("M0,0 L20,20"))'],
    ]) {
      expect(match(`${a} 1`, `${b} 2`), a).toBe(false);
    }
    // #url( holds no URL, so its /* opens a comment to the end, as in CSS.
    expect(
      at('#url(a/*) path("M0 0L10 10")', '#url(a/*) path("M0,0L20,20")', 0.5)
    ).toBe('#url(a/*) path("M0,0L20,20")');
    expect(tokenize('#url(a/*) 1').at(-1)).toEqual({
      k: 'str',
      s: '/*) 1',
      key: '/**/',
    });
    // An escaped # or @ is a name character, as before.
    for (const pre of ['\\#', '\\@']) {
      expect(
        match(`${pre}path("M0 0L10 10") 1`, `${pre}path("M0,0L20,20") 2`),
        pre
      ).toBe(false);
    }
    // A path( after an escaped backslash and a space starts a word.
    expect(
      at('a\\\\ path("M0 0L10 10")', 'a\\\\ path("M0,0L20,20")', 0.5)
    ).toBe('a\\\\ path("M0 0L15 15")');
    // A # or @ apart from the name changes nothing.
    expect(
      at('# url(a/*) path("M0 0L10 10")', '# url(a/*) path("M0,0L20,20")', 0.5)
    ).toBe('# url(a/*) path("M0 0L15 15")');
    expect(at('@ path("M0 0L10 10")', '@ path("M0,0L20,20")', 0.5)).toBe(
      '@ path("M0 0L15 15")'
    );
  });

  test('the scan reads a url() name with its escapes, as tokenize does (Sol, moot round 4)', () => {
    // tokenize read \75 rl( as url(, and the scan took its /* for a
    // comment, so the path() after it was no path data: a bind error
    // against url(…), and a switch to L20 20 with it at both ends.
    expect(
      at('url(a/*) path("M0 0L10 10")', '\\75 rl(a/*) path("M0,0 L20,20")', 0.5)
    ).toBe('url(a/*) path("M0 0L15 15")');
    expect(
      at(
        '\\75 rl(a/*) path("M0 0L10 10")',
        '\\75 rl(a/*) path("M0,0 L20,20")',
        0.5
      )
    ).toBe('\\75 rl(a/*) path("M0 0L15 15")');
    expect(
      at('\\url(a/*) path("M0 0L10 10")', 'url(a/*) path("M0,0L20,20")', 0.5)
    ).toBe('\\url(a/*) path("M0 0L15 15")');
    // A percentage ends at its %, so the url() after it is one.
    expect(
      at(
        '5%url(a/*b) path("M0 0L10 10")',
        '5%url(a/*b) path("M0,0L20,20")',
        0.5
      )
    ).toBe('5%url(a/*b) path("M0 0L15 15")');
    // path() is known as written only: \70 ath( is a word, as before.
    expect(match('\\70 ath("M0 0L10 10") 1', '\\70 ath("M0,0L20,20") 2')).toBe(
      false
    );
    // A hex escape takes one white space before a comment does.
    expect(tokenize('a\\41  /*x*/ 1')).toEqual([
      { k: 'str', s: 'a\\41 ' },
      { k: 'str', s: ' /*x*/ ', key: '/**/' },
      { k: 'num', n: 1, unit: '' },
    ]);
    expect(at('a\\41 /*x*/ 1', 'a\\41  /*x*/ 3', 0.5)).toBe('a\\41 /*x*/ 2');
  });

  test('a / and a * are written apart, so the writer opens no comment (Sol, Opus, Fable, moot round 4)', () => {
    // Each midpoint was written with a /*, which a fresh read takes for a
    // comment, so it no longer matched its end; both browsers read back
    // only 2px from such a custom property.
    for (const [a, b, mid] of [
      ['1px / * 2px', '3px / * 4px', '2px/ * 3px'],
      ['a / *b 1', 'a / *b 3', 'a/ *b 2'],
      ['1/ *a*/2', '3/ *a*/4', '2/ *a*/3'],
    ] as const) {
      const v = interpolate(parseString(a), parseString(b), 0.5);
      expect(formatValue(v)).toBe(mid);
      expect(match(mid, b)).toBe(true);
      expect(formatInCalc(v)).not.toMatch(/\/\*/);
    }
    // An escaped / opens no comment, and is written as given.
    expect(at('a\\/*b 1', 'a\\/*b 3', 0.5)).toBe('a\\/*b 2');
    // A / after an escaped backslash is not escaped, and is written apart
    // from the *; the backslashes are counted as tokens are written.
    expect(at('a\\\\/ *b 1', 'a\\\\/ *b 3', 0.5)).toBe('a\\\\/ *b 2');
    expect(at('a\\\\\\/*b 1', 'a\\\\\\/*b 3', 0.5)).toBe('a\\\\\\/*b 2');
  });

  test('a colour function with a comment in it is one opaque token (Astra, Sol, moot round 7)', () => {
    // 6b7cc31 read the comment as white space, and 8ae3d64 to fc5f927
    // matched the comments and tweened the numbers: with calc() in it
    // 6b7cc31 wrote purple half way, as fc5f927 did without it.
    for (const [a, b] of [
      ['rgb(calc(255) /*a*/ 0 0 / 0)', 'rgb(calc(0) /*b*/ 0 255 / 1)'],
      ['rgb(255 /*from*/ 0 0 / 0)', 'rgb(0 /*to*/ 0 255 / 1)'],
      ['x rgb(255 /*a*/ 0 0) 1px', 'x rgb(0 /*a*/ 0 255) 3px'],
      ['rgb(255 /*a*/ 0 0)', 'red'],
    ] as const) {
      expect(compatible(parseString(a), parseString(b)), a).toBe(false);
    }
    // Not a colour, and nothing in it a number, at the top level or in a
    // larger value; a value of one is structured, so a pair that differs
    // is a mismatch, not a switch.
    for (const v of [
      'rgb(255 /*from*/ 0 0 / 0)',
      'rgb(1 /*a*/\u00a02 3)',
      'hsl(0 /*a*/ 100% 50%)',
      'color(/**/srgb 1 0 0)',
      'rgb(255 /* ) */ 0 0)',
      'rgb(1 2 3 /*)',
    ]) {
      expect(parseString(v), v).toEqual({
        type: 'struct',
        tokens: [{ k: 'str', s: v, commented: true }],
        text: v,
      });
    }
    expect(tokenize('1px rgb(calc(255) /*a*/ 0 0) 2px')).toEqual([
      { k: 'num', n: 1, unit: 'px' },
      { k: 'str', s: ' ' },
      { k: 'str', s: 'rgb(calc(255) /*a*/ 0 0)', commented: true },
      { k: 'str', s: ' ' },
      { k: 'num', n: 2, unit: 'px' },
    ]);
    // The same text matches, and is written as given.
    expect(at('1px rgb(255 /*a*/ 0 0)', '3px rgb(255 /*a*/ 0 0)', 0.5)).toBe(
      '2px rgb(255 /*a*/ 0 0)'
    );
    // Only a function by the one name rule: `@rgb(` is an at-keyword and a
    // block, `xrgb(` and `åRGB(` other functions, so their numbers tween
    // as on main (Astra, moot round 8).
    expect(at('@rgb(1 /*units*/)', '@rgb(3 /*units*/)', 0.5)).toBe(
      '@rgb(2 /*units*/)'
    );
    expect(at('#rgb(1 /*u*/)', '#rgb(3 /*u*/)', 0.5)).toBe('#rgb(2 /*u*/)');
    expect(at('xrgb(1 /*u*/)', 'xrgb(3 /*u*/)', 0.5)).toBe('xrgb(2 /*u*/)');
    expect(at('åRGB(1 /*u*/)', 'åRGB(3 /*u*/)', 0.5)).toBe('åRGB(2 /*u*/)');
    // A comment in a string or a url() in it is none, and a colour
    // function without one is as before.
    expect(
      tokenize('rgb("/*") rgb(url(a/*) 1 2)').some((t) => 'commented' in t)
    ).toBe(false);
    expect(tokenize('rgb(255 0 0) /**/')[0]).toEqual({
      k: 'color',
      c: { r: 1, g: 0, b: 0, alpha: 1 },
      text: 'rgb(255 0 0)',
    });
  });

  test('a capture past the bound keeps path data in its other path()s (Sol, moot round 2)', () => {
    // Half way (ease 50) from path("M0 0") path("M0 0L0 0") to
    // path("M0 1e37") path("M0 0L10.2 10.2"): the first path() is past
    // ±1e38, no path data, and the second, read again from the text, is.
    const mid = interpolate(
      parseString('path("M0 0") path("M0 0L0 0")'),
      parseString('path("M0 1e37") path("M0 0L10.2 10.2")'),
      50
    );
    expect(formatValue(mid)).toBe('path("M0 5e+38") path("M0 0L510 510")');
    const end = parseString('path("M0 5e+38") path("M0 0L620 620")');
    expect(compatible(mid, end)).toBe(true);
    expect(formatValue(interpolate(mid, end, 0.5))).toBe(
      'path("M0 5e+38") path("M0 0L565 565")'
    );
  });

  test('flags that differ in a value of several path()s name which (Astra, moot round 1)', () => {
    expect(
      arcFlagsWhose(
        parseString('path("M0 0") path("M0 0A5 5 0 0 0 1 2")'),
        parseString('path("M0 0") path("M0 0A5 5 0 0 1 1 2")')
      )
    ).toBe("their 2nd path()'s");
    // Counting every path() written, one that does not parse included.
    expect(
      arcFlagsWhose(
        parseString('path("bad") path("M0 0A5 5 0 0 0 1 2")'),
        parseString('path("bad") path("M0 0A5 5 0 1 0 1 2")')
      )
    ).toBe("their 2nd path()'s");
    // One path, or none: theirs.
    expect(
      arcFlagsWhose(
        parseString('path("M0 0A5 5 0 0 0 1 2")'),
        parseString('path("M0 0A5 5 0 0 1 1 2")')
      )
    ).toBe('their');
    expect(
      arcFlagsWhose(
        parseString('M0 0A5 5 0 0 0 1 2'),
        parseString('M0 0A5 5 0 0 1 1 2')
      )
    ).toBe('their');
  });

  test('why paths differ reads only values that can hold path data', () => {
    let calls = 0;
    const counter: Value = {
      type: 'number',
      n: 5,
      format: () => {
        calls++;
        throw new Error('format');
      },
    };
    expect(pathCommandsDiffer(counter, parseString('abc'))).toBe(null);
    expect(pathCommandsDiffer(parseString('M0 0L1 1'), counter)).toBe(null);
    expect(calls).toBe(0);
  });

  test('between the ends it is written as a morph is: one space between numbers, none before a command', () => {
    expect(
      at('M 0,0 L 10,10 C 1,2,3,4,5,6 z', 'M0 0L20 20C1 2 3 4 5 6Z', 0.5)
    ).toBe('M0 0L15 15C1 2 3 4 5 6Z');
    // Flags are kept apart from the number after them.
    expect(at('M0 0a2 2 0 012-2', 'M0 0a4 4 0 014-4', 0.5)).toBe(
      'M0 0a3 3 0 0 1 3 -3'
    );
    // So the written value is path data at every step, overshoot included.
    const v = interpolate(
      parseString('M0 0L10-5'),
      parseString('M0 0L10+5'),
      1.5
    );
    expect(formatValue(v)).toBe('M0 0L10 10');
  });
});

describe("a length's units are own keys, never Object.prototype's (#1, proto options review, Sol, Fable)", () => {
  // A length's terms are keyed by the author's unit. On a plain record a
  // unit named `constructor` read the Object function as its term (5px to
  // 10constructor was calc(2.5px + NaNconstructor)), and a key added to
  // Object.prototype was read as a term of every length that had none.
  const written = (v: Value) => formatValue(withoutText(v));

  /**
   * Runs `body` with `Object.prototype[key]` set to `n` (or to the property
   * `desc` gives), then takes it back.
   */
  const polluted = (
    key: string,
    n: number | PropertyDescriptor,
    body: () => void
  ) => {
    const had = Object.getOwnPropertyDescriptor(Object.prototype, key);
    Object.defineProperty(
      Object.prototype,
      key,
      typeof n === 'number'
        ? { value: n, writable: true, enumerable: false, configurable: true }
        : { configurable: true, ...n }
    );
    try {
      body();
    } finally {
      if (had) Object.defineProperty(Object.prototype, key, had);
      else delete (Object.prototype as Record<string, unknown>)[key];
    }
  };

  test('5px to 10constructor interpolates the constructor term as a number', () => {
    const v = interpolate(
      parseString('5px'),
      parseString('10constructor'),
      0.5
    );
    expect(finiteValue(v)).toBe(true);
    expect(formatValue(v)).toBe('calc(2.5px + 5constructor)');
    expect(
      formatValue(
        interpolate(parseString('10constructor'), parseString('5px'), 0.5)
      )
    ).toBe('calc(5constructor + 2.5px)');
  });

  test('calc(1constructor + 2px) parses, as calc(1foo + 2px) does', () => {
    for (const [s, out] of [
      ['calc(1constructor + 2px)', 'calc(1constructor + 2px)'],
      ['calc(1constructor + 2constructor)', '3constructor'],
      ['calc(1foo + 2px)', 'calc(1foo + 2px)'],
    ] as const) {
      const v = parseString(s);
      expect(v.type, s).toBe('length');
      expect(finiteValue(v), s).toBe(true);
      expect(written(v), s).toBe(out);
    }
  });

  test('add and a relative value sum a constructor term as a number', () => {
    const d = interpolate(
      parseString('0px'),
      parseString('10constructor'),
      0.5
    );
    const r = addValue(parseString('5px'), d, false);
    expect(finiteValue(r)).toBe(true);
    expect(written(r)).toBe('calc(5px + 5constructor)');
    const o = offsetValue(parseString('5px'), parseString('2constructor'), -1);
    expect(written(o!)).toBe('calc(5px - 2constructor)');
  });

  test('with Object.prototype.px set, calc(1px + 2px) reads 3px', () => {
    polluted('px', 10, () => {
      const v = parseString('calc(1px + 2px)');
      expect(numberOf(v)).toBe(3);
      expect(written(v)).toBe('3px');
    });
  });

  test('with Object.prototype.px or .em set, a length with no such term reads none', () => {
    polluted('px', 10, () => {
      expect(
        formatValue(interpolate(parseString('5px'), parseString('10px'), 0.5))
      ).toBe('7.5px');
      // 5em has no px term, and 10% none either.
      expect(
        formatValue(interpolate(parseString('5em'), parseString('10%'), 0.5))
      ).toBe('calc(2.5em + 5%)');
      expect(
        written(addValue(parseString('5em'), parseString('2%'), false))
      ).toBe('calc(5em + 2%)');
    });
    polluted('em', 10, () => {
      expect(
        formatValue(interpolate(parseString('5px'), parseString('10em'), 0.5))
      ).toBe('calc(2.5px + 5em)');
      expect(
        written(addValue(parseString('5px'), parseString('2em'), false))
      ).toBe('calc(5px + 2em)');
    });
  });

  test('every length built has terms without Object.prototype in the chain, in order', () => {
    const lengths = [
      parseString('5px'),
      parseString('calc(1em + 2px)'),
      interpolate(parseString('5px'), parseString('10em'), 0.5),
      addValue(parseString('5px'), parseString('2em'), false),
      offsetValue(parseString('5px'), parseString('2em'), -1)!,
      clampNegative(parseString('calc(1em - 2px)')),
      parseValue(5, 'length'),
      parseValue('0', 'length'),
      mappedValue(5, '%'),
      neutral(parseString('5px'), false),
    ];
    for (const v of lengths) {
      expect(v.type).toBe('length');
      if (v.type !== 'length') continue;
      expect(Object.prototype.isPrototypeOf(v.terms)).toBe(false);
      expect('constructor' in v.terms).toBe(false);
    }
    expect(written(lengths[1]!)).toBe('calc(1em + 2px)');
    expect(written(lengths[3]!)).toBe('calc(5px + 2em)');
    expect(written(lengths[5]!)).toBe('1em');
  });

  // The terms records are not plain objects, so writing a term never meets
  // a key on Object.prototype: own-key reads alone would still write into
  // a plain record through an inherited setter or read-only key.
  test('with a read-only Object.prototype.em, 5px to 10em writes calc(2.5px + 5em) at 50%', () => {
    polluted('em', { value: 10, writable: false }, () => {
      expect(
        formatValue(interpolate(parseString('5px'), parseString('10em'), 0.5))
      ).toBe('calc(2.5px + 5em)');
      expect(written(parseString('calc(1em + 2px + 1em)'))).toBe(
        'calc(2em + 2px)'
      );
    });
  });

  test('with a read-only Object.prototype.constructor, calc(1constructor + 2px) parses', () => {
    polluted('constructor', { value: Object, writable: false }, () => {
      const v = parseString('calc(1constructor + 2px)');
      expect(v.type).toBe('length');
      expect(written(v)).toBe('calc(1constructor + 2px)');
    });
  });

  test('with an accessor Object.prototype.px, 5px to 10px writes 7.5px', () => {
    polluted(
      'px',
      {
        get: () => 10,
        set: () => {},
      },
      () => {
        expect(
          formatValue(interpolate(parseString('5px'), parseString('10px'), 0.5))
        ).toBe('7.5px');
        expect(written(parseString('calc(1px + 2px)'))).toBe('3px');
      }
    );
  });

  test('a length built elsewhere with a plain record reads only its own units', () => {
    // mix and sum read a unit by key, after asLength copies a plain record.
    const a: Value = { type: 'length', terms: { px: 5 } };
    polluted('em', 10, () => {
      expect(formatValue(interpolate(a, parseString('10em'), 0.5))).toBe(
        'calc(2.5px + 5em)'
      );
      expect(written(addValue(a, parseString('2em'), false))).toBe(
        'calc(5px + 2em)'
      );
    });
  });
});
