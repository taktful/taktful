import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { trialStyles, type TrialStyle } from '../src/index.ts';
import { trialWatches, type TrialWatch } from '../src/animator.ts';

const made: Element[] = [];
afterEach(() => {
  for (const el of made.splice(0)) el.remove();
});

/** A connected element whose `style` attribute is `style` (null: none). */
const box = (style: string | null): HTMLDivElement => {
  const el = document.createElement('div');
  if (style !== null) el.setAttribute('style', style);
  document.body.append(el);
  made.push(el);
  return el;
};

describe('trialStyles()', () => {
  test.each([
    ['absent', null],
    ['empty', ''],
    ['present', 'color: red;  letter-spacing:2px'],
    ['a declaration the parser drops', 'colr: red; letter-spacing: 1px'],
    ['!important', 'letter-spacing: 3px !important'],
  ])(
    'writes the trial styles, and puts the style attribute back to the letter: %s',
    (_name, style: string | null) => {
      const el = box(style);
      const seen = trialStyles(el, { letterSpacing: '-1px', color: null }, () =>
        el.getAttribute('style')
      );
      expect(seen).toContain('letter-spacing: -1px');
      expect(seen).not.toContain('color');
      expect(el.getAttribute('style')).toBe(style);
      expect(el.hasAttribute('style')).toBe(style !== null);
    }
  );

  test('TrialStyle, exported, is the styles argument', () => {
    expectTypeOf<TrialStyle>().toEqualTypeOf<
      Readonly<Record<string, string | null>>
    >();
    const styles: TrialStyle = { width: '1px', color: null };
    expect(trialStyles(box(null), styles, () => 1)).toBe(1);
    expect(trialStyles([[box(null), styles]], () => 2)).toBe(2);
  });

  test('one element and its styles, or an iterable of [element, styles] pairs: returns what read returns', () => {
    const a = box(null);
    const b = box('width: 10px');
    expect(trialStyles(a, {}, () => 42)).toBe(42);
    const read = () => ({ a: a.style.width, b: b.style.width });
    const pairs: [Element, Record<string, string>][] = [
      [a, { width: '1px' }],
      [b, { width: '2px' }],
    ];
    expect(trialStyles(pairs, read)).toEqual({ a: '1px', b: '2px' });
    expect(trialStyles(new Map(pairs), read)).toEqual({ a: '1px', b: '2px' });
    function* gen() {
      yield* pairs;
    }
    expect(trialStyles(gen(), read)).toEqual({ a: '1px', b: '2px' });
    expect(trialStyles([], () => 'none')).toBe('none');
    expect(a.hasAttribute('style')).toBe(false);
    expect(b.getAttribute('style')).toBe('width: 10px');
  });

  test('keys: camelCase, kebab-case and custom properties, a prefix and cssFloat, in the order given', () => {
    const el = box(null);
    const set = vi.spyOn(el.style, 'setProperty');
    const removed = vi.spyOn(el.style, 'removeProperty');
    // Each value is taken on the clean declaration it is tried on (happy-dom
    // drops some of these).
    const proto = Object.getPrototypeOf(el.style) as CSSStyleDeclaration;
    const taken = vi.spyOn(proto, 'length', 'get').mockReturnValue(1);
    trialStyles(
      el,
      {
        letterSpacing: '-1px',
        'font-size': '10px',
        '--gap': '4px',
        '--camelCase': '1',
        WebkitTextStroke: '1px red',
        webkitLineClamp: '2',
        msTransform: 'none',
        cssFloat: 'left',
        marginInlineStart: null,
      },
      () => undefined
    );
    taken.mockRestore();
    expect(set.mock.calls.map(([p]) => p)).toEqual([
      'letter-spacing',
      'font-size',
      '--gap',
      '--camelCase',
      '-webkit-text-stroke',
      '-webkit-line-clamp',
      '-ms-transform',
      'float',
    ]);
    expect(removed.mock.calls.map(([p]) => p)).toContain('margin-inline-start');
  });

  test('null removes a property for the trial', () => {
    const el = box('width: 5px; color: red');
    const seen = trialStyles(el, { width: null }, () => [
      el.style.width,
      el.style.color,
    ]);
    expect(seen).toEqual(['', 'red']);
    expect(el.getAttribute('style')).toBe('width: 5px; color: red');
  });

  test.each([
    'transition',
    'transitionDuration',
    'transition-property',
    'transitionBehavior',
    'WebkitTransition',
    '-webkit-transition-delay',
  ])('a transition property (%s) throws before anything is written', (key) => {
    const el = box('width: 5px');
    const read = vi.fn();
    expect(() =>
      trialStyles(el, { width: '1px', [key]: 'width 1s' }, read)
    ).toThrow(
      `trialStyles(): ${key} for div is a transition property, and a trial may not change transitions`
    );
    expect(read).not.toHaveBeenCalled();
    expect(el.getAttribute('style')).toBe('width: 5px');
  });

  test('a value that is not a string or null, a property or an element named twice, and a missing read throw before anything is written', () => {
    const el = box(null);
    const read = vi.fn();
    expect(() =>
      trialStyles(el, { width: 10 as unknown as string }, read)
    ).toThrow('trialStyles(): width for div is a number');
    expect(() =>
      trialStyles(el, { letterSpacing: '1px', 'letter-spacing': '2px' }, read)
    ).toThrow('trialStyles(): letter-spacing is named twice for div');
    expect(() =>
      trialStyles(
        [
          [el, { width: '1px' }],
          [el, { height: '1px' }],
        ],
        read
      )
    ).toThrow('trialStyles(): div is named twice');
    // The form before the styles came first.
    expect(() =>
      trialStyles(el, read as unknown as Record<string, string>, read)
    ).toThrow('trialStyles(): the styles for div are a function');
    expect(() =>
      (trialStyles as (...a: unknown[]) => unknown)(el, { width: '1px' })
    ).toThrow('trialStyles(): read is missing');
    expect(() =>
      trialStyles([el] as unknown as [Element, Record<string, string>][], read)
    ).toThrow('name each element with its styles');
    expect(read).not.toHaveBeenCalled();
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('a value the browser drops throws, with nothing written', () => {
    const el = box('width: 5px');
    expect(() =>
      trialStyles(el, { width: '1px', letterSpacing: 'wide' }, () => 1)
    ).toThrow(
      "trialStyles(): div doesn't take letter-spacing: wide (the browser dropped it)"
    );
    expect(el.getAttribute('style')).toBe('width: 5px');
  });

  test('each value is tried on a clean declaration: one the browser drops throws before anything is written, though the property is inline already (Sol, round 4)', () => {
    const el = box('letter-spacing: 2px; width: 20px');
    const enter = vi.fn(() => undefined);
    const watch: TrialWatch = { enter };
    trialWatches().add(watch);
    const set = vi.spyOn(el.style, 'setProperty');
    const read = vi.fn();
    try {
      expect(() => trialStyles(el, { letterSpacing: '-1.5' }, read)).toThrow(
        "trialStyles(): div doesn't take letter-spacing: -1.5 (the browser dropped it)"
      );
      for (const value of ['40px !important', '40px!IMPORTANT']) {
        expect(() => trialStyles(el, { width: value }, read)).toThrow(
          `trialStyles(): div doesn't take width: ${value} (the browser dropped it), so the read would not see it. Give a value the property takes, without !important`
        );
      }
      expect(() =>
        trialStyles(el, { '--gap': '4px !important' }, read)
      ).toThrow("doesn't take --gap: 4px !important");
    } finally {
      trialWatches().delete(watch);
    }
    expect(read).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(el.getAttribute('style')).toBe('letter-spacing: 2px; width: 20px');
  });

  test('each style is written !important, and read sees it so', () => {
    const el = box('width: 5px !important; color: red');
    const set = vi.spyOn(el.style, 'setProperty');
    const seen = trialStyles(el, { width: '1px', '--gap': '2px' }, () => [
      el.style.getPropertyValue('width'),
      el.style.getPropertyPriority('width'),
      el.style.getPropertyPriority('--gap'),
    ]);
    expect(seen).toEqual(['1px', 'important', 'important']);
    expect(set.mock.calls).toEqual([
      ['width', '1px', 'important'],
      ['--gap', '2px', 'important'],
    ]);
    expect(el.getAttribute('style')).toBe('width: 5px !important; color: red');
  });

  test('an !important rule from a :host rule on a property the trial sets throws before anything is written; one on an element inside does not', () => {
    const host = box(null);
    host.className = 'h';
    const shadow = host.attachShadow({ mode: 'open' });
    // In adopted sheets: happy-dom has no styleSheets on a shadow root (the
    // browser tests use <style>).
    const sheet = (css: string) => {
      const s = new CSSStyleSheet();
      s.replaceSync(css);
      return s;
    };
    shadow.innerHTML = '<slot></slot><i class="in"></i>';
    shadow.adoptedStyleSheets = [
      sheet(
        ':host(.h) { width: 1px !important; } :host .in, :host > b { height: 1px !important; }'
      ),
      sheet('::slotted(span) { letter-spacing: 1px !important; }'),
    ];
    const span = document.createElement('span');
    host.append(span);
    const read = vi.fn(() => 1);
    expect(() => trialStyles(host, { width: '2px' }, read)).toThrow(
      'trialStyles(): an !important rule from a shadow root outranks the trial on div.h (width in ":host(.h)", in the shadow root of div.h), so the read would not see the trial. Drop the !important from it'
    );
    // happy-dom has no assignedSlot: ::slotted is the browser tests'.
    if (span.assignedSlot) {
      expect(() => trialStyles(span, { letterSpacing: '2px' }, read)).toThrow(
        'trialStyles(): an !important rule from a shadow root outranks the trial on span (letter-spacing in "::slotted(span)", in the shadow root of div.h)'
      );
    }
    expect(read).not.toHaveBeenCalled();
    expect(host.hasAttribute('style')).toBe(false);
    expect(span.hasAttribute('style')).toBe(false);
    expect(trialStyles(host, { height: '2px', width: null }, read)).toBe(1);
    expect(trialStyles(span, { width: '2px' }, read)).toBe(1);
  });

  test('!important inside a quoted string is only text (Opus, round 5)', () => {
    const el = box(null);
    const read = vi.fn(() => 1);
    expect(trialStyles(el, { '--label': '"a !important b"' }, read)).toBe(1);
    expect(trialStyles(el, { content: "'!important'" }, read)).toBe(1);
  });

  test('read only reads: a write to a named element, put back or not, throws with the styles put back', () => {
    const el = box('width: 5px');
    expect(() =>
      trialStyles(el, { width: '1px' }, () => {
        el.style.color = 'red';
      })
    ).toThrow(
      /read changed the style of div; trialStyles\(\) writes the trial, and read only reads/
    );
    expect(el.getAttribute('style')).toBe('width: 5px');
    expect(() =>
      trialStyles(el, { width: '1px' }, () => {
        el.style.color = 'red';
        el.style.removeProperty('color');
      })
    ).toThrow(
      'trialStyles(): read changed the page (style on div); trialStyles() writes the trial, and read only reads'
    );
    expect(el.getAttribute('style')).toBe('width: 5px');
  });

  test('read only reads: a write elsewhere in the root throws too, even put back', () => {
    const el = box(null);
    const side = box(null);
    side.className = 'side';
    expect(() =>
      trialStyles(el, { width: '1px' }, () => {
        side.classList.add('x');
        side.classList.remove('x');
        el.append(document.createElement('b'));
        el.lastChild!.remove();
      })
    ).toThrow(
      'trialStyles(): read changed the page (class on div.side, children of div)'
    );
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('a throw in read: thrown, with the styles put back', () => {
    const el = box('color: blue');
    const error = new Error('read failed');
    expect(() =>
      trialStyles(el, { color: 'red' }, () => {
        throw error;
      })
    ).toThrow(error);
    expect(el.getAttribute('style')).toBe('color: blue');
  });

  test('calls nest: each puts back what it found; a nested trial’s own writes are not the outer read’s', () => {
    const el = box('width: 5px');
    const inner = trialStyles(el, { width: '10px' }, () => {
      const nested = trialStyles(el, { width: '20px' }, () => el.style.width);
      // The inner one put back the outer trial's style.
      expect(el.style.width).toBe('10px');
      return nested;
    });
    expect(inner).toBe('20px');
    expect(el.getAttribute('style')).toBe('width: 5px');
  });

  test('a nested trial’s read that writes an element of the outer trial fails both', () => {
    const el = box(null);
    const other = box(null);
    expect(() =>
      trialStyles(el, { width: '10px' }, () =>
        trialStyles(other, { width: '1px' }, () => {
          el.style.color = 'red';
          el.style.removeProperty('color');
        })
      )
    ).toThrow(/read changed the page \(style on div\)/);
    expect(el.hasAttribute('style')).toBe(false);
    expect(other.hasAttribute('style')).toBe(false);
  });

  test('a thenable from read throws, with the styles put back', () => {
    const el = box(null);
    expect(() =>
      trialStyles(el, { width: '1px' }, () => Promise.resolve(1))
    ).toThrow(/read returned a thenable/);
    expect(() => trialStyles(el, {}, () => ({ then() {} }))).toThrow(
      /read returned a thenable/
    );
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('a then getter on what read returns is watched like read: a write it makes and puts back throws (Sol, round 4)', () => {
    const el = box(null);
    const side = box(null);
    side.className = 'side';
    let gets = 0;
    expect(() =>
      trialStyles(el, { width: '1px' }, () => ({
        get then() {
          gets++;
          side.classList.add('x');
          side.classList.remove('x');
          return undefined;
        },
      }))
    ).toThrow(
      'trialStyles(): read changed the page (class on div.side); trialStyles() writes the trial, and read only reads'
    );
    expect(gets).toBe(1);
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('an element not in the document, or without an inline style, throws before read runs', () => {
    const el = document.createElement('span');
    let ran = false;
    expect(() =>
      trialStyles(
        [
          [box(null), {}],
          [el, {}],
        ],
        () => (ran = true)
      )
    ).toThrow(/span is not in the document/);
    const plain = document.createElementNS('urn:x', 'thing');
    document.body.append(plain);
    made.push(plain);
    expect(() => trialStyles(plain, {}, () => (ran = true))).toThrow(
      'trialStyles(): thing has no inline style to write a trial in'
    );
    expect(ran).toBe(false);
  });

  test('a watch is told of the trial before the styles are written, and its exit runs after the put-back; its error replaces the result', () => {
    const el = box('width: 5px');
    const log: string[] = [];
    const watch: TrialWatch = {
      enter(elements) {
        log.push(`enter ${elements.length} ${el.getAttribute('style')}`);
        return () => {
          log.push(`exit ${el.getAttribute('style')}`);
          throw new Error('watch failed');
        };
      },
    };
    trialWatches().add(watch);
    try {
      expect(() => trialStyles(el, { width: '1px' }, () => 1)).toThrow(
        'watch failed'
      );
    } finally {
      trialWatches().delete(watch);
    }
    expect(log).toEqual(['enter 1 width: 5px', 'exit width: 5px']);
  });

  test('the registry is shared through the window', () => {
    expect(trialWatches()).toBe(
      (globalThis as Record<symbol, unknown>)[Symbol.for('taktful.trialStyles')]
    );
  });
});

/** A CSS transition as getAnimations() reports it, on `target`. */
const transition = (property: string, target: Element) =>
  ({ transitionProperty: property, effect: { target } }) as never;

// happy-dom starts no CSS transitions: these report the ones a browser
// would (the Playwright tests start real ones).
describe('trialStyles() checks the transitions the browser reports', () => {
  /** `getAnimations` on the document, from `at()`'s answer per call. */
  const reporting = (at: (call: number) => Animation[]) => {
    let call = 0;
    const real = document.getAnimations;
    document.getAnimations = () => at(call++);
    return () => {
      document.getAnimations = real;
    };
  };

  test('one the trial styles start throws before read runs, with the styles put back; a CSS animation or a Web Animation does not', () => {
    const el = box(null);
    el.className = 'title';
    const web = { effect: { target: el } } as never;
    const css = { animationName: 'pulse', effect: { target: el } } as never;
    const started = transition('letter-spacing', el);
    const restore = reporting((call) =>
      call === 0 ? [web] : [web, css, started]
    );
    const read = vi.fn();
    try {
      expect(() => trialStyles(el, { letterSpacing: '-1px' }, read)).toThrow(
        'trialStyles(): writing the trial styles started a CSS transition on letter-spacing of div.title, so the read would see it mid-way. An !important transition outranks the hold'
      );
    } finally {
      restore();
    }
    expect(read).not.toHaveBeenCalled();
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('one running inside a named element after the styles are written throws; one running elsewhere does not', () => {
    const el = box(null);
    const child = document.createElement('b');
    el.append(child);
    const side = box(null);
    side.className = 'side';
    const inside = transition('opacity', child);
    const elsewhere = transition('width', side);
    let report = [inside, elsewhere];
    const restore = reporting(() => report);
    try {
      expect(() => trialStyles(el, { width: '1px' }, () => 1)).toThrow(
        'trialStyles(): a CSS transition on opacity of b is running inside the elements named, and the trial styles did not cancel it'
      );
      report = [elsewhere];
      expect(trialStyles(el, { width: '1px' }, () => 2)).toBe(2);
    } finally {
      restore();
    }
  });

  test('one the put-back starts throws after read, with the styles put back', () => {
    const el = box(null);
    const side = box(null);
    side.className = 'm';
    const restore = reporting((call) =>
      call < 2 ? [] : [transition('width', side)]
    );
    try {
      expect(() => trialStyles(el, { color: 'red' }, () => 1)).toThrow(
        'trialStyles(): putting the styles back started a CSS transition on width of div.m: an !important transition outranks the hold at zero'
      );
    } finally {
      restore();
    }
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('one the put-back starts after read threw: both errors, read’s first and as it was (Opus, round 4)', () => {
    const el = box(null);
    const side = box(null);
    side.className = 'm';
    const restore = reporting((call) =>
      call < 2 ? [] : [transition('width', side)]
    );
    const error = new Error('read failed', { cause: 'its own' });
    let thrown: unknown;
    try {
      trialStyles(el, { color: 'red' }, () => {
        throw error;
      });
    } catch (e) {
      thrown = e;
    } finally {
      restore();
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    const { errors, message } = thrown as AggregateError;
    expect(message).toBe(
      'trialStyles(): read failed; and putting the styles back started a CSS transition on width of div.m: an !important transition outranks the hold at zero. Drop the !important from it'
    );
    expect(errors[0]).toBe(error);
    expect(error.cause).toBe('its own');
    expect((errors[1] as Error).message).toMatch(
      /^trialStyles\(\): putting the styles back started a CSS transition on width of div\.m/
    );
    expect(el.hasAttribute('style')).toBe(false);
  });

  test('a put-back failure keeps a read error with no string form', () => {
    const el = box(null);
    const error = Object.create(null);
    const restore = reporting((call) =>
      call < 2 ? [] : [transition('width', el)]
    );
    // Isolate the hold in case the put-back throws before releasing it.
    const view = window as unknown as Record<symbol, unknown>;
    const hold = view[HOLD];
    const sheets = [...document.adoptedStyleSheets];
    delete view[HOLD];
    let thrown: unknown;
    try {
      trialStyles(el, { color: 'red' }, () => {
        throw error;
      });
    } catch (e) {
      thrown = e;
    } finally {
      restore();
      document.adoptedStyleSheets = sheets;
      view[HOLD] = hold;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    const { errors, message } = thrown as AggregateError;
    expect(errors[0]).toBe(error);
    expect(message).toContain(
      'a thrown object whose message cannot be read; and putting the styles back'
    );
  });

  test('one started outside the held roots is named so', () => {
    // A graphic in a shadow root, nothing slotted in: the document is
    // checked, not held.
    const host = box(null);
    const root = host.attachShadow({ mode: 'open' });
    const el = document.createElement('div');
    root.append(el);
    const page = box(null);
    page.className = 'page';
    const restore = reporting((call) =>
      call === 0 ? [] : [transition('width', page)]
    );
    try {
      expect(() => trialStyles(el, { width: '1px' }, () => 1)).toThrow(
        /started a CSS transition on width of div\.page, so the read would see it mid-way\. It is outside the roots trialStyles\(\) holds/
      );
    } finally {
      restore();
    }
  });
});

const HOLD = Symbol.for('taktful.trialStyles.hold');
/** The window's shared sheet, made at the first trial. */
const heldSheet = (): CSSStyleSheet => {
  trialStyles(box(null), {}, () => undefined);
  return (window as unknown as Record<symbol, { sheet: CSSStyleSheet }>)[HOLD]!
    .sheet;
};
/** How many times `sheet` is in `root`'s adopted sheets. */
const times = (root: Document | ShadowRoot, sheet: CSSStyleSheet) =>
  root.adoptedStyleSheets.filter((s) => s === sheet).length;

// The sheet that holds CSS transitions at zero while read runs. happy-dom
// has constructed sheets, so it is adopted and taken away here as in a
// browser; it computes no transitions, so what it holds is the browser
// tests' (packages/vite e2e).
describe('trialStyles() holds CSS transitions at zero', () => {
  test('one sheet per window, a rule for the element and each pseudo-element, at zero, !important', () => {
    const sheet = heldSheet();
    expect(heldSheet()).toBe(sheet);
    const rules = [...sheet.cssRules].map((r) => r.cssText);
    expect(rules.length).toBeGreaterThanOrEqual(1);
    for (const rule of rules) {
      expect(rule).toMatch(/^:is\(\*, (#t){8}\)/);
      expect(rule).toMatch(/transition-duration: 0s !important/);
      expect(rule).toMatch(/transition-delay: 0s !important/);
    }
  });

  test('adopted in the document while read runs, and taken away by identity after, the author’s sheets left in their order', () => {
    const sheet = heldSheet();
    const el = box(null);
    const mine = new CSSStyleSheet();
    const theirs = new CSSStyleSheet();
    document.adoptedStyleSheets = [mine];
    try {
      const seen = trialStyles(el, {}, () => {
        const during = times(document, sheet);
        // A script adds a sheet after the held one inside read.
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, theirs];
        return during;
      });
      expect(seen).toBe(1);
      expect(document.adoptedStyleSheets).toEqual([mine, theirs]);
    } finally {
      document.adoptedStyleSheets = [];
    }
  });

  test('nested trials adopt it once and take it away at the outermost exit, a throw included', () => {
    const sheet = heldSheet();
    const el = box(null);
    const log: number[] = [];
    let sets = 0;
    let owner = Object.getPrototypeOf(document) as object | null;
    while (
      owner &&
      !Object.getOwnPropertyDescriptor(owner, 'adoptedStyleSheets')
    ) {
      owner = Object.getPrototypeOf(owner) as object | null;
    }
    const real = Object.getOwnPropertyDescriptor(owner!, 'adoptedStyleSheets')!;
    Object.defineProperty(document, 'adoptedStyleSheets', {
      configurable: true,
      get: () => real.get!.call(document) as CSSStyleSheet[],
      set: (value: CSSStyleSheet[]) => {
        sets++;
        real.set!.call(document, value);
      },
    });
    try {
      trialStyles(el, {}, () => {
        log.push(times(document, sheet));
        expect(() =>
          trialStyles(el, {}, () => {
            log.push(times(document, sheet));
            trialStyles(el, {}, () => log.push(times(document, sheet)));
            log.push(times(document, sheet));
            throw new Error('inner');
          })
        ).toThrow('inner');
        log.push(times(document, sheet));
      });
    } finally {
      delete (document as unknown as Record<string, unknown>)
        .adoptedStyleSheets;
    }
    expect(log).toEqual([1, 1, 1, 1, 1]);
    expect(times(document, sheet)).toBe(0);
    // Once on, once off.
    expect(sets).toBe(2);
  });

  test('adopted in the roots of the named elements’ flat subtrees: their own, each open shadow root under them, and a root above only where an element of it is slotted in', () => {
    const sheet = heldSheet();
    const outer = box(null);
    const outerRoot = outer.attachShadow({ mode: 'open' });
    const el = document.createElement('div');
    outerRoot.append(el);
    const inner = document.createElement('i');
    el.append(inner);
    const innerRoot = inner.attachShadow({ mode: 'open' });
    innerRoot.append(document.createElement('b'));
    const beside = box(null).attachShadow({ mode: 'open' });
    beside.append(document.createElement('b'));
    const roots = [document, outerRoot, innerRoot, beside];
    const seen = () => roots.map((r) => times(r, sheet));
    // Nothing slotted: the page is not held.
    expect(trialStyles(el, {}, seen)).toEqual([0, 1, 1, 0]);
    // A child of the outer host, slotted into a slot under the named element.
    el.append(document.createElement('slot'));
    const slotted = document.createElement('b');
    outer.append(slotted);
    expect(trialStyles(el, {}, seen)).toEqual([1, 1, 1, 0]);
    // A light child of the host not slotted under the named element: not.
    slotted.slot = 'elsewhere';
    expect(trialStyles(el, {}, seen)).toEqual([0, 1, 1, 0]);
    for (const r of roots) expect(times(r, sheet)).toBe(0);
  });

  test('a slot slotted into another slot is followed', () => {
    const sheet = heldSheet();
    // page > h1 { r1: h0 { <slot> s0 } } ; h0 { r0: named { <slot> s1 } }
    // s0 is slotted into s1, and h1's child (in the page) into s0.
    const h1 = box(null);
    const r1 = h1.attachShadow({ mode: 'open' });
    const h0 = document.createElement('div');
    h0.append(document.createElement('slot'));
    r1.append(h0);
    const r0 = h0.attachShadow({ mode: 'open' });
    const named = document.createElement('div');
    named.append(document.createElement('slot'));
    r0.append(named);
    const seen = () => [document, r1, r0].map((r) => times(r, sheet));
    expect(trialStyles(named, {}, seen)).toEqual([0, 1, 1]);
    h1.append(document.createElement('b'));
    expect(trialStyles(named, {}, seen)).toEqual([1, 1, 1]);
  });

  test('read taking the sheet away throws, with the styles put back', () => {
    const sheet = heldSheet();
    const el = box('width: 1px');
    expect(() =>
      trialStyles(el, { width: '2px' }, () => {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      })
    ).toThrow(/read took the sheet that holds CSS transitions at zero/);
    expect(el.getAttribute('style')).toBe('width: 1px');
    expect(times(document, sheet)).toBe(0);
  });

  test('a window without constructed sheets: the styles are only put back', () => {
    const el = box('width: 1px');
    const real = window.CSSStyleSheet;
    const animations = vi.fn(() => []);
    el.getAnimations = animations;
    (window as unknown as Record<string, unknown>).CSSStyleSheet = undefined;
    const hold = (window as unknown as Record<symbol, unknown>)[HOLD];
    delete (window as unknown as Record<symbol, unknown>)[HOLD];
    try {
      const seen = trialStyles(el, { width: '2px' }, () => [
        el.style.width,
        document.adoptedStyleSheets.length,
      ]);
      expect(seen).toEqual(['2px', 0]);
      expect(el.getAttribute('style')).toBe('width: 1px');
      expect(animations).not.toHaveBeenCalled();
    } finally {
      window.CSSStyleSheet = real;
      (window as unknown as Record<symbol, unknown>)[HOLD] = hold;
    }
  });

  test('two copies of core share the sheet and the counts', async () => {
    const sheet = heldSheet();
    // A fresh instance of the module: a second bundled copy.
    vi.resetModules();
    const other = await import('../src/trial.ts');
    expect(other.trialStyles).not.toBe(trialStyles);
    const el = box(null);
    const seen = trialStyles(el, {}, () =>
      other.trialStyles(el, {}, () => times(document, sheet))
    );
    expect(seen).toBe(1);
    expect(times(document, sheet)).toBe(0);
    // The other copy alone uses the same sheet.
    expect(other.trialStyles(el, {}, () => times(document, sheet))).toBe(1);
  });
});
