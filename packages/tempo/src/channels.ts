import { bindError, describeTarget } from './errors.ts';
import { isDiscreteProp } from './keys.ts';
import {
  angle,
  finiteValue,
  num,
  parseString,
  parseValue,
  px,
  trimValue,
  type ParseKind,
  type Value,
} from './values.ts';

/**
 * Channels (§5.3.1) and their baselines (§5.5). A channel is what one track
 * writes. Channels and baselines are kept per period: a `Channel` object is
 * one (period, target, channel) and holds the baseline read at its first
 * bind in the period.
 */

export type ChannelKind =
  'css' | 'custom' | 'attr' | 'text' | 'transform' | 'object';

/** How to put a physical declaration back (§5.5 rule 4). */
export type Restore =
  | {
      readonly kind: 'style';
      readonly value: string | null;
      readonly priority: string;
    }
  | { readonly kind: 'attr'; readonly value: string | null }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'prop'; readonly has: boolean; readonly value: unknown };

/** One physical declaration: what the writer writes and restores. */
export interface Decl {
  readonly key: string;
  readonly target: object;
  /** Style property, attribute or object property name. */
  readonly prop: string;
  readonly restore: Restore;
  /** Transform declarations: component values when no track writes them. */
  readonly defaults?: Readonly<Record<string, Value>>;
  /** The `transform` declaration: the inline value the components append to. */
  readonly prefix?: string;
}

export interface Channel {
  readonly target: object;
  readonly name: string;
  readonly kind: ChannelKind;
  readonly decl: Decl;
  readonly parse: ParseKind;
  readonly isScale: boolean;
  /** The value a capture or an `add` track falls through to, or null. */
  readonly base: Value | null;
  /** Whether the baseline is inline, an attribute or a property (§5.5 rule 2). */
  readonly explicit: boolean;
  /**
   * A plain object's discrete property (§5.3.1): every track on it is
   * discrete, and its values stay exactly as written.
   */
  readonly discrete?: true;
}

export const TRANSFORM_COMPONENTS: Record<
  string,
  { decl: 'translate' | 'rotate' | 'scale' | 'transform'; parse: ParseKind }
> = {
  x: { decl: 'translate', parse: 'length' },
  y: { decl: 'translate', parse: 'length' },
  z: { decl: 'translate', parse: 'length' },
  rotate: { decl: 'rotate', parse: 'angle' },
  scaleX: { decl: 'scale', parse: 'number' },
  scaleY: { decl: 'scale', parse: 'number' },
  rotateX: { decl: 'transform', parse: 'angle' },
  rotateY: { decl: 'transform', parse: 'angle' },
  skewX: { decl: 'transform', parse: 'angle' },
  skewY: { decl: 'transform', parse: 'angle' },
};

export const APPENDED_COMPONENTS = ['rotateX', 'rotateY', 'skewX', 'skewY'];

/**
 * Whether a declaration is on an element: the answer of the build that
 * bound it (§4.3), kept in how it is put back, so a write does not read
 * the target's prototype, and a later build that answers otherwise for
 * the same object changes nothing here.
 */
export function declOnElement(decl: Decl): boolean {
  return decl.restore.kind !== 'prop';
}

/** Whether a channel is on an element, as `declOnElement`. */
export function chanOnElement(chan: Channel): boolean {
  return chan.kind !== 'object';
}

function kebab(prop: string): string {
  if (prop.startsWith('--')) return prop;
  return prop.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
}

let scratchStyle: CSSStyleDeclaration | undefined;
function scratch(): CSSStyleDeclaration {
  if (!scratchStyle) scratchStyle = document.createElement('div').style;
  scratchStyle.cssText = '';
  return scratchStyle;
}

/**
 * Whether the page accepts `value` for a CSS property: `CSS.supports` when
 * it exists, and a scratch declaration keeps it.
 */
export function cssAccepts(prop: string, value: string): boolean {
  const css = (
    globalThis as { CSS?: { supports?: (p: string, v: string) => boolean } }
  ).CSS;
  // The answer is fixed for a document and its CSS.supports, so it is
  // remembered by the exact (property, value) strings.
  const memo = acceptsMemo(css?.supports ?? NO_SUPPORTS, document);
  const key = `${prop}:${value}`;
  const known = memo.get(key);
  if (known !== undefined) return known;
  let ok: boolean;
  if (css?.supports && !css.supports(prop, value)) ok = false;
  else {
    const s = scratch();
    s.setProperty(prop, value);
    ok = s.getPropertyValue(prop) !== '' || s.length > 0;
  }
  // Bounded by characters: animated values can be many distinct strings.
  memo.set(key, ok);
  return ok;
}

/**
 * A memo bounded by characters, not only entries (#1). Animated
 * values can be many distinct strings, and a long structured value (a
 * box-shadow list, a gradient, a `clip-path` polygon) can still repeat: across
 * targets in one frame and across binds. So an entry of up to
 * MEMO_SHORT_CHARS characters, key and value, goes in a short map that clears
 * at MEMO_SHORT_ENTRIES entries, as before; a longer one goes in a long map
 * that clears when its character total would pass MEMO_LONG_CHARS; and one
 * longer than that is not stored. That holds at most about 3 M characters,
 * gives one miss per distinct string while the long entries in use fit
 * MEMO_LONG_CHARS (two alternating values larger than half of it miss every
 * time), and long entries never push short ones out. A key set again moves
 * to the map its new size belongs to.
 */
export class CharMemo<V> {
  readonly #short = new Map<string, V>();
  readonly #long = new Map<string, V>();
  #longChars = 0;
  readonly #valueChars: (v: V) => number;

  constructor(valueChars: (v: V) => number = () => 0) {
    this.#valueChars = valueChars;
  }

  get(key: string): V | undefined {
    const v = this.#short.get(key);
    return v !== undefined ? v : this.#long.get(key);
  }

  set(key: string, value: V): void {
    const n = key.length + this.#valueChars(value);
    this.#short.delete(key);
    const old = this.#long.get(key);
    if (old !== undefined) {
      this.#long.delete(key);
      this.#longChars -= key.length + this.#valueChars(old);
    }
    if (n <= MEMO_SHORT_CHARS) {
      if (this.#short.size >= MEMO_SHORT_ENTRIES) this.#short.clear();
      this.#short.set(key, value);
      return;
    }
    if (n > MEMO_LONG_CHARS) return;
    if (this.#longChars + n > MEMO_LONG_CHARS) {
      this.#long.clear();
      this.#longChars = 0;
    }
    this.#long.set(key, value);
    this.#longChars += n;
  }

  /** @internal Tests: the characters held, counted afresh from the entries. */
  chars(): number {
    let n = 0;
    for (const m of [this.#short, this.#long])
      for (const [k, v] of m) n += k.length + this.#valueChars(v);
    return n;
  }
}

export const MEMO_SHORT_ENTRIES = 4096;
export const MEMO_SHORT_CHARS = 512;
export const MEMO_LONG_CHARS = 1 << 20;

/** @internal Tests: the characters in the current page's cssAccepts memo. */
export function acceptsMemoChars(): number {
  const css = (globalThis as { CSS?: { supports?: object } }).CSS;
  return acceptsMemo(css?.supports ?? NO_SUPPORTS, document).chars();
}

const NO_SUPPORTS = {};
const acceptsMemos = new WeakMap<
  object,
  WeakMap<Document, CharMemo<boolean>>
>();

function acceptsMemo(supports: object, doc: Document): CharMemo<boolean> {
  let byDoc = acceptsMemos.get(supports);
  if (!byDoc) acceptsMemos.set(supports, (byDoc = new WeakMap()));
  let m = byDoc.get(doc);
  if (!m) byDoc.set(doc, (m = new CharMemo()));
  return m;
}

// A Map, so a property named `constructor` or `__proto__` finds no entry,
// not Object.prototype's (#1).
const BOX_SHORTHANDS = new Map<string, readonly string[]>([
  ['inset', ['top', 'right', 'bottom', 'left']],
]);

/**
 * Expands a CSS shorthand into its longhands through a scratch declaration
 * (§5.3.1). Returns null for a longhand.
 */
export function expandShorthand(
  prop: string,
  value: string
): Map<string, string> | null {
  // Fixed for a document, so remembered by the exact strings.
  const memo = expandMemo(document);
  const key = `${prop}:${value}`;
  let known = memo.get(key);
  if (known === undefined) {
    known = expandFresh(prop, value);
    memo.set(key, known);
  }
  return known && new Map(known);
}

/**
 * A CSS shorthand's longhands, by its name alone, or null for a longhand: a
 * CSS-wide keyword is valid for every property, and a shorthand given one
 * expands into its longhands, whatever values the track has. A legacy alias
 * (`grid-row-gap`, `word-wrap`) gives its one longhand.
 */
export function longhandsOf(prop: string): string[] | null {
  const m = expandShorthand(prop, 'initial');
  return m && [...m.keys()];
}

type Expansion = ReadonlyMap<string, string> | null;

// A shorthand's longhands hold its value's text again, so they count too.
function expansionChars(m: Expansion): number {
  let n = 0;
  if (m) for (const [k, v] of m) n += k.length + v.length;
  return n;
}

const expandMemos = new WeakMap<Document, CharMemo<Expansion>>();

function expandMemo(doc: Document): CharMemo<Expansion> {
  let m = expandMemos.get(doc);
  if (!m) expandMemos.set(doc, (m = new CharMemo(expansionChars)));
  return m;
}

/** @internal Tests: the characters in the current page's expandShorthand memo. */
export function expandMemoChars(): number {
  return expandMemo(document).chars();
}

function expandFresh(prop: string, value: string): Map<string, string> | null {
  const s = scratch();
  s.setProperty(prop, value);
  const names: string[] = [];
  for (let i = 0; i < s.length; i++) names.push(s.item(i));
  if (names.length === 1 && names[0] === prop) {
    const box = BOX_SHORTHANDS.get(prop);
    if (!box) return null;
    // Some environments keep `inset` whole; expand it by the box rule.
    const parts = value.trim().split(/\s+/);
    const [t, r = t, b = t, l = r] = parts;
    return new Map(box.map((name, i) => [name, [t, r, b, l][i]!]));
  }
  if (names.length === 0) return null;
  return new Map(names.map((n) => [n, s.getPropertyValue(n)]));
}

/** What a property on a target turns into before values are known. */
export type PropertyTarget =
  | { kind: 'text' }
  | { kind: 'attr'; name: string }
  | { kind: 'custom'; name: string }
  | { kind: 'transform'; names: string[] }
  | { kind: 'css'; name: string }
  | { kind: 'object'; name: string };

/**
 * What a property turns into on a target; `element` is the answer of the
 * build that gave the target (`TrackSpec.element`).
 */
export function resolveProperty(
  target: object,
  prop: string,
  element: boolean
): PropertyTarget {
  const where = `${describeTarget(target, element)} ${prop}`;
  if (!element) {
    if (!(prop in target)) {
      throw bindError(`${where}: the object has no property ${prop}`);
    }
    const v = (target as Record<string, unknown>)[prop];
    // A discrete property may hold a boolean a write put there (§5.3.1).
    if (
      typeof v !== 'number' &&
      typeof v !== 'string' &&
      !(typeof v === 'boolean' && isDiscreteProp(target, prop))
    ) {
      throw bindError(`${where}: the property must hold a number or a string`);
    }
    return { kind: 'object', name: prop };
  }
  if (prop === 'text') return { kind: 'text' };
  if (prop.startsWith('attr:')) {
    const name = prop.slice(5);
    if (!name) throw bindError(`${where}: attribute name missing`);
    return { kind: 'attr', name };
  }
  if (prop.startsWith('--')) return { kind: 'custom', name: prop };
  if (prop === 'translate') {
    throw bindError(`${where}: use x, y and z instead of translate`);
  }
  if (prop === 'scale')
    return { kind: 'transform', names: ['scaleX', 'scaleY'] };
  if (Object.hasOwn(TRANSFORM_COMPONENTS, prop)) {
    return { kind: 'transform', names: [prop] };
  }
  return { kind: 'css', name: kebab(prop) };
}

/**
 * Resolves `var()` and `currentColor` through computed style (§5.3.3), as
 * text: one inside a comment, a quoted string or a `url()` is resolved too,
 * or throws if it has no value, and a nested `var()` is resolved before the
 * one whose fallback holds it. A property's value and a fallback are
 * trimmed as tokenize trims (`trimValue`), so `var(--missing, 1s fade2\ )`
 * keeps the escaped space of `fade2\ `.
 */
export function resolveCssValue(el: Element, value: string): string {
  let out = value;
  if (/currentcolor/i.test(out)) {
    const color = getComputedStyle(el).getPropertyValue('color').trim();
    if (!color) {
      throw bindError(
        `${describeTarget(el, true)}: cannot resolve currentColor`
      );
    }
    out = out.replace(/currentcolor/gi, color);
  }
  for (let guard = 0; /var\(/i.test(out) && guard < 20; guard++) {
    out = out.replace(
      /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))*[^()]*))?\)/i,
      (_, name: string, fallback: string | undefined) => {
        const v = trimValue(getComputedStyle(el).getPropertyValue(name));
        if (v) return v;
        if (fallback !== undefined) return trimValue(fallback);
        throw bindError(
          `${describeTarget(el, true)}: ${name} has no value; tempo resolves var() once, as it places the value, so a value that follows a tweened custom property goes in a stylesheet rule that reads it`
        );
      }
    );
  }
  return out;
}

/**
 * A property's computed value, trimmed as tokenize trims (`trimValue`): a
 * stylesheet's `animation-name: fade2\ ` is `fade2\ `, not `fade2\`.
 */
function computed(el: Element, prop: string): string {
  if (!el.isConnected) return '';
  return trimValue(getComputedStyle(el).getPropertyValue(prop));
}

function inlineStyle(
  el: Element,
  prop: string
): { value: string | null; priority: string } {
  const style = (el as HTMLElement).style as CSSStyleDeclaration | undefined;
  if (!style) return { value: null, priority: '' };
  const v = style.getPropertyValue(prop);
  return v === ''
    ? { value: null, priority: '' }
    : { value: v, priority: style.getPropertyPriority(prop) };
}

/** Splits a value at whitespace outside parentheses: `calc(1px + 2%) 0px`. */
export function splitTop(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Parses computed or inline `translate`, `rotate` or `scale` into components. */
function transformDefaults(
  el: Element,
  declKey: 'translate' | 'rotate' | 'scale' | 'transform',
  text: string
): Record<string, Value> {
  const where = `${describeTarget(el, true)} ${declKey}`;
  const parts = text === '' || text === 'none' ? [] : splitTop(text);
  const parse = (s: string, kind: ParseKind): Value => {
    const v = parseValue(s, kind);
    const ok =
      (kind === 'length' && v.type === 'length') ||
      (kind === 'angle' && v.type === 'angle') ||
      (kind === 'number' && v.type === 'number');
    if (!ok) throw bindError(`${where}: cannot read ${JSON.stringify(text)}`);
    return v;
  };
  switch (declKey) {
    case 'translate': {
      const [x = '0px', y = '0px', z = '0px'] = parts;
      return {
        x: parse(x, 'length'),
        y: parse(y, 'length'),
        z: parse(z, 'length'),
      };
    }
    case 'rotate': {
      if (parts.length > 1) {
        throw bindError(
          `${where}: a rotate with an axis (${text}) is not supported`
        );
      }
      return { rotate: parts[0] ? parse(parts[0], 'angle') : angle(0) };
    }
    case 'scale': {
      const sx = parts[0] ? parse(parts[0], 'number') : num(1);
      const sy = parts[1] ? parse(parts[1], 'number') : sx;
      const out: Record<string, Value> = { scaleX: sx, scaleY: sy };
      if (parts[2]) out.scaleZ = parse(parts[2], 'number');
      return out;
    }
    case 'transform':
      return {
        rotateX: angle(0),
        rotateY: angle(0),
        skewX: angle(0),
        skewY: angle(0),
      };
  }
}

/** Reads a declaration's restore snapshot, and transform defaults (§5.3.2, §5.5). */
export function readDecl(
  target: object,
  key: string,
  kind: ChannelKind,
  prop: string
): Decl {
  if (kind === 'object') {
    // Only an own property is put back; an inherited one shows again when
    // the own one is deleted.
    return {
      key,
      target,
      prop,
      restore: {
        kind: 'prop',
        has: Object.hasOwn(target, prop),
        value: (target as Record<string, unknown>)[prop],
      },
    };
  }
  const el = target as Element;
  if (kind === 'attr') {
    return {
      key,
      target,
      prop,
      restore: { kind: 'attr', value: el.getAttribute(prop) },
    };
  }
  if (kind === 'text') {
    return {
      key,
      target,
      prop,
      restore: { kind: 'text', value: el.textContent ?? '' },
    };
  }
  const inline = inlineStyle(el, prop);
  const restore: Restore = { kind: 'style', ...inline };
  if (kind !== 'transform') return { key, target, prop, restore };
  const declKey = key as 'translate' | 'rotate' | 'scale' | 'transform';
  if (declKey === 'transform') {
    const comp = computed(el, 'transform');
    if (inline.value === null && comp !== '' && comp !== 'none') {
      throw bindError(
        `${describeTarget(el, true)} transform: rotateX, rotateY, skewX and skewY need the transform to be none or inline, but a stylesheet sets ${comp}`
      );
    }
    const prefix = inline.value && inline.value !== 'none' ? inline.value : '';
    return {
      key,
      target,
      prop,
      restore,
      defaults: transformDefaults(el, declKey, ''),
      prefix,
    };
  }
  // Components start from the computed value (§5.3.2), which resolves
  // var() and the like; the inline declaration is kept for the restore. A
  // target not in the page has no computed value, so its inline one is read.
  const text =
    computed(el, declKey) ||
    (inline.value === null ? '' : resolveCssValue(el, inline.value));
  return {
    key,
    target,
    prop,
    restore,
    defaults: transformDefaults(el, declKey, text),
  };
}

/**
 * What the writer writes for a transform component no track gives a value
 * (§5.3.2): its value computed at bind, the declaration's default, which a
 * bound channel's baseline always equals (`readChannel` reads it from there).
 * An absent component under a declaration a
 * sibling writes is written so, and a capture of it takes the same value
 * (§4.3, issue 1, item 75).
 */
export function componentDefault(
  decl: Decl,
  name: string,
  chan?: Channel
): Value {
  return chan?.base ?? decl.defaults![name]!;
}

/** A discrete property's value, kept exactly as written (§5.3.1). */
export function asWritten(v: string | number | boolean): Value {
  return { type: 'discrete', v, text: String(v) };
}

/**
 * A string as `parseString` reads it, except that one whose numbers are not
 * finite (an id such as `6e193002`, which overflows) is discrete, kept as
 * written: any id can look like a number (issue 1, items 115 and 118). An
 * attribute's string, a plain object's and a custom property's. `trim`: the
 * discrete value is trimmed as `parseString` trims, for a plain object,
 * whose other strings are trimmed too.
 */
export function parseOrWritten(s: string, srgb = false, trim = false): Value {
  const v = parseString(s, srgb);
  if (finiteValue(v)) return v;
  return asWritten(trim ? trimValue(s) : s);
}

/**
 * An attribute's string, as `parseOrWritten` reads it, written as given: the
 * value's text is the string itself, spaces around it included, so a set
 * and a tween's ends write it unchanged (issue 1, item 115).
 */
export function parseAttribute(s: string, srgb = false): Value {
  const v = parseOrWritten(s, srgb);
  return v.text === s ? v : { ...v, text: s };
}

/** Reads a channel's baseline at its first bind in a period (§5.5). */
export function readChannel(
  target: object,
  name: string,
  kind: ChannelKind,
  decl: Decl
): Channel {
  const where = `${describeTarget(target, kind !== 'object')} ${name}`;
  if (kind === 'object') {
    const v = (target as Record<string, unknown>)[name];
    // A discrete property's value is kept as written: never trimmed or
    // parsed (§5.3.1).
    const discrete = isDiscreteProp(target, name);
    const base =
      discrete &&
      (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean')
        ? asWritten(v)
        : typeof v === 'number'
          ? num(v)
          : typeof v === 'string'
            ? parseOrWritten(v, false, true)
            : null;
    return {
      target,
      name,
      kind,
      decl,
      parse: 'generic',
      isScale: false,
      base,
      explicit: true,
      ...(discrete && { discrete: true as const }),
    };
  }
  const el = target as Element;
  if (kind === 'attr') {
    const v = el.getAttribute(decl.prop);
    const base = v === null ? null : parseAttribute(v);
    return {
      target,
      name,
      kind,
      decl,
      parse: 'generic',
      isScale: false,
      base,
      explicit: v !== null,
    };
  }
  if (kind === 'text') {
    if (el.children.length > 0) {
      throw bindError(
        `${where}: text on an element with element children would delete them`
      );
    }
    const t = el.textContent ?? '';
    const n = t.trim() === '' ? NaN : Number(t.trim());
    const base: Value = Number.isFinite(n)
      ? num(n, t)
      : { type: 'discrete', v: t, text: t };
    return {
      target,
      name,
      kind,
      decl,
      parse: 'text',
      isScale: false,
      base,
      explicit: true,
    };
  }
  if (kind === 'transform') {
    const info = TRANSFORM_COMPONENTS[name]!;
    const base =
      decl.defaults![name] ??
      (info.parse === 'length'
        ? px(0)
        : info.parse === 'angle'
          ? angle(0)
          : num(1));
    const explicit = (decl.restore as { value: string | null }).value !== null;
    return {
      target,
      name,
      kind,
      decl,
      parse: info.parse,
      isScale: name.startsWith('scale'),
      base,
      explicit,
    };
  }
  const inline = inlineStyle(el, name).value;
  const text = inline ?? computed(el, name);
  // A custom property's value is its text, so its numbers can overflow.
  const base =
    text === ''
      ? null
      : kind === 'custom'
        ? parseOrWritten(resolveCssValue(el, text))
        : parseValue(resolveCssValue(el, text), 'generic');
  return {
    target,
    name,
    kind,
    decl,
    parse: 'generic',
    isScale: false,
    base,
    explicit: inline !== null,
  };
}
