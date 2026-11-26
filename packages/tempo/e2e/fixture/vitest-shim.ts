/**
 * Just enough of vitest to run the page-writing test files in Chromium
 * (§6.18): `describe`, `test`, `afterEach` and the matchers those files use.
 * The runner page imports a test file, which registers its tests here, and
 * then runs them with `run()`.
 */

type Fn = () => unknown;

const tests: { name: string; fn: Fn }[] = [];
const afterHooks: Fn[] = [];
const prefix: string[] = [];

export function describe(name: string, fn: () => void): void {
  prefix.push(name);
  try {
    fn();
  } finally {
    prefix.pop();
  }
}

// A timeout, vitest's third argument, is accepted and not kept: the page has
// one, files.spec.ts's.
export function test(name: string, fn: Fn, _timeout?: number): void {
  tests.push({ name: [...prefix, name].join(' > '), fn });
}

/**
 * `test.each(rows)(name, fn)`: one test per row of arguments, its name with
 * each `%s` replaced by the next argument, as the files use it.
 */
test.each =
  <Row extends readonly unknown[]>(rows: readonly Row[]) =>
  (name: string, fn: (...args: Row) => unknown, _timeout?: number): void => {
    for (const row of rows) {
      let i = 0;
      test(
        name.replace(/%s/g, () => String(row[i++])),
        () => fn(...row)
      );
    }
  };

export const it = test;

export function afterEach(fn: Fn): void {
  afterHooks.push(fn);
}

/** Runs every registered test; returns each one's name and error, if any. */
export async function run(): Promise<{ name: string; error: string | null }[]> {
  const out: { name: string; error: string | null }[] = [];
  for (const t of tests) {
    let error: string | null = null;
    try {
      await t.fn();
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    }
    for (const h of afterHooks) {
      try {
        await h();
      } catch (e) {
        error ??= `afterEach: ${String(e)}`;
      }
    }
    out.push({ name: t.name, error });
  }
  return out;
}

function show(v: unknown): string {
  try {
    return typeof v === 'string'
      ? JSON.stringify(v)
      : (JSON.stringify(v) ?? String(v));
  } catch {
    return String(v);
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a)
      if (!b.has(k) || !deepEqual(v, b.get(k))) return false;
    return true;
  }
  const ka = Object.keys(a).filter((k) => (a as never)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as never)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as never)[k], (b as never)[k]));
}

function matchers(actual: unknown, negate: boolean) {
  const check = (ok: boolean, message: string) => {
    if (ok === negate) throw new Error(negate ? `not: ${message}` : message);
  };
  const thrown = (): unknown => {
    try {
      (actual as () => unknown)();
    } catch (e) {
      return e ?? new Error('thrown');
    }
    return undefined;
  };
  return {
    toBe(expected: unknown) {
      check(
        Object.is(actual, expected),
        `expected ${show(actual)} to be ${show(expected)}`
      );
    },
    toEqual(expected: unknown) {
      check(
        deepEqual(actual, expected),
        `expected ${show(actual)} to equal ${show(expected)}`
      );
    },
    toBeCloseTo(expected: number, digits = 2) {
      const ok = Math.abs((actual as number) - expected) < 10 ** -digits / 2;
      check(ok, `expected ${show(actual)} to be close to ${expected}`);
    },
    toContain(item: unknown) {
      const ok =
        typeof actual === 'string'
          ? actual.includes(item as string)
          : (actual as unknown[]).includes(item);
      check(ok, `expected ${show(actual)} to contain ${show(item)}`);
    },
    toBeUndefined() {
      check(actual === undefined, `expected ${show(actual)} to be undefined`);
    },
    toBeGreaterThan(n: number) {
      check((actual as number) > n, `expected ${show(actual)} to be > ${n}`);
    },
    toBeLessThan(n: number) {
      check((actual as number) < n, `expected ${show(actual)} to be < ${n}`);
    },
    toBeLessThanOrEqual(n: number) {
      check((actual as number) <= n, `expected ${show(actual)} to be <= ${n}`);
    },
    toHaveLength(n: number) {
      const len = (actual as { length: number }).length;
      check(len === n, `expected length ${len} to be ${n}`);
    },
    toMatch(re: RegExp | string) {
      const s = String(actual);
      const ok = typeof re === 'string' ? s.includes(re) : re.test(s);
      check(ok, `expected ${show(s)} to match ${String(re)}`);
    },
    toBeInstanceOf(type: abstract new (...args: never[]) => unknown) {
      check(
        actual instanceof type,
        `expected ${show(actual)} to be an instance of ${type.name}`
      );
    },
    toThrow(
      expected?: RegExp | string | (abstract new (...args: never[]) => unknown)
    ) {
      const e = thrown();
      if (e === undefined)
        return check(false, 'expected the function to throw');
      if (expected === undefined) return check(true, 'expected no throw');
      if (typeof expected === 'function')
        return check(
          e instanceof expected,
          `expected the error ${show(String(e))} to be an instance of ${expected.name}`
        );
      const msg = e instanceof Error ? e.message : String(e);
      const ok =
        typeof expected === 'string'
          ? msg.includes(expected)
          : expected.test(msg);
      check(ok, `expected the error ${show(msg)} to match ${String(expected)}`);
    },
  };
}

export function expect(actual: unknown) {
  return { ...matchers(actual, false), not: matchers(actual, true) };
}
