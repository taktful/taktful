/**
 * Colour parsing and OKLab conversion (§5.3.3). Colours are kept as sRGB
 * components in [0, 1] (not clamped, so out-of-gamut OKLab survives) and an
 * alpha in [0, 1].
 */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export interface Oklab {
  L: number;
  a: number;
  b: number;
  alpha: number;
}

// The CSS named colours.
const NAMED_SOURCE =
  'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,' +
  'beige:f5f5dc,bisque:ffe4c4,black:000000,blanchedalmond:ffebcd,blue:0000ff,' +
  'blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,' +
  'chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,' +
  'cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,' +
  'darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,' +
  'darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,' +
  'darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f,' +
  'darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,' +
  'deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,' +
  'floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,' +
  'ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,' +
  'greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,' +
  'indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,' +
  'lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,' +
  'lightcyan:e0ffff,lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,' +
  'lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,' +
  'lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,' +
  'lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,' +
  'magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,' +
  'mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,' +
  'mediumslateblue:7b68ee,mediumspringgreen:00fa9a,mediumturquoise:48d1cc,' +
  'mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1,' +
  'moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,' +
  'olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,' +
  'palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,' +
  'papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,' +
  'powderblue:b0e0e6,purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,' +
  'royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,' +
  'seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,' +
  'slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,' +
  'steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347,' +
  'turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,' +
  'yellow:ffff00,yellowgreen:9acd32';

const NAMED = new Map<string, string>(
  NAMED_SOURCE.split(',').map((pair) => pair.split(':') as [string, string])
);

/**
 * ASCII lower case, as CSS matches keywords and function names (CSS Syntax
 * 3, §2.1): `toLowerCase` maps U+212A KELVIN SIGN to `k`, which would read
 * `blacK` as `black`.
 */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

export function isNamedColor(word: string): boolean {
  const w = asciiLower(word);
  return w === 'transparent' || NAMED.has(w);
}

/** The colour functions this parser understands. */
export const COLOR_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
]);

function hex(h: string): Rgba | null {
  if (!/^[0-9a-f]+$/i.test(h)) return null;
  let r: number, g: number, b: number;
  let a = 255;
  if (h.length === 3 || h.length === 4) {
    const d = [...h].map((c) => parseInt(c + c, 16));
    [r, g, b] = d as [number, number, number];
    if (h.length === 4) a = d[3]!;
  } else if (h.length === 6 || h.length === 8) {
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
    if (h.length === 8) a = parseInt(h.slice(6, 8), 16);
  } else {
    return null;
  }
  return { r: r / 255, g: g / 255, b: b / 255, alpha: a / 255 };
}

/**
 * Splits `fn(a b c / d)` or `fn(a, b, c, d)` arguments. Without commas the
 * components are exactly three, and an alpha only follows a `/`: CSS
 * refuses `rgb(1 2 3 4)` and `rgb(1 2 / 3)` (Chromium 115 and 158, every
 * colour function).
 */
function args(body: string): string[] | null {
  const s = body.trim();
  if (s.includes(',')) {
    const parts = s.split(',').map((p) => p.trim());
    return parts.every((p) => p !== '') ? parts : null;
  }
  const [main, alpha, ...rest] = s.split('/');
  if (rest.length > 0 || main === undefined) return null;
  const parts = main.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  if (alpha !== undefined) parts.push(alpha.trim());
  return parts.every((p) => p !== '') ? parts : null;
}

/** Whether `none` stands for a component: the space-separated syntax only. */
let noneAllowed = false;

function num(s: string): number | null {
  // A missing component is zero when it is not interpolated (CSS Color 4).
  if (s === 'none') return noneAllowed ? 0 : null;
  // A point only with a digit after it, as in CSS: `1.` is no number. And
  // `\d+(?:\.\d+)?`, which reads a run of digits one way, not a form that
  // splits it many ways and fails on a long one in quadratic time
  // (values.ts, NUMBER_RE).
  if (!/^[+-]?(\d+(?:\.\d+)?|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  return Number(s);
}

/** A number or a percentage, with 100% mapped to `full`. */
function numOrPct(s: string, full: number): number | null {
  if (s.endsWith('%')) {
    const n = num(s.slice(0, -1));
    return n === null ? null : (n / 100) * full;
  }
  return num(s);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function alphaOf(s: string | undefined): number | null {
  if (s === undefined) return 1;
  const a = numOrPct(s, 1);
  return a === null ? null : Math.min(1, Math.max(0, a));
}

/** A hue: a number, as in `num`, and an optional angle unit. */
const HUE_RE =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i;

function hue(s: string): number | null {
  if (s === 'none') return noneAllowed ? 0 : null;
  const m = HUE_RE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  switch ((m[2] ?? 'deg').toLowerCase()) {
    case 'rad':
      return (n * 180) / Math.PI;
    case 'grad':
      return n * 0.9;
    case 'turn':
      return n * 360;
    default:
      return n;
  }
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/** Parses a CSS colour, or returns null. `currentColor` is resolved earlier. */
export function parseColor(input: string): Rgba | null {
  const s = asciiLower(input.trim());
  if (s === 'transparent') return { r: 0, g: 0, b: 0, alpha: 0 };
  const named = NAMED.get(s);
  if (named) return hex(named);
  if (s.startsWith('#')) return hex(s.slice(1));
  const m = /^([a-z]+)\((.*)\)$/s.exec(s);
  if (!m || !COLOR_FUNCTIONS.has(m[1]!)) return null;
  noneAllowed = !m[2]!.includes(',');
  try {
    return parseFunction(m[1]!, m[2]!);
  } finally {
    noneAllowed = false;
  }
}

function parseFunction(fn: string, body: string): Rgba | null {
  if (fn === 'color') return parseColorFn(body);
  const a = args(body);
  if (!a || a.length < 3 || a.length > 4) return null;
  // The legacy comma syntax is for rgb() and hsl() only.
  if (
    !noneAllowed &&
    fn !== 'rgb' &&
    fn !== 'rgba' &&
    fn !== 'hsl' &&
    fn !== 'hsla'
  )
    return null;
  const alpha = alphaOf(a[3]);
  if (alpha === null) return null;
  if (fn === 'rgb' || fn === 'rgba') {
    const c = a.slice(0, 3).map((v) => numOrPct(v, 255));
    if (c.some((v) => v === null)) return null;
    // CSS clamps each channel to [0, 255] when it parses the colour.
    const [r, g, b] = (c as number[]).map((v) => clamp01(v / 255));
    return { r: r!, g: g!, b: b!, alpha };
  }
  if (fn === 'hsl' || fn === 'hsla') {
    const h = hue(a[0]!);
    const sat = numOrPct(a[1]!, 1);
    const lig = numOrPct(a[2]!, 1);
    if (h === null || sat === null || lig === null) return null;
    // Bare numbers are percentages in the modern syntax.
    const sv = clamp01(a[1]!.endsWith('%') ? sat : sat / 100);
    const lv = clamp01(a[2]!.endsWith('%') ? lig : lig / 100);
    const [r, g, b] = hslToRgb(((h % 360) + 360) % 360, sv, lv);
    return { r, g, b, alpha };
  }
  if (fn === 'hwb') {
    const h = hue(a[0]!);
    // Numbers and percentages both run to 100.
    const w = numOrPct(a[1]!, 100);
    const bl = numOrPct(a[2]!, 100);
    if (h === null || w === null || bl === null) return null;
    const wv = clamp01(w / 100);
    const bv = clamp01(bl / 100);
    if (wv + bv >= 1) {
      const gray = wv / (wv + bv);
      return { r: gray, g: gray, b: gray, alpha };
    }
    const [r, g, b] = hslToRgb(((h % 360) + 360) % 360, 1, 0.5).map(
      (c) => c * (1 - wv - bv) + wv
    ) as [number, number, number];
    return { r, g, b, alpha };
  }
  if (fn === 'lab' || fn === 'lch') {
    const L = numOrPct(a[0]!, 100);
    if (L === null) return null;
    let A: number;
    let B: number;
    if (fn === 'lab') {
      const x = numOrPct(a[1]!, 125);
      const y = numOrPct(a[2]!, 125);
      if (x === null || y === null) return null;
      [A, B] = [x, y];
    } else {
      const C = numOrPct(a[1]!, 150);
      const H = hue(a[2]!);
      if (C === null || H === null) return null;
      const rad = (H * Math.PI) / 180;
      A = Math.max(0, C) * Math.cos(rad);
      B = Math.max(0, C) * Math.sin(rad);
    }
    // CSS clamps the lightness to [0, 100] when it parses the colour.
    return xyzD65ToRgb(
      d50ToD65(labToXyzD50(Math.min(100, Math.max(0, L)), A, B)),
      alpha
    );
  }
  if (fn === 'oklab') {
    const L = numOrPct(a[0]!, 1);
    const A = numOrPct(a[1]!, 0.4);
    const B = numOrPct(a[2]!, 0.4);
    if (L === null || A === null || B === null) return null;
    return oklabToRgb({ L: clamp01(L), a: A, b: B, alpha });
  }
  // oklch
  const L = numOrPct(a[0]!, 1);
  const C = numOrPct(a[1]!, 0.4);
  const H = hue(a[2]!);
  if (L === null || C === null || H === null) return null;
  const rad = (H * Math.PI) / 180;
  const c = Math.max(0, C);
  return oklabToRgb({
    L: clamp01(L),
    a: c * Math.cos(rad),
    b: c * Math.sin(rad),
    alpha,
  });
}

const toLinear = (c: number) =>
  Math.abs(c) <= 0.04045
    ? c / 12.92
    : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4;
const fromLinear = (c: number) =>
  Math.abs(c) <= 0.0031308
    ? c * 12.92
    : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055);

/** sRGB to OKLab (Björn Ottosson's matrices). */
export function rgbToOklab({ r, g, b, alpha }: Rgba): Oklab {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb
  );
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha,
  };
}

export function oklabToRgb({ L, a, b, alpha }: Oklab): Rgba {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    alpha,
  };
}

/**
 * Interpolates two colours at p in [0, 1], with premultiplied alpha, or
 * with `straight`, each coordinate and the alpha on their own: a fully
 * transparent end keeps its colour, as it was parsed.
 */
export function mixOklab(x: Rgba, y: Rgba, p: number, straight = false): Oklab {
  const a = rgbToOklab(x);
  const b = rgbToOklab(y);
  const alpha = a.alpha + (b.alpha - a.alpha) * p;
  if (straight) {
    const l = (u: number, v: number) => u + (v - u) * p;
    return { L: l(a.L, b.L), a: l(a.a, b.a), b: l(a.b, b.b), alpha };
  }
  if (alpha === 0) return { L: 0, a: 0, b: 0, alpha: 0 };
  const pm = (u: number, v: number) =>
    (u * a.alpha + (v * b.alpha - u * a.alpha) * p) / alpha;
  return { L: pm(a.L, b.L), a: pm(a.a, b.a), b: pm(a.b, b.b), alpha };
}

/** As `mixOklab`, in sRGB: GSAP's mix with `straight`. */
export function mixSrgb(x: Rgba, y: Rgba, p: number, straight = false): Rgba {
  const alpha = x.alpha + (y.alpha - x.alpha) * p;
  if (straight) {
    const l = (u: number, v: number) => u + (v - u) * p;
    return { r: l(x.r, y.r), g: l(x.g, y.g), b: l(x.b, y.b), alpha };
  }
  if (alpha === 0) return { r: 0, g: 0, b: 0, alpha: 0 };
  const pm = (u: number, v: number) =>
    (u * x.alpha + (v * y.alpha - u * x.alpha) * p) / alpha;
  return { r: pm(x.r, y.r), g: pm(x.g, y.g), b: pm(x.b, y.b), alpha };
}

type Vec3 = [number, number, number];
type Mat3 = readonly [Vec3, Vec3, Vec3];

function mul(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

// Matrices and transfer functions from the CSS Color 4 sample code.
const D50_WHITE: Vec3 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

const D50_TO_D65: Mat3 = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];

const XYZ_D65_TO_LINEAR_SRGB: Mat3 = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];

const LINEAR_SRGB_TO_XYZ_D65: Mat3 = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
];

const LINEAR_P3_TO_XYZ_D65: Mat3 = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];

const LINEAR_A98_TO_XYZ_D65: Mat3 = [
  [0.5766690429101305, 0.1855582379065463, 0.1882286462349947],
  [0.29734497525053605, 0.6273635662554661, 0.07529145849399788],
  [0.02703136138641234, 0.07068885253582723, 0.9913375368376388],
];

const LINEAR_REC2020_TO_XYZ_D65: Mat3 = [
  [0.6369580483012914, 0.14461690358620832, 0.1688809751641721],
  [0.2627002120112671, 0.6779980715188708, 0.05930171646986196],
  [0, 0.028072693049087428, 1.060985057710791],
];

const LINEAR_PROPHOTO_TO_XYZ_D50: Mat3 = [
  [0.7977604896723027, 0.13518583717574031, 0.0313493495815248],
  [0.2880711282292934, 0.7118432178101014, 0.00008565396060525902],
  [0, 0, 0.8251046025104601],
];

const d50ToD65 = (v: Vec3): Vec3 => mul(D50_TO_D65, v);

/** CIE Lab (D50) to XYZ (D50). */
function labToXyzD50(L: number, a: number, b: number): Vec3 {
  const k = 24389 / 27;
  const e = 216 / 24389;
  const f1 = (L + 16) / 116;
  const f0 = a / 500 + f1;
  const f2 = f1 - b / 200;
  const x = f0 ** 3 > e ? f0 ** 3 : (116 * f0 - 16) / k;
  const y = L > k * e ? f1 ** 3 : L / k;
  const z = f2 ** 3 > e ? f2 ** 3 : (116 * f2 - 16) / k;
  return [x * D50_WHITE[0], y * D50_WHITE[1], z * D50_WHITE[2]];
}

function xyzD65ToRgb(xyz: Vec3, alpha: number): Rgba {
  const [r, g, b] = mul(XYZ_D65_TO_LINEAR_SRGB, xyz).map(fromLinear) as Vec3;
  return { r, g, b, alpha };
}

const signed = (c: number, f: (x: number) => number) =>
  Math.sign(c) * f(Math.abs(c));

/** Linearises a component of an RGB space, to XYZ D65 or D50. */
const SPACES: Record<
  string,
  { linear: (c: number) => number; m: Mat3; d50?: boolean }
> = {
  srgb: { linear: toLinear, m: LINEAR_SRGB_TO_XYZ_D65 },
  'srgb-linear': { linear: (c) => c, m: LINEAR_SRGB_TO_XYZ_D65 },
  'display-p3': { linear: toLinear, m: LINEAR_P3_TO_XYZ_D65 },
  'a98-rgb': {
    linear: (c) => signed(c, (x) => x ** (563 / 256)),
    m: LINEAR_A98_TO_XYZ_D65,
  },
  'prophoto-rgb': {
    linear: (c) => signed(c, (x) => (x <= 16 / 512 ? x / 16 : x ** 1.8)),
    m: LINEAR_PROPHOTO_TO_XYZ_D50,
    d50: true,
  },
  rec2020: {
    linear: (c) =>
      signed(c, (x) => {
        const a = 1.09929682680944;
        const b = 0.018053968510807;
        return x < b * 4.5 ? x / 4.5 : ((x + a - 1) / a) ** (1 / 0.45);
      }),
    m: LINEAR_REC2020_TO_XYZ_D65,
  },
};

/** `color(space c1 c2 c3 / alpha)`. Components are not clamped (CSS Color 4). */
function parseColorFn(body: string): Rgba | null {
  if (body.includes(',')) return null;
  const [main, alphaText, ...rest] = body.split('/');
  if (rest.length > 0 || main === undefined) return null;
  const parts = main.trim().split(/\s+/);
  if (parts.length !== 4) return null;
  const space = parts[0]!;
  const c = parts.slice(1).map((v) => numOrPct(v, 1));
  if (c.some((v) => v === null)) return null;
  const alpha = alphaOf(alphaText?.trim());
  if (alpha === null) return null;
  const v = c as number[] as Vec3;
  if (space === 'srgb') return { r: v[0], g: v[1], b: v[2], alpha };
  if (space === 'xyz' || space === 'xyz-d65') return xyzD65ToRgb(v, alpha);
  if (space === 'xyz-d50') return xyzD65ToRgb(d50ToD65(v), alpha);
  // Own keys only: `constructor` or `__proto__` from update data is not a
  // colour space (Fable).
  const sp = Object.hasOwn(SPACES, space) ? SPACES[space] : undefined;
  if (!sp) return null;
  const xyz = mul(sp.m, v.map(sp.linear) as Vec3);
  return xyzD65ToRgb(sp.d50 ? d50ToD65(xyz) : xyz, alpha);
}
