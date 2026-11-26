import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  chromium,
  expect,
  test,
  type Browser,
  type Page,
} from '@playwright/test';

// A NodeList or an HTMLCollection from an iframe's document fails
// instanceof this realm's constructors, so tempo took it as one target. It
// is told by the engine's brand check now (§4.3): this realm's built-in
// `length` getter accepts a list of either interface from any realm, and
// refuses a Proxy, a spoofed Symbol.toStringTag and an array without
// running any of their code. The getters are captured when tempo is
// loaded, so a page that replaces the global NodeList, a `length` getter
// or Function.prototype.toString afterwards changes nothing the brand
// check calls.

const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

interface Seen {
  /** Each case: the targets the function value saw, as labels, and n. */
  [name: string]: {
    targets: string[];
    n: number[];
    /** The traps a Proxy's handler saw while the tween was built. */
    buildTraps?: string[];
    /** The calls of a replaced getter while the tween was built. */
    shimCalls?: string[];
    /** What building or writing the tween threw. */
    error?: string;
  };
}

/**
 * What the page changes after tempo is loaded: nothing; the global
 * NodeList replaced by a class whose `length` getter prints as built in
 * through a Function.prototype.toString override (Sol); NodeList's and
 * HTMLCollection's `length` replaced by DOMTokenList's and
 * HTMLSelectElement's built-in getters (Sol, Opus).
 */
type Change = 'none' | 'global' | 'getters';

async function targetsSeen(page: Page, change: Change): Promise<Seen> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
  return page.evaluate((change: Change) => {
    type Tempo = typeof import('../src/index.ts');
    const { createProgram, fromTo } = (window as unknown as { tempo: Tempo })
      .tempo;
    const frame = document.createElement('iframe');
    document.getElementById('stage')!.append(frame);
    const doc = frame.contentDocument!;
    doc.body.innerHTML =
      '<i class="x" id="a"></i><i class="x" id="b"></i><i class="x" id="c"></i>';
    // An iframe's <select>, which HTMLSelectElement's getter accepts.
    if (change === 'getters')
      doc.body.insertAdjacentHTML(
        'beforeend',
        '<select id="s"><option id="o1"></option><option id="o2"></option></select>'
      );
    const shimCalls: string[] = [];
    if (change === 'global') {
      class Shim {
        get length(): number {
          shimCalls.push('length');
          // Reads the target, as Sol's shim did: a Proxy's get trap runs.
          return (this as unknown as { level?: unknown }).level === undefined
            ? 0
            : 2;
        }
      }
      const shimGet = Object.getOwnPropertyDescriptor(
        Shim.prototype,
        'length'
      )!.get!;
      const original = Function.prototype.toString;
      Function.prototype.toString = function (this: () => void) {
        return this === shimGet
          ? 'function get length() { [native code] }'
          : original.call(this);
      };
      (window as unknown as { NodeList: unknown }).NodeList = Shim;
    } else if (change === 'getters') {
      const swap = (to: object, from: object): void => {
        Object.defineProperty(to, 'length', {
          get: Object.getOwnPropertyDescriptor(from, 'length')!.get,
          configurable: true,
        });
      };
      swap(NodeList.prototype, DOMTokenList.prototype);
      swap(HTMLCollection.prototype, HTMLSelectElement.prototype);
      document.body.classList.add('tokens');
    }
    const label = (t: unknown): string => {
      const E = (frame.contentWindow as unknown as { Element: typeof Element })
        .Element;
      if (t instanceof E) return `#${t.id}`;
      if (t === null || typeof t !== 'object') return String(t);
      return Object.prototype.toString.call(t);
    };
    const traps: string[] = [];
    const proxied = new Proxy(doc.querySelectorAll('.x'), {
      get(t, k) {
        traps.push(`get ${String(k)}`);
        return Reflect.get(t, k) as unknown;
      },
      has(t, k) {
        traps.push(`has ${String(k)}`);
        return Reflect.has(t, k);
      },
      getOwnPropertyDescriptor(t, k) {
        traps.push(`getOwnPropertyDescriptor ${String(k)}`);
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
    });
    const [a, b] = [doc.getElementById('a'), doc.getElementById('b')];
    const all: [string, unknown][] = [
      ['querySelectorAll', doc.querySelectorAll('.x')],
      ['getElementsByClassName', doc.getElementsByClassName('x')],
      ['childNodes', doc.body.childNodes],
      ['proxy', proxied],
      ['spoof', { [Symbol.toStringTag]: 'NodeList', length: 2, 0: a, 1: b }],
      ['array', [a, b]],
      ['plain', { 0: a, 1: b }],
      ['classList', document.body.classList],
      ['select', doc.getElementById('s')],
    ];
    const names = {
      none: [
        'querySelectorAll',
        'getElementsByClassName',
        'childNodes',
        'proxy',
        'spoof',
        'array',
      ],
      global: ['querySelectorAll', 'proxy', 'plain'],
      getters: [
        'querySelectorAll',
        'getElementsByClassName',
        'classList',
        'select',
      ],
    }[change];
    const cases = all.filter(([name]) => names.includes(name));
    // Bind reads a plain object's property, and tempo takes an iframe's
    // element as one (it asks instanceof this realm's Element), so each
    // object that can come out as a target has one.
    for (const o of [...doc.querySelectorAll('.x'), ...cases.map((c) => c[1])])
      (o as { level?: number }).level = 0;
    const out: Seen = {};
    for (const [name, targets] of cases) {
      const seen: Seen[string] = { targets: [], n: [] };
      out[name] = seen;
      traps.length = 0;
      shimCalls.length = 0;
      try {
        const tween = fromTo(
          targets as never,
          { level: 0 },
          {
            level: (t: unknown, _i: number, n: number) => {
              seen.targets.push(label(t));
              seen.n.push(n);
              return 1;
            },
            duration: 100,
          }
        );
        seen.buildTraps = [...traps];
        if (change === 'global') seen.shimCalls = [...shimCalls];
        const p = createProgram();
        p.place(tween, { at: 0 });
        p.write(50);
      } catch (e) {
        seen.error = String(e);
      }
    }
    frame.remove();
    return out;
  }, change);
}

const BROWSERS: [string, string | undefined][] = [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
];

for (const [name, executablePath] of BROWSERS) {
  test.describe(name, () => {
    let browser: Browser | undefined;
    test.beforeAll(async () => {
      if (executablePath && existsSync(executablePath))
        browser = await chromium.launch({ executablePath });
    });
    test.afterAll(async () => {
      await browser?.close();
    });
    test.beforeEach(() => {
      test.skip(
        executablePath !== undefined && !existsSync(executablePath),
        `${name} not installed`
      );
    });

    async function seenAfter(
      page: Page,
      baseURL: string | undefined,
      change: Change
    ): Promise<Seen> {
      if (!browser) return targetsSeen(page, change);
      const own = await browser.newPage({ baseURL });
      try {
        return await targetsSeen(own, change);
      } finally {
        await own.close();
      }
    }
    const three = {
      targets: ['#a', '#b', '#c'],
      n: [3, 3, 3],
      buildTraps: [],
    };

    test("an iframe's NodeList and HTMLCollection are their elements; a Proxy of one, a spoofed Symbol.toStringTag and an array stay what they were", async ({
      page,
      baseURL,
    }) => {
      const seen = await seenAfter(page, baseURL, 'none');
      expect(seen.querySelectorAll).toEqual(three);
      expect(seen.getElementsByClassName).toEqual(three);
      expect(seen.childNodes).toEqual(three);
      // One target, as before, and the brand check ran none of its get,
      // has or getOwnPropertyDescriptor traps.
      expect(seen.proxy).toEqual({
        targets: ['[object NodeList]'],
        n: [1],
        buildTraps: [],
      });
      expect(seen.spoof).toEqual({
        targets: ['[object NodeList]'],
        n: [1],
        buildTraps: [],
      });
      expect(seen.array).toEqual({
        targets: ['#a', '#b'],
        n: [2, 2],
        buildTraps: [],
      });
    });

    test('a NodeList global replaced after load, its getter printing as built in through a Function.prototype.toString override, is never called (Sol)', async ({
      page,
      baseURL,
    }) => {
      const seen = await seenAfter(page, baseURL, 'global');
      expect(seen.querySelectorAll).toEqual({ ...three, shimCalls: [] });
      expect(seen.proxy).toEqual({
        targets: ['[object NodeList]'],
        n: [1],
        buildTraps: [],
        shimCalls: [],
      });
      expect(seen.plain).toEqual({
        targets: ['[object Object]'],
        n: [1],
        buildTraps: [],
        shimCalls: [],
      });
    });

    test("NodeList's and HTMLCollection's length replaced after load by DOMTokenList's and HTMLSelectElement's built-in getters make neither a list (Sol, Opus)", async ({
      page,
      baseURL,
    }) => {
      const seen = await seenAfter(page, baseURL, 'getters');
      expect(seen).toEqual({
        querySelectorAll: three,
        getElementsByClassName: three,
        classList: {
          targets: ['[object DOMTokenList]'],
          n: [1],
          buildTraps: [],
        },
        select: { targets: ['#s'], n: [1], buildTraps: [] },
      });
    });
  });
}
