/**
 * The face rule of a text texture (§5.11): whether a text at a request
 * (family, weight, style, at stretch normal) is drawn from loaded faces of
 * its family, in the order the browser picks a face (CSS Fonts 4, §5.2),
 * and which faces a `load()` loads for it. It reads `document.fonts` at each
 * call and keeps nothing.
 */

export interface FontRequest {
  family: string;
  weight: number;
  style: 'normal' | 'italic';
}

const GENERIC = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'math',
  'emoji',
  'fangsong',
  'system-ui',
]);

/** Whether a family is a generic one, which has no `FontFace` (§5.11). */
export function isGenericFamily(family: string): boolean {
  const f = family.trim().toLowerCase();
  return GENERIC.has(f) || f.startsWith('ui-');
}

/** ASCII lower case, as CSS compares family names. */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** A face's family as read back, unquoted. */
function familyOf(face: FontFace): string {
  const f = face.family.trim();
  if (
    f.length >= 2 &&
    (f[0] === '"' || f[0] === "'") &&
    f[f.length - 1] === f[0]
  ) {
    return f.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return f;
}

type Range = readonly [number, number];

// `\d+(?:\.\d*)?`, not `\d+\.?\d*`, which splits a long digit run n ways
// and backtracks quadratically when the run fails to end a number.
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const PERCENT = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)%$/;

// A Map, not an object: a keyword is looked up among these alone, never a
// key on Object.prototype (`constructor`, or one a page adds) (#1).
const STRETCH: ReadonlyMap<string, number> = new Map([
  ['ultra-condensed', 50],
  ['extra-condensed', 62.5],
  ['condensed', 75],
  ['semi-condensed', 87.5],
  ['normal', 100],
  ['semi-expanded', 112.5],
  ['expanded', 125],
  ['extra-expanded', 150],
  ['ultra-expanded', 200],
]);

/** One or two values as a range, low to high, or null when unreadable. */
function range(text: string, one: (t: string) => number | null): Range | null {
  const parts = text.trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 2 || parts[0] === '') return null;
  const vals = parts.map(one);
  if (vals.some((v) => v === null || !Number.isFinite(v))) return null;
  const a = vals[0]!;
  const b = vals.length === 2 ? vals[1]! : a;
  // A range written high to low is swapped, as CSS Fonts 4 does.
  return a <= b ? [a, b] : [b, a];
}

/** A `weight` descriptor as a range: `normal` 400, `bold` 700. */
export function weightRange(text: string): Range | null {
  return range(text, (t) => {
    const k = asciiLower(t);
    if (k === 'normal') return 400;
    if (k === 'bold') return 700;
    return NUMBER.test(t) ? Number(t) : null;
  });
}

/** A `stretch` descriptor as a range of percentages. */
export function stretchRange(text: string): Range | null {
  return range(text, (t) => {
    const keyword = STRETCH.get(asciiLower(t));
    if (keyword !== undefined) return keyword;
    const m = PERCENT.exec(t);
    return m ? Number(m[1]) : null;
  });
}

/** A `style` descriptor: normal, italic, or null (oblique, auto, other). */
export function styleOf(text: string): 'normal' | 'italic' | null {
  const k = asciiLower(text.trim());
  if (k === 'normal') return 'normal';
  if (k === 'italic') return 'italic';
  return null;
}

/** A `unicodeRange` descriptor as code point ranges, or null when unreadable. */
export function unicodeRanges(text: string): Range[] | null {
  const out: Range[] = [];
  for (const item of text.split(',')) {
    const s = item.trim();
    const m = /^[uU]\+([0-9a-fA-F?]{1,6})(?:-([0-9a-fA-F]{1,6}))?$/.exec(s);
    if (!m) return null;
    const a = m[1]!;
    if (a.includes('?')) {
      if (m[2] !== undefined || !/^[0-9a-fA-F]*\?+$/.test(a)) return null;
      out.push([
        parseInt(a.replace(/\?/g, '0'), 16),
        parseInt(a.replace(/\?/g, 'F'), 16),
      ]);
      continue;
    }
    const lo = parseInt(a, 16);
    const hi = m[2] === undefined ? lo : parseInt(m[2], 16);
    if (hi < lo) return null;
    out.push([lo, hi]);
  }
  return out;
}

interface ParsedFace {
  face: FontFace;
  weight: Range;
  stretch: Range;
  style: 'normal' | 'italic';
  ranges: Range[];
}

/**
 * The family's faces, parsed, or the reason every request is refused: a
 * face in an oblique form, or with a descriptor the parser cannot read.
 */
function familyFaces(family: string): ParsedFace[] | string {
  const want = asciiLower(family);
  const out: ParsedFace[] = [];
  for (const face of document.fonts) {
    if (asciiLower(familyOf(face)) !== want) continue;
    const style = styleOf(face.style);
    if (style === null) {
      return `the family "${family}" has a face whose style reads back as ${JSON.stringify(face.style)}; a family's faces may be normal or italic only`;
    }
    const weight = weightRange(face.weight);
    const stretch = stretchRange(face.stretch);
    if (!weight || !stretch) {
      return `the family "${family}" has a face whose weight or stretch reads back as ${JSON.stringify(weight ? face.stretch : face.weight)}, which the face rule cannot read`;
    }
    const ranges = unicodeRanges(face.unicodeRange);
    if (!ranges) {
      return `the family "${family}" has a face whose unicodeRange reads back as ${JSON.stringify(face.unicodeRange)}, which the face rule cannot read`;
    }
    out.push({ face, weight, stretch, style, ranges });
  }
  return out;
}

const within = (r: Range, v: number) => r[0] <= v && v <= r[1];

/** The matching faces of a request, or why there are none to draw from. */
function matching(req: FontRequest): ParsedFace[] | string {
  const faces = familyFaces(req.family);
  if (typeof faces === 'string') return faces;
  if (faces.length === 0) {
    return `the family "${req.family}" has no face in document.fonts`;
  }
  const m = faces.filter(
    (f) =>
      within(f.stretch, 100) &&
      f.style === req.style &&
      within(f.weight, req.weight)
  );
  if (m.length === 0) {
    return `no face of "${req.family}" matches weight ${req.weight}, style ${req.style}, stretch normal`;
  }
  const a = m[0]!;
  for (const f of m) {
    if (
      f.weight[0] !== a.weight[0] ||
      f.weight[1] !== a.weight[1] ||
      f.stretch[0] !== a.stretch[0] ||
      f.stretch[1] !== a.stretch[1]
    ) {
      return `the faces of "${req.family}" that match weight ${req.weight}, style ${req.style} have different descriptors, so the browser may draw from either set`;
    }
  }
  return m;
}

/** The code points of a text as the canvas draws it: ASCII white space as U+0020. */
function codePoints(text: string): number[] {
  const out = new Set<number>();
  for (const ch of text.replace(/[\t\n\f\r ]/g, ' '))
    out.add(ch.codePointAt(0)!);
  return [...out];
}

const hex = (cp: number) =>
  `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * Throws unless the text is loaded at the request (§5.11's face rule): no
 * face of the family is oblique or unreadable, the matching faces share
 * one set of descriptors, every code point lies in a loaded matching face
 * and every matching face that covers it is loaded, and
 * `document.fonts.check()` holds. The empty text is always loaded.
 */
export function checkText(req: FontRequest, font: string, text: string): void {
  if (text === '') return;
  const m = matching(req);
  if (typeof m === 'string') throw new Error(`shader: ${m}`);
  for (const cp of codePoints(text)) {
    const covering = m.filter((f) => f.ranges.some((r) => within(r, cp)));
    if (covering.length === 0) {
      throw new Error(
        `shader: no face of "${req.family}" at weight ${req.weight}, style ${req.style} covers ${hex(cp)} in ${JSON.stringify(text)}`
      );
    }
    if (covering.some((f) => f.face.status !== 'loaded')) {
      throw new Error(
        `shader: a face of "${req.family}" that covers ${hex(cp)} in ${JSON.stringify(text)} is not loaded; await shader.load()`
      );
    }
  }
  if (!document.fonts.check(font, text)) {
    throw new Error(
      `shader: document.fonts.check() fails for ${font} and ${JSON.stringify(text)}`
    );
  }
}

/**
 * Loads every matching face whose range contains one of the text's code
 * points, then throws as `checkText` when the rule still fails.
 */
export async function loadText(
  req: FontRequest,
  font: string,
  text: string
): Promise<void> {
  if (text === '') return;
  const m = matching(req);
  if (typeof m === 'string') throw new Error(`shader: ${m}`);
  const cps = codePoints(text);
  await Promise.all(
    m
      .filter((f) => cps.some((cp) => f.ranges.some((r) => within(r, cp))))
      .map((f) => f.face.load())
  );
  checkText(req, font, text);
}
