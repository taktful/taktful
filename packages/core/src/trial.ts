/**
 * A stage watch the helper tells about a trial (`trialStyles()`): the tempo
 * adapter's, in non-real time. The registry is a Set on the window under
 * `Symbol.for('taktful.trialStyles')`, so it is shared when taktful is
 * bundled twice; its shape is kept stable for that reason.
 *
 * `enter(elements)` is called before the trial writes anything, with the
 * elements named. It returns the watch's exit, or `undefined` when the watch
 * has nothing to do (no watched call running). The exit is called after the
 * `style` attributes are put back, innermost trial first; it may throw (a
 * put-back that doesn't match), and its error replaces the trial's result.
 */
export interface TrialWatch {
  enter(elements: readonly Element[]): (() => void) | undefined;
}

/** The registry of trial watches (TrialWatch). */
export const trialWatches = (): Set<TrialWatch> => {
  const key = Symbol.for('taktful.trialStyles');
  const holder = globalThis as unknown as Record<symbol, Set<TrialWatch>>;
  return (holder[key] ??= new Set());
};

/**
 * A trial's styles: each key a property, camelCase (`letterSpacing`),
 * kebab-case (`letter-spacing`) or custom (`--gap`); each value a string,
 * or null to remove the property for the trial.
 */
export type TrialStyle = Readonly<Record<string, string | null>>;

const describe = (el: Element): string => {
  const cls = el.getAttribute('class')?.trim().split(/\s+/).join('.');
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
};

/**
 * The property a trial style's key names: a custom property as it is, a
 * camelCase one in kebab-case (`webkitTextStroke`, `WebkitTextStroke`:
 * `-webkit-text-stroke`; `cssFloat`: `float`).
 */
const propertyOf = (key: string): string => {
  if (key.startsWith('--')) return key;
  if (key === 'cssFloat') return 'float';
  const kebab = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  return /^(webkit|moz|ms)-/.test(kebab) ? `-${kebab}` : kebab;
};

/** `transition`, a `transition-*` longhand, or a prefixed one. */
const isTransitionProperty = (property: string): boolean =>
  /^(-(webkit|moz|ms)-)?transition(-|$)/.test(property);

/** An element's trial: its normalised styles, in the order given. */
interface Trial {
  el: Element;
  style: CSSStyleDeclaration;
  writes: [property: string, value: string | null][];
  /**
   * The inline properties the writes change: each longhand a value sets or
   * a removal takes away, a custom property as it is.
   */
  touched: string[];
}

/** `!important`, with any space between, in any case. */
const IMPORTANT = /!\s*important/i;

/** `value` without its quoted strings, where `!important` is only text. */
const withoutStrings = (value: string): string =>
  value.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');

/**
 * Physical longhands and the logical ones that can set the same value, in
 * either writing mode: `width` and `height` with `inline-size` and
 * `block-size`, `margin-left` with `margin-inline-start` and the rest. A
 * physical one has the logical ones as twins, and the reverse; two
 * physical ones (`width`, `height`) never set the same value.
 */
const twinFamilies: [physical: string[], logical: string[]][] = (() => {
  const sides = ['top', 'right', 'bottom', 'left'];
  const logical = ['inline-start', 'inline-end', 'block-start', 'block-end'];
  const families: [string[], string[]][] = [
    [
      ['width', 'height'],
      ['inline-size', 'block-size'],
    ],
    [
      ['min-width', 'min-height'],
      ['min-inline-size', 'min-block-size'],
    ],
    [
      ['max-width', 'max-height'],
      ['max-inline-size', 'max-block-size'],
    ],
    [
      ['overflow-x', 'overflow-y'],
      ['overflow-inline', 'overflow-block'],
    ],
    [
      ['contain-intrinsic-width', 'contain-intrinsic-height'],
      ['contain-intrinsic-inline-size', 'contain-intrinsic-block-size'],
    ],
    [sides, logical.map((l) => `inset-${l}`)],
    [
      [
        'border-top-left-radius',
        'border-top-right-radius',
        'border-bottom-right-radius',
        'border-bottom-left-radius',
      ],
      [
        'border-start-start-radius',
        'border-start-end-radius',
        'border-end-start-radius',
        'border-end-end-radius',
      ],
    ],
  ];
  for (const prefix of [
    'margin',
    'padding',
    'scroll-margin',
    'scroll-padding',
  ]) {
    families.push([
      sides.map((s) => `${prefix}-${s}`),
      logical.map((s) => `${prefix}-${s}`),
    ]);
  }
  for (const part of ['width', 'style', 'color']) {
    families.push([
      sides.map((s) => `border-${s}-${part}`),
      logical.map((s) => `border-${s}-${part}`),
    ]);
  }
  return families;
})();

/** `properties` with the logical or physical twins of each. */
const withTwins = (properties: ReadonlySet<string>): Set<string> => {
  const all = new Set(properties);
  for (const [physical, logical] of twinFamilies) {
    if (physical.some((p) => properties.has(p)))
      for (const p of logical) all.add(p);
    if (logical.some((p) => properties.has(p)))
      for (const p of physical) all.add(p);
  }
  return all;
};

/**
 * Whether `marker` is in the subject (the last compound) of one of the
 * selectors in `list`: `:host(.a)` and `.b, :host` for `:host`, not
 * `:host .inner`.
 */
const inSubject = (list: string, marker: string): boolean => {
  let depth = 0;
  let quote = '';
  let start = 0;
  const subjects: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '\\') i++;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && /[\s>+~,]/.test(c)) {
      if (c === ',') subjects.push(list.slice(start, i));
      start = i + 1;
    }
  }
  subjects.push(list.slice(start));
  // A trailing combinator leaves an empty part: the subject is before it.
  return subjects.some((s) => s.includes(marker));
};

/**
 * Where an `!important` rule from a shadow root under `el` sets one of
 * `properties` on it, or undefined. A trial is an inline `!important`
 * declaration, and in the cascade an `!important` one from an inner
 * context outranks it: a `:host` rule in `el`'s own shadow root, and a
 * `::slotted` rule in the shadow root of each slot `el` is assigned
 * through. Whether such a rule matches `el` can't be asked from outside
 * its shadow root (`el.matches(':host')` is false), so each rule with
 * `:host` or `::slotted` in its subject counts, whatever its argument, and
 * a rule nested in one with `&` in its own. A logical property counts for
 * its physical twins and the reverse, both axes, and `all` for every
 * property. Rules under `@scope` aren't counted. Closed shadow roots and sheets
 * the page can't read (cross-origin) aren't seen.
 */
const outrankedBy = (
  el: Element,
  properties: ReadonlySet<string>
): string | undefined => {
  if (properties.size === 0) return undefined;
  const set = withTwins(properties);
  // `all` sets every property but the custom ones (and direction and
  // unicode-bidi, counted too, to be safe), on either side.
  const anyBuiltIn = [...set].some((p) => !p.startsWith('--'));
  const conflicts = (p: string) =>
    set.has(p) ||
    (p === 'all' && anyBuiltIn) ||
    (set.has('all') && !p.startsWith('--'));
  const inner: [ShadowRoot, string][] = [];
  if (el.shadowRoot) inner.push([el.shadowRoot, ':host']);
  for (
    let slot = (el as Partial<HTMLElement>).assignedSlot;
    slot;
    slot = slot.assignedSlot
  ) {
    inner.push([slot.getRootNode() as ShadowRoot, '::slotted']);
  }
  /**
   * `parent`: whether the style rule `rules` are nested in has the marker
   * in its subject (undefined at the top, or in a group rule at the top).
   */
  const walk = (
    rules: CSSRuleList,
    marker: string,
    parent: boolean | undefined
  ): string | undefined => {
    for (const rule of rules) {
      const selector = (rule as Partial<CSSStyleRule>).selectorText;
      let hit = parent;
      if (typeof selector === 'string') {
        // Nested, a selector without `&` is relative to its parent's, as
        // a descendant (Chrome 115 reports it so, without the `&`).
        hit =
          parent === undefined
            ? inSubject(selector, marker)
            : parent && inSubject(selector, '&');
      }
      const style = (rule as Partial<CSSStyleRule>).style;
      if (hit && style) {
        for (let i = 0; i < style.length; i++) {
          const property = style.item(i);
          if (
            conflicts(property) &&
            style.getPropertyPriority(property) === 'important'
          ) {
            return `${property} in "${selector ?? rule.cssText}"`;
          }
        }
      }
      let nested: CSSRuleList | undefined;
      try {
        nested =
          (rule as Partial<CSSImportRule>).styleSheet?.cssRules ??
          (rule as Partial<CSSGroupingRule>).cssRules;
      } catch {
        // Cross-origin: not readable.
      }
      const found = nested && walk(nested, marker, hit);
      if (found) return found;
    }
    return undefined;
  };
  for (const [root, marker] of inner) {
    const sheets = [
      ...Array.from(root.styleSheets ?? []),
      ...Array.from(root.adoptedStyleSheets ?? []),
    ];
    for (const sheet of sheets) {
      let rules: CSSRuleList | undefined;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      const found = walk(rules, marker, undefined);
      if (found)
        return `${found}, in the shadow root of ${describe(root.host)}`;
    }
  }
  return undefined;
};

/**
 * The trials of `elements` and `styles` (one element and its styles, or an
 * iterable of pairs), checked: each element named once, in the document,
 * with an inline style; each key a property named once and not a
 * transition property; each value a string or null, one the property takes
 * on a clean declaration, without `!important`; no `!important` rule from a
 * shadow root under the element on a property the trial sets.
 */
const trialsOf = (
  elements: Element | Iterable<readonly [Element, TrialStyle]>,
  styles: TrialStyle | undefined
): Trial[] => {
  // An element first: a <form> or a <select> is iterable too.
  const pairs: (readonly [Element, TrialStyle])[] =
    (elements as Partial<Node>).nodeType === 1
      ? [[elements as Element, styles!]]
      : [...(elements as Iterable<readonly [Element, TrialStyle]>)];
  const seen = new Set<Element>();
  return pairs.map((pair) => {
    const [el, style] = (Array.isArray(pair) ? pair : []) as readonly [
      Element | undefined,
      TrialStyle | undefined,
    ];
    if ((el as Partial<Node> | undefined)?.nodeType !== 1) {
      throw new TypeError(
        'trialStyles(): name each element with its styles, as [element, styles]'
      );
    }
    const name = describe(el!);
    if (seen.has(el!)) {
      throw new Error(
        `trialStyles(): ${name} is named twice: give each element one styles object`
      );
    }
    seen.add(el!);
    const inline = (el as Partial<ElementCSSInlineStyle>).style;
    if (typeof inline?.setProperty !== 'function') {
      throw new TypeError(
        `trialStyles(): ${name} has no inline style to write a trial in`
      );
    }
    if (!el!.isConnected) {
      throw new Error(
        `trialStyles(): ${name} is not in the document, so it has no layout to read`
      );
    }
    if (typeof style !== 'object' || style === null) {
      throw new TypeError(
        `trialStyles(): the styles for ${name} are ${typeof style === 'function' ? 'a function' : String(style)}: ` +
          'the trial styles come before read, as trialStyles(element, { letterSpacing: "-1px" }, read)'
      );
    }
    const writes: Trial['writes'] = [];
    const properties = new Set<string>();
    /** The longhands the trial sets, for outrankedBy(). */
    const longhands = new Set<string>();
    const touched = new Set<string>();
    // A clean declaration to try each value on before anything is written:
    // on the element's own, a value it already has inline would read as
    // taken when the browser dropped the new one.
    const scratch = el!.ownerDocument.createElement('div').style;
    for (const [key, value] of Object.entries(style)) {
      const property = propertyOf(key);
      if (isTransitionProperty(property)) {
        throw new Error(
          `trialStyles(): ${key} for ${name} is a transition property, and a trial may not change transitions`
        );
      }
      if (value !== null && typeof value !== 'string') {
        throw new TypeError(
          `trialStyles(): ${key} for ${name} is ${typeof value === 'object' ? 'an object' : `a ${typeof value}`}: ` +
            'give a string, or null to remove it for the trial'
        );
      }
      if (properties.has(property)) {
        throw new Error(
          `trialStyles(): ${property} is named twice for ${name}`
        );
      }
      properties.add(property);
      if (value !== null && value !== '') {
        scratch.cssText = '';
        scratch.setProperty(property, value, 'important');
        if (scratch.length === 0 || IMPORTANT.test(withoutStrings(value))) {
          throw new Error(
            `trialStyles(): ${name} doesn't take ${property}: ${value} (the browser dropped it), ` +
              'so the read would not see it. Give a value the property takes, without !important'
          );
        }
        for (let i = 0; i < scratch.length; i++) longhands.add(scratch.item(i));
      } else {
        // A removal takes away each longhand of a shorthand.
        scratch.cssText = '';
        scratch.setProperty(property, 'initial');
        if (scratch.length === 0) touched.add(property);
      }
      for (let i = 0; i < scratch.length; i++) touched.add(scratch.item(i));
      writes.push([property, value]);
    }
    const outranked = outrankedBy(el!, longhands);
    if (outranked) {
      throw new Error(
        `trialStyles(): an !important rule from a shadow root outranks the trial on ${name} (${outranked}), ` +
          'so the read would not see the trial. Drop the !important from it'
      );
    }
    return { el: el!, style: inline, writes, touched: [...touched] };
  });
};

/** A CSS transition, not a CSS animation or a Web Animation. */
const isTransition = (a: Animation): a is CSSTransition =>
  'transitionProperty' in a;

/** `transitionProperty of div.box::before`, from the transition's effect. */
const transitionName = (t: CSSTransition): string => {
  const effect = t.effect as KeyframeEffect | null;
  const el = effect?.target;
  return `${t.transitionProperty}${el ? ` of ${describe(el)}${effect?.pseudoElement ?? ''}` : ''}`;
};

/** An inline declaration as it was before a trial (putDeclarationsBack()). */
interface Declaration {
  property: string;
  /** As the CSSOM serializes it; '' where the property is not set. */
  text: string;
  priority: string;
  /**
   * Its value as the Typed OM reads it, at full precision for a length or
   * a number; null where unset.
   */
  values: CSSStyleValue[] | null;
}

/**
 * The inline declarations a trial changes, read before it writes, or
 * undefined where the element has no Typed OM (happy-dom).
 */
const declarationsOf = ({
  el,
  style,
  touched,
}: Trial): Declaration[] | undefined => {
  const map = (el as Partial<ElementCSSInlineStyle>).attributeStyleMap;
  if (typeof map?.getAll !== 'function' || typeof map.set !== 'function') {
    return undefined;
  }
  try {
    return touched.map((property) => {
      const text = style.getPropertyValue(property);
      return {
        property,
        text,
        priority: style.getPropertyPriority(property),
        values: text === '' ? null : map.getAll(property),
      };
    });
  } catch {
    return undefined;
  }
};

/**
 * Puts back, one by one, the declarations a trial changed: each value
 * through the Typed OM, so a length or a number written through `el.style`
 * keeps every digit, where the style attribute's text has six (Chromium 115
 * to 158). Where the Typed OM refuses a value (a `calc()` of a length and a
 * percentage) or writes it as other text (`transform`'s `scale(1.5)` as
 * `scale(1.5, 1.5)`; Chrome 115 a custom property's `1.23456789px` as
 * `1.23457px`), and for an `!important` one, which it can't write, that
 * declaration alone is written from its text: the others keep their digits
 * (Opus). The declarations the trial didn't change aren't touched. False
 * when something else threw.
 */
const putDeclarationsBack = (
  { el, style }: Trial,
  declarations: readonly Declaration[]
): boolean => {
  const map = (el as Partial<ElementCSSInlineStyle>).attributeStyleMap!;
  /** Through the Typed OM, to the text it had; false where it can't. */
  const typed = (property: string, values: CSSStyleValue[], text: string) => {
    try {
      map.set(property, ...values);
    } catch {
      return false;
    }
    return style.getPropertyValue(property) === text;
  };
  try {
    for (const { property, text, priority, values } of declarations) {
      if (values === null) style.removeProperty(property);
      else if (priority !== '' || !typed(property, values, text)) {
        style.setProperty(property, text, priority);
      }
    }
    return true;
  } catch {
    return false;
  }
};

/** A document or a shadow root: where a constructed sheet is adopted. */
type Root = Document | ShadowRoot;

/**
 * What every copy of core shares in a window, under
 * `Symbol.for('taktful.trialStyles.hold')`: the sheet that holds CSS
 * transitions at zero, and how many trials hold each root now. Its shape is
 * kept stable, as two bundled copies of taktful read it.
 */
interface Hold {
  sheet: CSSStyleSheet;
  counts: Map<Root, number>;
}

/**
 * The element itself and the pseudo-elements a transition runs on: those
 * of Chrome 115, and newer Chromium's `::details-content` and
 * `::scroll-marker` (issue 1, item 101), which a browser that doesn't know
 * them drops, rule by rule. Chromium 158 doesn't report a
 * `::details-content` transition in `getAnimations()`, so the checks can't
 * catch one; only the hold stops it. Not `::first-letter`: Chromium (115
 * to 158) runs no transition on it, and any rule that matches it splits a
 * first-letter box off every block, which moves text by a fraction of a
 * pixel while the trial runs (issue 1, item 100). None of the others here
 * changes layout.
 */
const HELD = [
  '',
  '::before',
  '::after',
  '::marker',
  '::placeholder',
  '::backdrop',
  '::file-selector-button',
  '::details-content',
  '::scroll-marker',
];

/**
 * The window's Hold, made at the first trial, or undefined where the window
 * has no constructed sheets.
 */
const holdOf = (doc: Document): Hold | undefined => {
  const view = doc.defaultView as
    (Window & typeof globalThis & Record<symbol, Hold | undefined>) | null;
  if (!view || typeof view.CSSStyleSheet !== 'function') return undefined;
  // Shared by every copy of taktful in the window: the first copy to run a
  // trial makes the sheet, so an older copy's (with a ::first-letter rule)
  // can still be the one adopted.
  const key = Symbol.for('taktful.trialStyles.hold');
  let hold = view[key];
  if (!hold) {
    const sheet = new view.CSSStyleSheet();
    for (const pseudo of HELD) {
      // `:is(*, #t#t…)` matches what `*` does with the specificity of
      // eight ids, so it outranks an author's unlayered !important short
      // of an inline one. One rule each, so a pseudo-element a browser doesn't
      // know (Chrome 115) drops only its own.
      try {
        sheet.insertRule(
          `:is(*, ${'#t'.repeat(8)})${pseudo} { transition-duration: 0s !important; transition-delay: 0s !important; }`,
          sheet.cssRules.length
        );
      } catch {
        // Not known here.
      }
    }
    hold = view[key] = { sheet, counts: new Map() };
  }
  return hold;
};

/** `root` is of `doc` and takes adopted sheets. */
const adopts = (root: Root, doc: Document): boolean =>
  (root.nodeType === 9 ? root : root.ownerDocument) === doc &&
  (root as Partial<Root>).adoptedStyleSheets != null;

/** An element's root, and each root up through the hosts to the document. */
const rootsUp = (el: Element): Root[] => {
  const roots: Root[] = [];
  for (let root = el.getRootNode() as Root; ;) {
    roots.push(root);
    if (root.nodeType !== 11) return roots;
    root = (root as ShadowRoot).host.getRootNode() as Root;
  }
};

/** Where a trial on `list` holds transitions, and what it checks. */
interface Cover {
  /**
   * The elements of the named elements' flat subtrees: each element, its
   * children, what is in its open shadow root, and what is slotted into a
   * `<slot>` among them, all the way down. A trial style reaches these
   * through inheritance.
   */
  subtree: Set<Element>;
  /**
   * The root of each element of `subtree`: where the hold is adopted. A
   * root above a named element's own is among them only when an element of
   * it is slotted in, so a graphic in a shadow root on a large page holds
   * its own root, not the page.
   */
  held: Set<Root>;
  /**
   * `held`, and each root up through the hosts to the document: whose
   * transitions the checks read, so one a trial starts outside the hold
   * (a sibling reached through a selector, a content-sized host) is seen.
   */
  checked: Set<Root>;
}

const coverOf = (list: readonly Element[]): Cover => {
  const subtree = new Set<Element>();
  const held = new Set<Root>();
  const checked = new Set<Root>();
  const stack = [...list];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (subtree.has(el)) continue;
    subtree.add(el);
    held.add(el.getRootNode() as Root);
    stack.push(...el.children);
    if (el.shadowRoot) stack.push(...el.shadowRoot.children);
    // A slot's assigned elements inherit from it. Each is visited as an
    // element, so a slot slotted into another is followed too.
    if (el.localName === 'slot') {
      stack.push(...((el as HTMLSlotElement).assignedElements?.() ?? []));
    }
  }
  for (const root of held) checked.add(root);
  for (const root of list.flatMap(rootsUp)) checked.add(root);
  return { subtree, held, checked };
};

/**
 * Flushes layout with a read on every named element (one read may leave a
 * `content-visibility: auto` subtree out), then returns the CSS
 * transitions of every root in `roots`. A root's getAnimations() covers
 * its whole tree, siblings included, but not the shadow roots in it, so
 * each root is asked.
 */
const flush = (
  list: readonly Element[],
  roots: Iterable<Root>
): Set<CSSTransition> => {
  for (const el of list) el.getBoundingClientRect();
  const found = new Set<CSSTransition>();
  for (const root of roots) {
    for (const a of root.getAnimations?.() ?? []) {
      if (isTransition(a)) found.add(a);
    }
  }
  return found;
};

/**
 * The roots a MutationObserver watches while read runs: `checked`, or,
 * where there is no hold, the roots up from each named element.
 */
const watched = (list: readonly Element[], checked: Root[]): Root[] =>
  checked.length > 0 ? checked : [...new Set(list.flatMap(rootsUp))];

/** `style on div.box`, `children of ul`, `text in p`. */
const recordName = (r: MutationRecord): string => {
  const target = r.target.nodeType === 1 ? (r.target as Element) : null;
  const el = target ?? r.target.parentElement;
  const name = el ? describe(el) : r.target.nodeName.toLowerCase();
  if (r.type === 'attributes') return `${r.attributeName} on ${name}`;
  if (r.type === 'childList') return `children of ${name}`;
  return `text in ${name}`;
};

/**
 * Measure under a trial style. `trialStyles(el, { letterSpacing: '-1px' },
 * read)` writes the styles on the element's inline style, runs `read` to
 * read the layout, and puts the element's `style` attribute back as it was,
 * even when `read` throws: its text to the letter, or no attribute where it
 * had none. The declarations the trial changed are put back one by one
 * where the browser has the Typed OM (Chromium, not happy-dom). A length
 * or a number comes back exactly, so one written through `el.style` keeps
 * digits the text doesn't show; the text has six (issue 1, item 116). A
 * custom property comes back as written. Others (a `calc()`, `transform`,
 * `translate`, a shadow) come back with the text's digits, and so does an
 * `!important` declaration the trial sets or removes; each alone, so the
 * rest keep theirs. Where putting them back one by one doesn't give the
 * text back, the attribute is written again, and every value is what its
 * text says: for instance text written by hand (read again at no loss), a
 * removed declaration that wasn't the last, a longhand whose logical or
 * physical twin is inline (`margin-left` with `margin-inline-start`), or a
 * shorthand holding `var()`. Returns what `read` returns. Several
 * elements at once, with one hold and one flush:
 * `trialStyles([[a, styles], [b, styles]], read)`.
 *
 * A style's key is a property, camelCase, kebab-case or custom (`--gap`);
 * its value a string, or null to remove the property for the trial. A
 * transition property throws: a trial may not change transitions. A value
 * the browser drops throws too, and so does one with `!important`: the
 * helper writes each style `!important` itself, so it outranks a CSS
 * animation or a Web Animation in effect (a waapi fill) and an author
 * `!important` rule. An `!important` rule from a shadow root under a named
 * element would still outrank it: one in the element's own shadow root
 * (`:host`) or a slot's (`::slotted`) on a property the trial sets throws,
 * before anything is written. `read` is synchronous and only reads: a
 * write while it runs in the roots up from the named elements and under
 * them (a write put back included, a nested trial's own excepted) throws,
 * and so does a named element's `style` other than the trial's when it
 * returns. A pass that tries another value is another call.
 *
 * Allowed in any hook and in render(). A hook's animation writes what the
 * read found. In non-real time, tempo's stage watch passes over the trial's
 * own `style` records on those elements, and only those. The author's own
 * MutationObservers and `attributeChangedCallback`s see them.
 *
 * While the styles are written, read and put back, CSS transitions are held
 * at zero in the roots of the named elements' flat subtrees (a constructed
 * sheet in their `adoptedStyleSheets`, shared by nested trials), so a
 * transition on a property the trial changes is cancelled, not started, and
 * the read sees the trial style. Others keep running. The sheet holds them
 * on every element and its `::before`, `::after`, `::marker`,
 * `::placeholder`, `::backdrop` and `::file-selector-button`, and in newer
 * Chromium its `::details-content` and `::scroll-marker`, and changes no
 * layout. It leaves `::first-letter` alone: Chromium runs no transition
 * there, and a rule on it would move text by a fraction of a pixel. It
 * throws, before `read`, when a CSS transition is still running inside a
 * named element after the styles are written (the read would see it
 * mid-way), and when writing the styles starts one anywhere in the roots up
 * to the document: an `!important` transition that outranks the hold, or
 * one outside the held roots. It throws after `read` when putting the
 * styles back starts one; when `read` threw too, both errors, in an
 * AggregateError. A transition inside a named element makes it throw only
 * when the trial finds one running, so keep CSS transitions off measured
 * elements and their contents.
 *
 * Calls may nest. Where the window has no constructed sheets (happy-dom),
 * the styles are only written and put back.
 */
export function trialStyles<T>(
  element: Element,
  styles: TrialStyle,
  read: () => T
): T;
export function trialStyles<T>(
  trials: Iterable<readonly [Element, TrialStyle]>,
  read: () => T
): T;
export function trialStyles<T>(
  elements: Element | Iterable<readonly [Element, TrialStyle]>,
  second: TrialStyle | (() => T),
  third?: () => T
): T {
  const one = (elements as Partial<Node>).nodeType === 1;
  const read = (one ? third : second) as () => T;
  const trials = trialsOf(elements, one ? (second as TrialStyle) : undefined);
  if (typeof read !== 'function') {
    throw new TypeError(
      `trialStyles(): read is ${read === undefined ? 'missing' : `a ${typeof read}`}: ` +
        'pass a function that reads the layout, after the styles'
    );
  }
  const list = trials.map((t) => t.el);
  const doc = list[0]?.ownerDocument;
  const hold = doc ? holdOf(doc) : undefined;
  const cover = hold ? coverOf(list) : undefined;
  const held = cover ? [...cover.held].filter((r) => adopts(r, doc!)) : [];
  const checked = cover
    ? [...cover.checked].filter((r) => adopts(r, doc!))
    : [];
  // 1. A change made before the trial starts its own transition now, as it
  // would at the next frame, not under the hold.
  const before = hold ? flush(list, checked) : new Set<CSSTransition>();
  // 2.
  const saved = list.map((el) => el.getAttribute('style'));
  const declarations = trials.map(declarationsOf);
  const adopted: Root[] = [];
  const exits: (() => void)[] = [];
  let during = before;
  let failed = false;
  let failure: unknown;
  let result!: T;
  try {
    // 3. The hold, counted per root.
    for (const root of held) {
      const count = hold!.counts.get(root) ?? 0;
      if (count === 0) {
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, hold!.sheet];
      }
      hold!.counts.set(root, count + 1);
      adopted.push(root);
    }
    for (const watch of trialWatches()) {
      const exit = watch.enter(list);
      if (exit) exits.push(exit);
    }
    // 4. The trial styles, each !important: an inline declaration at normal
    // priority ranks below a CSS animation or a Web Animation in effect (a
    // waapi hook's fill), and below an author !important rule. Each value
    // was tried on a clean declaration (trialsOf()).
    for (const { style, writes } of trials) {
      for (const [property, value] of writes) {
        if (value === null) style.removeProperty(property);
        else style.setProperty(property, value, 'important');
      }
    }
    const trial = list.map((el) => el.getAttribute('style'));
    if (hold) {
      // 5., 6.
      during = flush(list, checked);
      for (const t of during) {
        const target = (t.effect as KeyframeEffect | null)?.target;
        if (!before.has(t)) {
          const outside =
            target && !cover!.held.has(target.getRootNode() as Root);
          throw new Error(
            `trialStyles(): writing the trial styles started a CSS transition on ${transitionName(t)}, ` +
              'so the read would see it mid-way. ' +
              (outside
                ? 'It is outside the roots trialStyles() holds transitions at zero in (a selector or a container query ' +
                  'reached it from the trial): take the transition off, or measure where the trial reaches no transition'
                : 'An !important transition outranks the hold at zero: drop the !important from it')
          );
        }
        if (target && cover!.subtree.has(target)) {
          throw new Error(
            `trialStyles(): a CSS transition on ${transitionName(t)} is running inside the elements named, ` +
              'and the trial styles did not cancel it, so the read would see it mid-way, not the trial. ' +
              'Measure once it has ended, or take the transition off'
          );
        }
      }
    }
    // 7. Watched, so a write put back inside read is seen too: a nested
    // trial's own style records on the elements it names are its.
    const view = doc?.defaultView;
    const wrote: MutationRecord[] = [];
    const observer =
      typeof view?.MutationObserver === 'function'
        ? new view.MutationObserver(() => undefined)
        : undefined;
    for (const root of watched(list, checked)) {
      observer?.observe(root, {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true,
      });
    }
    const nested: TrialWatch = {
      enter(elements) {
        wrote.push(...observer!.takeRecords());
        return () => {
          for (const r of observer!.takeRecords()) {
            const own =
              r.type === 'attributes' &&
              r.attributeName === 'style' &&
              elements.includes(r.target as Element);
            if (!own) wrote.push(r);
          }
        };
      },
    };
    if (observer) trialWatches().add(nested);
    let thenable = false;
    try {
      result = read();
      // Still watched: a `then` getter is the author's code too. Read once.
      if (
        (typeof result === 'object' || typeof result === 'function') &&
        result !== null
      ) {
        const then = (result as { then?: unknown }).then;
        thenable = typeof then === 'function';
        // A promise's rejection, if any, is part of this error, not
        // unhandled. Through the `then` read above, still watched.
        if (thenable && result instanceof Promise) {
          (then as Promise<unknown>['then']).call(
            result,
            undefined,
            () => undefined
          );
        }
      }
    } finally {
      if (observer) {
        trialWatches().delete(nested);
        wrote.push(...observer.takeRecords());
        observer.disconnect();
      }
    }
    if (thenable) {
      throw new Error(
        'trialStyles(): read returned a thenable: it runs synchronously, and the styles are put back when it returns'
      );
    }
    // 8. The named elements' styles as the trial left them, and nothing
    // written in the roots while read ran.
    const changed = list.filter(
      (el, i) => el.getAttribute('style') !== trial[i]
    );
    if (changed.length > 0) {
      throw new Error(
        `trialStyles(): read changed the style of ${changed.map(describe).join(', ')}; ` +
          'trialStyles() writes the trial, and read only reads'
      );
    }
    if (wrote.length > 0) {
      const what = [...new Set(wrote.map(recordName))].join(', ');
      throw new Error(
        `trialStyles(): read changed the page (${what}); trialStyles() writes the trial, and read only reads`
      );
    }
    for (const root of adopted) {
      if (!root.adoptedStyleSheets.includes(hold!.sheet)) {
        throw new Error(
          'trialStyles(): read took the sheet that holds CSS transitions at zero out of adoptedStyleSheets'
        );
      }
    }
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    // 9. Back as it was. The declarations the trial changed one by one,
    // where the text comes out to the letter so: the attribute's text has
    // six digits of a length written through `el.style`, and a write of it
    // would round every inline value to them (issue 1, item 116). Else
    // through the attribute, to the letter: hand-written text, a removal
    // that moved a declaration to the end, a write in read. Not `el.style`
    // for an absent attribute: it would leave an empty one behind.
    for (let i = list.length - 1; i >= 0; i--) {
      const el = list[i]!;
      const value = saved[i]!;
      const before = declarations[i];
      if (value === null) {
        // Read first: Chromium (115 to 158) writes an inline style to the
        // attribute lazily, and a removeAttribute() right after an
        // `el.style` write leaves style="" behind.
        el.getAttribute('style');
        el.removeAttribute('style');
      } else if (
        !before ||
        !putDeclarationsBack(trials[i]!, before) ||
        el.getAttribute('style') !== value
      ) {
        el.setAttribute('style', value);
      }
    }
    if (adopted.length > 0) {
      // 10. The put-back's style computed under the hold, so it starts
      // nothing; 11. one it starts all the same outranks the hold.
      // When read or a check failed already, both errors are thrown, that
      // one first, in an AggregateError: read's own error object stays as
      // it was (a `cause` would overwrite one it has).
      const after = flush(list, checked);
      for (const t of after) {
        if (!during.has(t)) {
          const putBack = new Error(
            `trialStyles(): putting the styles back started a CSS transition on ${transitionName(t)}: ` +
              'an !important transition outranks the hold at zero. Drop the !important from it'
          );
          if (failed) {
            const first =
              failure instanceof Error ? failure.message : String(failure);
            failure = new AggregateError(
              [failure, putBack],
              `trialStyles(): ${first.replace(/^trialStyles\(\): /, '')}; and ${putBack.message.replace(/^trialStyles\(\): /, '')}`
            );
          } else failure = putBack;
          failed = true;
          break;
        }
      }
      // 12.
      for (const root of adopted) {
        const count = hold!.counts.get(root)! - 1;
        if (count > 0) hold!.counts.set(root, count);
        else {
          hold!.counts.delete(root);
          // By identity: read or another script may have moved it.
          root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
            (sheet) => sheet !== hold!.sheet
          );
        }
      }
    }
  }
  // The watches' errors replace the trial's: a put-back that doesn't match.
  let watchFailed = false;
  let watchFailure: unknown;
  for (const exit of exits.reverse()) {
    try {
      exit();
    } catch (error) {
      if (!watchFailed) watchFailure = error;
      watchFailed = true;
    }
  }
  if (watchFailed) throw watchFailure;
  if (failed) throw failure;
  return result;
}
