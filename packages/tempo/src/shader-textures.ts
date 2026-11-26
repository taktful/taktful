import { ownCopy, TempoError } from './errors.ts';
import {
  checkText,
  isGenericFamily,
  loadText,
  type FontRequest,
} from './shader-fonts.ts';
import { isPathData } from './shader-path.ts';

/**
 * The built-in textures of a shader target (§5.11): text, a text's masks,
 * SVG, paths and images. Each keeps its own scratch canvases and its own
 * loaded pixels (no module state, R10), and rasterises a source
 * synchronously, as a function of the source and of options fixed when it
 * was made.
 */

/** What rasterises a texture's source (§5.11). */
export interface ShaderTexture {
  /**
   * Makes a source ready to rasterise: loads its faces, decodes its image.
   * A texture with load() must have check() (a build error otherwise).
   */
  load?(source: string): Promise<void>;
  /**
   * Throws when the source is not loaded (§5.11's rule for the texture):
   * a text by its faces alone, an image or SVG once load() resolved for it,
   * a path when it is not path data.
   */
  check?(source: string): void;
  /** The source's pixels, synchronously, as a canvas or ImageData (§5.11). */
  rasterize(source: string): HTMLCanvasElement | OffscreenCanvas | ImageData;
}

/**
 * @internal A built-in texture's size, which creation checks against
 * `MAX_TEXTURE_SIZE`.
 */
export const TEXTURE_SIZE = Symbol('tempo.shader.textureSize');
/**
 * @internal On a texture whose `check()` refuses syntax only (a path): its
 * error at creation is a build error, never a source waiting to load.
 */
export const SYNTAX_ONLY = Symbol('tempo.shader.syntaxOnly');

/**
 * @internal On a texture whose rasterize() returns, for a source, pixels it
 * keeps for its life and never changes (an image, an SVG): load() holds
 * them as given rather than a copy.
 */
export const KEPT_PIXELS = Symbol('tempo.shader.keptPixels');

/**
 * @internal Each rasterise function a built-in factory made, and its kind
 * (§5.11.3, Rasterising ahead): `'kept'` when each source has a canvas of
 * its own that nothing draws into again (an image, an SVG), `'scratch'`
 * when every source is drawn into one canvas of the texture's (a text, a
 * text's masks, a path). Keyed by the function, never by a key on the
 * texture, which a spread copies; it holds no graphic's state (R10).
 */
export const KINDS_OF = new WeakMap<object, 'kept' | 'scratch'>();

export interface BuiltinTexture extends ShaderTexture {
  [TEXTURE_SIZE]?: { width: number; height: number };
  [SYNTAX_ONLY]?: true;
  [KEPT_PIXELS]?: true;
}

function buildError(message: string): TempoError {
  return new TempoError('build', `shader: ${message}`);
}

function checkSize(what: string, width: unknown, height: unknown): void {
  for (const [k, v] of [
    ['width', width],
    ['height', height],
  ] as const) {
    if (!(typeof v === 'number' && Number.isInteger(v) && v > 0)) {
      throw buildError(`${what}: ${k} must be a whole number above 0`);
    }
  }
}

interface Scratch {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

/** @internal A 2D canvas to rasterise into (§5.11's rendering state). */
export function scratch(width: number, height: number): Scratch {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', {
    willReadFrequently: true,
    colorSpace: 'srgb',
  });
  if (!context) throw new Error('shader: no 2D canvas to rasterise with');
  return { canvas, context };
}

/** The drawing state every rasterisation starts from, never inherited. */
function baseState(c: CanvasRenderingContext2D): void {
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.filter = 'none';
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.shadowBlur = 0;
  c.shadowColor = 'rgba(0, 0, 0, 0)';
  c.shadowOffsetX = 0;
  c.shadowOffsetY = 0;
  c.lineCap = 'butt';
  c.lineJoin = 'miter';
  c.miterLimit = 10;
  c.setLineDash([]);
  c.lineDashOffset = 0;
}

export interface FontOptions {
  /** One family, not a list; generic families are refused. */
  family: string;
  /** 1 to 1000, default 400. */
  weight?: number;
  /** Default 'normal'. */
  style?: 'normal' | 'italic';
  /** px, above 0 and at most 10000. */
  size: number;
  /** The 2D context's lang, default 'und'. */
  lang?: string;
}

export interface TextLayout {
  width: number;
  height: number;
  /** Where the text's anchor is, in px. Default 0 and the middle. */
  x?: number;
  y?: number;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
}

export interface TextTextureOptions extends TextLayout {
  /** Default white. */
  fill?: string;
  /** An outline drawn under the fill, `lineWidth` px wide. */
  stroke?: string;
  lineWidth?: number;
}

export interface TextMaskOptions extends TextLayout {
  /** The outline's width in px (green). */
  outline: number;
  /** The glow's blur in px (blue). */
  blur: number;
}

export interface Font {
  req: FontRequest;
  /** `style weight size "family"`, the family quoted and escaped. */
  css: string;
  size: number;
  lang: string;
}

/** Checks the font options and the platform (§5.9, §5.11). */
function fontOf(what: string, o: FontOptions): Font {
  const { family, size } = o;
  const weight = o.weight ?? 400;
  const style = o.style ?? 'normal';
  if (typeof family !== 'string' || family.trim() === '') {
    throw buildError(`${what}: family must be a family name`);
  }
  if (isGenericFamily(family)) {
    throw buildError(
      `${what}: the generic family ${family} has no FontFace and differs between machines; add a face under a family of the graphic's own, e.g. new FontFace('Graphic Sans', 'local("DejaVu Sans")')`
    );
  }
  if (
    typeof weight !== 'number' ||
    !Number.isFinite(weight) ||
    weight < 1 ||
    weight > 1000
  ) {
    throw buildError(`${what}: weight must be a number from 1 to 1000`);
  }
  if (style !== 'normal' && style !== 'italic') {
    throw buildError(`${what}: style must be 'normal' or 'italic'`);
  }
  if (
    typeof size !== 'number' ||
    !Number.isFinite(size) ||
    size <= 0 ||
    size > 10000
  ) {
    throw buildError(
      `${what}: size must be a finite number above 0 and at most 10000`
    );
  }
  const lang = o.lang ?? 'und';
  if (typeof lang !== 'string')
    throw buildError(`${what}: lang must be a string`);
  const probe = document.createElement('canvas').getContext('2d');
  if (!probe || !('lang' in probe)) {
    throw buildError(
      `${what}: this browser's 2D context has no lang (Chromium 136 has it), so the texture cannot set the language its glyphs follow`
    );
  }
  const quoted = `"${family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return {
    req: { family, weight, style },
    css: `${style} ${weight} ${size}px ${quoted}`,
    size,
    lang,
  };
}

/** A text's 2D state, set at every rasterisation (§5.11). */
function textState(
  c: CanvasRenderingContext2D,
  font: Font,
  l: TextLayout
): void {
  baseState(c);
  c.font = font.css;
  c.direction = 'ltr';
  (c as CanvasRenderingContext2D & { lang: string }).lang = font.lang;
  c.fontKerning = 'normal';
  c.fontStretch = 'normal';
  c.fontVariantCaps = 'normal';
  c.letterSpacing = '0px';
  c.wordSpacing = '0px';
  c.textRendering = 'auto';
  c.textAlign = l.align ?? 'left';
  c.textBaseline = l.baseline ?? 'middle';
}

function textTextureOf(
  what: string,
  o: TextLayout & FontOptions,
  draw: (text: string, font: Font) => HTMLCanvasElement | ImageData
): BuiltinTexture {
  checkSize(what, o.width, o.height);
  const font = fontOf(what, o);
  const t: BuiltinTexture = {
    [TEXTURE_SIZE]: { width: o.width, height: o.height },
    load: (text) => loadText(font.req, font.css, text),
    check: (text) => checkText(font.req, font.css, text),
    rasterize(text) {
      checkText(font.req, font.css, text);
      return draw(text, font);
    },
  };
  KINDS_OF.set(t.rasterize, 'scratch');
  return t;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * @internal A text drawn into a 2D context with its state set first, as a
 * text texture rasterises it (§5.11). Tests pass contexts of their own.
 */
export function drawText(
  c: Context2D,
  options: TextTextureOptions,
  font: Font,
  text: string
): void {
  const { width, height } = options;
  textState(c as CanvasRenderingContext2D, font, options);
  c.clearRect(0, 0, width, height);
  if (text === '') return;
  const x = options.x ?? 0;
  const y = options.y ?? height / 2;
  if (options.stroke && options.lineWidth) {
    c.lineJoin = 'round';
    c.lineWidth = options.lineWidth;
    c.strokeStyle = options.stroke;
    c.strokeText(text, x, y);
  }
  c.fillStyle = options.fill ?? '#ffffff';
  c.fillText(text, x, y);
}

/** @internal The checked font of text texture options, for `drawText`. */
export function textFont(options: FontOptions): Font {
  return fontOf('textTexture', ownCopy(options) as unknown as FontOptions);
}

/** A text: Canvas 2D `fillText`, with an optional outline (§5.11). */
export function textTexture(
  options: TextTextureOptions & FontOptions
): ShaderTexture {
  const o = ownCopy(options) as unknown as TextTextureOptions & FontOptions;
  let s: Scratch | undefined;
  return textTextureOf('textTexture', o, (text, font) => {
    s ??= scratch(o.width, o.height);
    drawText(s.context, o, font, text);
    return s.canvas;
  });
}

/**
 * A text's masks, made when it is rasterised (§5.11): red is the fill,
 * green the fill with an outline `outline` px wide, blue the fill blurred
 * by `blur` px (a glow), alpha 1. A shader reads all three with one sample.
 */
export function textMaskTexture(
  options: TextMaskOptions & FontOptions
): ShaderTexture {
  const o = ownCopy(options) as unknown as TextMaskOptions & FontOptions;
  let layers: Scratch[] | undefined;
  let out: Scratch | undefined;
  return textTextureOf('textMaskTexture', o, (text, font) => {
    const { width, height } = o;
    layers ??= [0, 1, 2].map(() => scratch(width, height));
    out ??= scratch(width, height);
    const image = out.context.createImageData(width, height);
    const px = image.data;
    if (text === '') return image;
    const x = o.x ?? 0;
    const y = o.y ?? height / 2;
    const data = layers.map(({ context: c }, i) => {
      textState(c, font, o);
      c.clearRect(0, 0, width, height);
      c.fillStyle = '#ffffff';
      c.strokeStyle = '#ffffff';
      c.filter = i === 2 ? `blur(${o.blur}px)` : 'none';
      if (i === 1) {
        c.lineJoin = 'round';
        c.lineWidth = o.outline * 2;
        c.strokeText(text, x, y);
      }
      c.fillText(text, x, y);
      return c.getImageData(0, 0, width, height).data;
    });
    const [fill, line, glow] = data as [
      Uint8ClampedArray,
      Uint8ClampedArray,
      Uint8ClampedArray,
    ];
    for (let i = 0; i < px.length; i += 4) {
      px[i] = fill[i + 3]!;
      px[i + 1] = line[i + 3]!;
      px[i + 2] = glow[i + 3]!;
      px[i + 3] = 255;
    }
    return image;
  });
}

export interface PathTextureOptions {
  width: number;
  height: number;
  /** Default white. */
  fill?: string;
  stroke?: string;
  lineWidth?: number;
}

/**
 * A shape from SVG path data, drawn with `Path2D` after a check against the
 * path data grammar; it needs no loading (§5.11).
 */
export function pathTexture(options: PathTextureOptions): ShaderTexture {
  const o = ownCopy(options) as unknown as PathTextureOptions;
  checkSize('pathTexture', o.width, o.height);
  let s: Scratch | undefined;
  const check = (d: string) => {
    if (d !== '' && !isPathData(d)) {
      throw new Error(
        `shader: ${JSON.stringify(d.length > 60 ? `${d.slice(0, 57)}...` : d)} is not SVG path data`
      );
    }
  };
  const t: BuiltinTexture = {
    [TEXTURE_SIZE]: { width: o.width, height: o.height },
    [SYNTAX_ONLY]: true,
    check,
    rasterize(d) {
      check(d);
      const { width, height } = o;
      s ??= scratch(width, height);
      const c = s.context;
      baseState(c);
      c.clearRect(0, 0, width, height);
      if (d === '') return s.canvas;
      const path = new Path2D(d);
      c.fillStyle = o.fill ?? '#ffffff';
      c.fill(path);
      if (o.stroke && o.lineWidth) {
        c.lineWidth = o.lineWidth;
        c.strokeStyle = o.stroke;
        c.stroke(path);
      }
      return s.canvas;
    },
  };
  KINDS_OF.set(t.rasterize, 'scratch');
  return t;
}

const ANIMATION_ELEMENTS = new Set([
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'discard',
]);
const REFERENCE_ELEMENTS = new Set(['image', 'feimage', 'foreignobject']);

/**
 * CSS text with comments removed and escapes decoded (CSS Syntax), or null
 * for an escape the decoder cannot read. With `keepComments`, escapes only:
 * the removal is not string-aware, so `"/*"` in a string would hide what
 * follows it.
 */
export function decodeCss(css: string, keepComments = false): string | null {
  let s = '';
  // Comments, an unterminated one to the end.
  for (let i = 0; i < css.length;) {
    if (!keepComments && css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
      continue;
    }
    s += css[i];
    i++;
  }
  let out = '';
  for (let i = 0; i < s.length;) {
    const c = s[i]!;
    if (c !== '\\') {
      out += c;
      i++;
      continue;
    }
    const next = s[i + 1];
    if (next === undefined || next === '\n' || next === '\r' || next === '\f') {
      return null;
    }
    const m = /^[0-9a-fA-F]{1,6}/.exec(s.slice(i + 1, i + 7));
    if (m) {
      let cp = parseInt(m[0], 16);
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        cp = 0xfffd;
      }
      out += String.fromCodePoint(cp);
      i += 1 + m[0].length;
      // One white space after a hex escape belongs to it.
      if (s[i] === '\r' && s[i + 1] === '\n') i += 2;
      else if (s[i] !== undefined && /[ \t\n\r\f]/.test(s[i]!)) i++;
      continue;
    }
    out += next;
    i += 2;
  }
  return out;
}

function checkStyle(css: string, where: string): void {
  // Without comments, and with them, since a comment's opener inside a
  // string is not one: "/*" there would hide what follows.
  for (const text of [decodeCss(css), decodeCss(css, true)]) {
    if (text === null) {
      throw new Error(
        `shader: SVG: a style in ${where} has an escape that cannot be read`
      );
    }
    const t = text.toLowerCase();
    for (const word of ['animation', 'transition', '@import']) {
      if (t.includes(word)) {
        throw new Error(`shader: SVG: a style in ${where} mentions ${word}`);
      }
    }
  }
}

/**
 * Throws for markup an SVG texture refuses (§5.11): a parse error,
 * animation, a reference to other content, a stylesheet it would load, a
 * style that animates.
 */
export function checkSvg(markup: string): void {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('shader: SVG: the markup does not parse');
  }
  const walk = (n: Node) => {
    if (
      n.nodeType === 7 &&
      (n as ProcessingInstruction).target === 'xml-stylesheet'
    ) {
      throw new Error('shader: SVG: an xml-stylesheet processing instruction');
    }
    for (const c of n.childNodes) walk(c);
  };
  walk(doc);
  for (const el of doc.getElementsByTagName('*')) {
    const name = el.localName.toLowerCase();
    if (ANIMATION_ELEMENTS.has(name)) {
      throw new Error(`shader: SVG: an animation element <${el.localName}>`);
    }
    if (REFERENCE_ELEMENTS.has(name)) {
      throw new Error(`shader: SVG: an <${el.localName}> element`);
    }
    if (name === 'link') throw new Error('shader: SVG: a <link> element');
    if (name === 'style') checkStyle(el.textContent ?? '', '<style>');
    const attr = el.getAttribute('style');
    if (attr !== null)
      checkStyle(attr, `the style attribute of <${el.localName}>`);
  }
}

/**
 * Accepted markup decoded from a URL of its own, as an image out of the
 * page, and drawn once at the texture's size (§5.11).
 */
async function decodeSvg(markup: string, width: number, height: number) {
  checkSvg(markup);
  const url = URL.createObjectURL(
    new Blob([markup], { type: 'image/svg+xml' })
  );
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = scratch(width, height);
    baseState(s.context);
    s.context.drawImage(img, 0, 0, width, height);
    return s.canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Pixels kept per source, loaded once (§5.11, "What is kept"). */
function keptPixels(
  what: string,
  width: number,
  height: number,
  decode: (source: string) => Promise<HTMLCanvasElement>
): BuiltinTexture {
  const kept = new Map<string, HTMLCanvasElement>();
  const pending = new Map<string, Promise<void>>();
  let blank: Scratch | undefined;
  const check = (source: string) => {
    if (source !== '' && !kept.has(source)) {
      throw new Error(
        `shader: ${what}: ${JSON.stringify(source.length > 60 ? `${source.slice(0, 57)}...` : source)} is not loaded; await shader.load()`
      );
    }
  };
  const t: BuiltinTexture = {
    [TEXTURE_SIZE]: { width, height },
    [KEPT_PIXELS]: true,
    load(source) {
      if (source === '' || kept.has(source)) return Promise.resolve();
      let p = pending.get(source);
      if (!p) {
        p = decode(source).then(
          (canvas) => {
            kept.set(source, canvas);
            pending.delete(source);
          },
          (e) => {
            pending.delete(source);
            throw e;
          }
        );
        pending.set(source, p);
      }
      return p;
    },
    check,
    rasterize(source) {
      check(source);
      if (source === '') {
        blank ??= scratch(width, height);
        blank.context.clearRect(0, 0, width, height);
        return blank.canvas;
      }
      return kept.get(source)!;
    },
  };
  KINDS_OF.set(t.rasterize, 'kept');
  return t;
}

/** Static SVG markup, drawn once at width × height by load() (§5.11). */
export function svgTexture(options: {
  width: number;
  height: number;
}): ShaderTexture {
  const { width, height } = ownCopy(options) as typeof options;
  checkSize('svgTexture', width, height);
  return keptPixels('svgTexture', width, height, (markup) =>
    decodeSvg(markup, width, height)
  );
}

/**
 * An image URL, fetched, decoded and drawn once at width × height by
 * load(): its first frame; an `image/svg+xml` blob goes through the SVG
 * check (§5.11).
 */
export function imageTexture(options: {
  width: number;
  height: number;
}): ShaderTexture {
  const { width, height } = ownCopy(options) as typeof options;
  checkSize('imageTexture', width, height);
  return keptPixels('imageTexture', width, height, async (url) => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`shader: imageTexture: ${url}: HTTP ${response.status}`);
    }
    const blob = await response.blob();
    const essence = blob.type.split(';')[0]!.trim().toLowerCase();
    if (essence === 'image/svg+xml') {
      return decodeSvg(await blob.text(), width, height);
    }
    const bitmap = await createImageBitmap(blob, {
      imageOrientation: 'from-image',
      colorSpaceConversion: 'default',
      premultiplyAlpha: 'premultiply',
    });
    try {
      const s = scratch(width, height);
      baseState(s.context);
      s.context.drawImage(bitmap, 0, 0, width, height);
      return s.canvas;
    } finally {
      bitmap.close();
    }
  });
}
