// The SVG element names a template's root is made as SVG by, with SVG's
// mixed-case names (svgTagCase below); invented filter primitives (feFoo)
// and animation elements (animateFoo) by pattern.
const svgTags = [
  'svg',
  'path',
  'rect',
  'circle',
  'line',
  'polyline',
  'polygon',
  'ellipse',
  'text',
  'tspan',
  'g',
  'defs',
  'mask',
  'clipPath',
  'linearGradient',
  'radialGradient',
  'stop',
  'use',
  'image',
  'symbol',
  'pattern',
  'marker',
  'textPath',
  'foreignObject',
  'title',
  'desc',
  'filter',
  'animate',
];

/**
 * The whitespace written around a template's root element, by the element:
 * not a node when the template is called on its own, but text around the
 * element where it is a child value of another template, as in lit. `own`
 * is the template the element was written in; `wrapper` is the template
 * whose root it was as a value in the latest call to `html`, placed or not,
 * which replaces an earlier one's, so wrapping one element again and again
 * doesn't pile whitespace up.
 */
const own = new WeakMap<Element, [before: string, after: string]>();
const wrapper = new WeakMap<Element, [before: string, after: string]>();

/** The whitespace a template places around `el`: the wrapper's, then its own. */
const marginsOf = (el: Element): [string, string] | undefined => {
  const o = own.get(el);
  const w = wrapper.get(el);
  if (!o && !w) return undefined;
  return [(w?.[0] ?? '') + (o?.[0] ?? ''), (o?.[1] ?? '') + (w?.[1] ?? '')];
};

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const MATHML = 'http://www.w3.org/1998/Math/MathML';

/** A table of mixed-case names by their lowercase form. */
const byLowercase = (names: string) =>
  new Map(names.split(' ').map((name) => [name.toLowerCase(), name]));

// The SVG tag names HTML's parser gives in mixed case: inside an <svg> it
// lowercases a tag name, then looks it up here, so <foreignobject> is a
// foreignObject.
const svgTagCase = byLowercase(
  'altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient radialGradient textPath'
);

// The same for SVG attribute names, so viewbox is viewBox.
const svgAttributeCase = byLowercase(
  'attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits diffuseConstant edgeMode filterUnits glyphRef gradientTransform gradientUnits kernelMatrix kernelUnitLength keyPoints keySplines keyTimes lengthAdjust limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits numOctaves pathLength patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha preserveAspectRatio primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures specularConstant specularExponent spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage tableValues targetX targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan'
);

// The attributes HTML's parser puts in a namespace on an SVG or MathML
// element.
const XLINK = 'http://www.w3.org/1999/xlink';
const XML = 'http://www.w3.org/XML/1998/namespace';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const foreignAttributes = new Map([
  ['xlink:actuate', XLINK],
  ['xlink:arcrole', XLINK],
  ['xlink:href', XLINK],
  ['xlink:role', XLINK],
  ['xlink:show', XLINK],
  ['xlink:title', XLINK],
  ['xlink:type', XLINK],
  ['xml:lang', XML],
  ['xml:space', XML],
  ['xmlns', XMLNS],
  ['xmlns:xlink', XMLNS],
]);

/** `name` with A to Z lowercased, as HTML lowercases a name; `Ä` stays. */
const asciiLower = (name: string) =>
  name.replace(/[A-Z]+/g, (upper) => upper.toLowerCase());

// The names above, and SVG's mixed-case ones, lower-cased.
const svgNames = new Set(
  [...svgTags, ...svgTagCase.values()].map((name) => name.toLowerCase())
);

/**
 * Whether a template's root `type` is made in the SVG namespace: an SVG
 * name in any case, as HTML's parser matches one in an <svg>, or an
 * invented feFoo or animateFoo, written so.
 */
const isSvg = (type: string) =>
  svgNames.has(asciiLower(type)) || /^(fe[A-Z]|animate)[A-Za-z]*$/.test(type);

/**
 * Set an attribute by its name, as HTML's parser makes it. An older
 * browser's setAttribute(), as Chromium 115's, refuses a name that isn't an
 * XML name, as `@click`, `✓` or one with a U+FFFD, which HTML's parser
 * makes; such a name is set from an attribute HTML's parser made.
 */
function setNamed(element: Element, name: string, value: string) {
  try {
    element.setAttribute(name, value);
  } catch (error) {
    // HTML's whitespace is ASCII; a U+00A0 or U+2028 is part of a name.
    if (!(error instanceof DOMException) || /[\t\n\f\r />="'\0]/.test(name)) {
      throw error;
    }
    const template = document.createElement('template');
    template.innerHTML = `<i ${name}></i>`;
    const attr = (template.content.firstChild as Element).attributes[0];
    // HTML's parser lowercases a name, as setAttribute() does on an HTML
    // element; in SVG or MathML, a name here is lower case already.
    const lower = asciiLower(name);
    if (attr?.name !== lower) {
      throw new Error(
        `html: the attribute ${name}= in <${element.localName}>; HTML's parser makes it, but this browser's setAttribute() refuses the name`
      );
    }
    const parsed = attr.cloneNode() as Attr;
    parsed.value = value;
    element.setAttributeNode(parsed);
  }
}

/**
 * Make an element in `ns` named `name`, as HTML's parser names it, with
 * `is` as a customized built-in element. An older browser's createElement(),
 * as Chromium 115's, refuses a name that isn't an XML name, as one with a
 * U+FFFD (from a NUL) or a <, which HTML's parser makes; and
 * createElementNS() splits a name with a : into a prefix and a local name,
 * or refuses it, where HTML's parser makes the whole name the local name,
 * with no prefix. Such an element is taken from a parse.
 */
function createNamed(ns: string, name: string, is?: string): Element {
  // HTML's parser lowercases A to Z in a name, as createElement() does in
  // HTML; an SVG or MathML name here has the case HTML's parser gives.
  const localName = ns === HTML_NS ? asciiLower(name) : name;
  const asParsed = (node: unknown): node is Element =>
    node instanceof Element &&
    node.namespaceURI === ns &&
    node.localName === localName &&
    node.prefix === null;
  let made: Element | undefined;
  try {
    made =
      ns !== HTML_NS
        ? document.createElementNS(ns, name)
        : is === undefined
          ? document.createElement(name)
          : document.createElement(name, { is });
  } catch (error) {
    // A name never has HTML's whitespace, a / or a >; a NUL is a U+FFFD.
    if (!(error instanceof DOMException) || /[\t\n\f\r />\0]/.test(name)) {
      throw error;
    }
  }
  if (asParsed(made)) return made;
  const template = document.createElement('template');
  const within = ns === SVG ? 'svg' : ns === MATHML ? 'math' : '';
  const isAttribute =
    is === undefined
      ? ''
      : ` is="${is.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
  template.innerHTML = within
    ? `<${within}><${name}>`
    : `<${name}${isAttribute}>`;
  let parsed = template.content.firstChild;
  if (within) parsed = parsed?.firstChild ?? null;
  if (!asParsed(parsed)) {
    throw new Error(
      made
        ? `html: the element <${name}>; HTML's parser makes it with the local name ${JSON.stringify(localName)} and no prefix, but this browser makes another element of the name`
        : `html: the element <${name}>; HTML's parser makes it, but this browser's createElement() refuses the name`
    );
  }
  return document.adoptNode(parsed);
}

/** Set an attribute on an element in `ns` under the name HTML's parser gives it. */
function setAttribute(
  element: Element,
  ns: string,
  key: string,
  value: string
) {
  if (ns === HTML_NS) {
    setNamed(element, key, value);
    return;
  }
  const name = asciiLower(key);
  const space = foreignAttributes.get(name);
  if (space) element.setAttributeNS(space, name, value);
  else if (ns === SVG)
    setNamed(element, svgAttributeCase.get(name) ?? name, value);
  else
    setNamed(element, name === 'definitionurl' ? 'definitionURL' : name, value);
}

/** Markup from `unsafeHTML()`, parsed where a template places it. */
class UnsafeHTML {
  markup: string;
  constructor(markup: string) {
    this.markup = markup;
  }
}

/**
 * Trusted markup as a child value of an `html` template, as lit's
 * `unsafeHTML`: `` html`<i class="icon">${unsafeHTML(svgString)}</i>` ``.
 *
 * The markup is not sanitised: it must be trusted, never text from data.
 * A `<script>` in it doesn't run, but event handler attributes (`onerror`)
 * and `javascript:` URLs do. It parses with the browser's HTML parser, so
 * it gets HTML's own fix-ups, and anew wherever it is placed, so one value
 * can be placed twice. Inside an SVG element it parses as SVG, so `<path>`
 * markup works there, except in a `<foreignObject>`, `<title>` or `<desc>`,
 * where it parses as HTML, as HTML's parser has it. Inside a MathML element
 * it parses as MathML, and as HTML where HTML's parser reads HTML there: in
 * an `<mi>`, `<mo>`, `<mn>`, `<ms>` or `<mtext>` (but an `<mglyph>` or
 * `<malignmark>`), and in an `<annotation-xml>` with an HTML encoding. In
 * SVG or MathML, an HTML element such as a `<div>`, a `</svg>` or
 * `</math>`, or the end tag of the MathML element it is placed in (`</mi>`
 * in an `<mi>`), ends it, and markup from there on is dropped. It is allowed
 * only as a child value; in an attribute it throws.
 */
export function unsafeHTML(markup: string): UnsafeHTML {
  return new UnsafeHTML(String(markup));
}

// The SVG elements whose content HTML's parser reads as HTML.
const htmlInSvg = new Set(['foreignObject', 'title', 'desc']);
// The encodings that make a MathML <annotation-xml>'s content HTML.
const htmlEncodings = ['text/html', 'application/xhtml+xml'];

/** The nodes `markup` parses into as children of `parent`. */
function parseMarkup(parent: Element, markup: string): DocumentFragment {
  const template = document.createElement('template');
  const name = parent.localName;
  // The elements to parse the markup in, as HTML's parser would read it in
  // `parent`: an <svg>, a <math>, or a MathML element whose content is read
  // as HTML, in part or whole.
  let open: string[] = [];
  if (parent.namespaceURI === SVG && !htmlInSvg.has(name)) open = ['svg'];
  else if (parent.namespaceURI === MATHML) {
    open = ['math'];
    if (mathText.has(name)) open.push(name);
    else if (name === 'annotation-xml') {
      const encoding = asciiLower(parent.getAttribute('encoding') ?? '');
      open.push(
        htmlEncodings.includes(encoding)
          ? `annotation-xml encoding="${encoding}"`
          : name
      );
    }
  }
  if (!open.length) {
    template.innerHTML = markup;
    return template.content;
  }
  template.innerHTML = `${open.map((tag) => `<${tag}>`).join('')}${markup}`;
  let inner = template.content.firstChild!;
  for (let depth = 1; depth < open.length; depth++) inner = inner.firstChild!;
  const fragment = document.createDocumentFragment();
  fragment.append(...inner.childNodes);
  return fragment;
}

// A character reference, or as much of one as HTML's parser reads: a named
// one runs as far as letters and digits go, and the parser decodes the
// longest name it knows from the start.
const reference = /&(#[xX]?[0-9a-fA-F]*;?|[A-Za-z0-9]+;?)/g;

/** A template's static text with its character references decoded. */
function decodeText(text: string): string {
  if (!text.includes('&')) return text;
  let decoded = decodedText.get(text);
  if (decoded === undefined) {
    const textarea = document.createElement('textarea');
    // textContent, not value: value turns a CR (&#13;) into a LF.
    decoded = text.replace(reference, (ref) => {
      textarea.innerHTML = ref;
      return textarea.textContent!;
    });
    decodedText.set(text, decoded);
  }
  return decoded;
}

// Decoded static parts, by their text: a template's static parts are the
// same strings at every build. Keyed by the strings, not by the template,
// so html() called directly with ever new strings would grow these.
const decodedText = new Map<string, string>();
const decodedAttributes = new Map<string, string>();

/** A template's static attribute text with its character references decoded. */
function decodeAttribute(text: string, beforeValue = false): string {
  if (!text.includes('&')) return text;
  // A part a value follows reads as if a letter came next, as lit's marker
  // does: `&copy${v}` stays as written.
  const key = beforeValue ? `${text}z` : text;
  let decoded = decodedAttributes.get(key);
  if (decoded === undefined) {
    // In an attribute, a name without its ; stays as written before = or a
    // letter or digit, so the browser decodes the whole value at once.
    const template = document.createElement('template');
    template.innerHTML = `<i a="${key.replace(/"/g, '&quot;')}"></i>`;
    decoded = (template.content.firstChild as Element).getAttribute('a')!;
    decodedAttributes.set(key, decoded);
  }
  return beforeValue ? decoded.slice(0, -1) : decoded;
}

/**
 * Whether the attributes of a tag, read as HTML's tokenizer reads them up to
 * here, leave a quoted value open: a `>` here would be part of the value.
 */
function quoteOpenIn(attributes: string): boolean {
  let state:
    'before' | 'name' | 'afterName' | 'value' | '"' | "'" | 'quoted' | 'bare' =
    'before';
  for (const char of attributes) {
    const blank = /[ \t\n\f\r]/.test(char);
    switch (state) {
      case 'before':
        if (!blank && char !== '/') state = 'name';
        break;
      case 'name':
        if (blank) state = 'afterName';
        else if (char === '/') state = 'before';
        else if (char === '=') state = 'value';
        break;
      case 'afterName':
        if (char === '/') state = 'before';
        else if (char === '=') state = 'value';
        else if (!blank) state = 'name';
        break;
      case 'value':
        if (char === '"' || char === "'") state = char;
        else if (!blank) state = 'bare';
        break;
      case '"':
      case "'":
        if (char === state) state = 'quoted';
        break;
      case 'quoted':
        state = blank || char === '/' ? 'before' : 'name';
        break;
      case 'bare':
        if (blank) state = 'before';
        break;
    }
  }
  return state === '"' || state === "'";
}

/** Whether a child value is text: no element and no `unsafeHTML()`. */
const isText = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.every(isText)
    : value instanceof Text ||
      !(value instanceof Node || value instanceof UnsafeHTML);

/** What a child value that isn't text is, for an error. */
const valueKind = (value: unknown): string =>
  Array.isArray(value)
    ? valueKind(value.find((item) => !isText(item)))
    : value instanceof UnsafeHTML
      ? 'unsafeHTML()'
      : 'a node';

/** Whitespace outside every element of a template. */
class Blank {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}

/** Props with no prototype, so any attribute name is an own key. */
const noProps = (): Record<string, unknown> => Object.create(null);

/** A prop's value by its name in any case, as HTML reads attribute names. */
const propOf = (props: Record<string, unknown>, name: string) =>
  Object.entries(props).find(([key]) => asciiLower(key) === name)?.[1];

function h(
  type: string,
  ns: string,
  props: Record<string, unknown>,
  children: unknown[]
): Element {
  // HTML's parser makes a customized built-in element (is="…") as that
  // element; setAttribute('is') afterwards wouldn't.
  const is = ns === HTML_NS ? propOf(props, 'is') : undefined;
  const element = createNamed(
    ns,
    type,
    is != null && is !== false ? (is === true ? '' : String(is)) : undefined
  );

  for (const [key, value] of Object.entries(props)) {
    if (value instanceof UnsafeHTML) {
      throw new Error(
        `html: unsafeHTML() in ${key}= in <${type}>; it is allowed only as a child value`
      );
    } else if (key === 'class' || key === 'className') {
      element.setAttribute('class', String(value));
    } else if (key === 'style' && typeof value === 'object' && value) {
      Object.assign((element as HTMLElement).style, value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(
        key.slice(2).toLowerCase(),
        value as EventListener
      );
    } else if (value != null && value !== false) {
      setAttribute(element, ns, key, value === true ? '' : String(value));
    }
  }
  // HTML's parser mutes a media element made with a muted attribute;
  // setAttribute('muted') only sets defaultMuted.
  if (element instanceof HTMLMediaElement && element.hasAttribute('muted')) {
    element.muted = true;
  }

  // A <template>'s children are its content, as HTML's parser places them.
  const into =
    element instanceof HTMLTemplateElement ? element.content : element;
  for (const child of children.flat()) {
    // Booleans render nothing, as in JSX, so `${cond && html`…`}` leaves the
    // element out when cond is false.
    if (child == null || typeof child === 'boolean') continue;
    if (child instanceof UnsafeHTML) {
      into.append(parseMarkup(element, child.markup));
      continue;
    }
    const margin = child instanceof Element && marginsOf(child);
    if (margin) {
      const [before, after] = margin;
      // An empty string would be an empty text node.
      into.append(...[before, child as Element, after].filter((n) => n));
      continue;
    }
    into.append(child instanceof Node ? child : String(child));
  }
  return element;
}

/** An element whose closing tag the parser has not reached yet. */
interface Open {
  /** The tag name as written. */
  tag: string;
  /** The element's name in its namespace, set when it is placed. */
  name: string;
  ns: string;
  props: Record<string, unknown>;
  children: unknown[];
  /**
   * For a <tbody> the markup leaves out, which HTML's parser adds: the tag of
   * the element it is added in, a <table> or a <template>.
   */
  implicit?: string;
  /**
   * For a <template>: how HTML's parser reads its content, set by the first
   * start tag in it, and that tag.
   */
  mode?: TemplateMode;
  first?: string;
  /**
   * An element HTML's parser closes as soon as it opens: a hidden <input>
   * or a <form> directly in a table part. It can have no children.
   */
  empty?: boolean;
}

/** How HTML's parser reads a <template>'s content, by its insertion mode. */
type TemplateMode = 'body' | 'table' | 'table body' | 'row' | 'column group';

// What HTML's parser reads a <template>'s content as, in each mode.
const readAs: Record<TemplateMode, string> = {
  body: 'body content',
  table: "a table's parts",
  'table body': "a table's rows",
  row: "a row's cells",
  'column group': "a column group's columns",
};

type Mode =
  | 'text'
  | 'raw' // the text of an element HTML reads as text up to its end tag
  | 'comment'
  | 'tag' // the name after `<`
  | 'close' // the name after `</`
  | 'attrs' // between attributes
  | 'name' // an attribute's name
  | 'afterName' // whitespace after an attribute's name, before any `=`
  | 'value' // just after `=`
  | 'quoted'
  | 'bare' // an unquoted value, text or values
  | 'slash'; // after a `/` in a tag, as in `/>`

// HTML's ASCII whitespace, which separates attributes: a no-break space is
// part of a bare value, not a separator. A CR never reaches the parser, as
// line breaks are read as LF first.
const space = /[ \t\n\f\r]/;

// HTML's ASCII whitespace: text of only these around the root element is
// not a child, as HTML's parser drops it before <html> and after </html>.
const blank = /^[ \t\n\f\r]*$/;

// Elements whose first line break, right after the start tag, HTML's parser
// drops, so their text can start on the next line of the template.
const newlineAfterStart = new Set(['pre', 'textarea', 'listing']);

// The children HTML's parser leaves in place in each table element. It moves
// anything else elsewhere, or wraps it in an element the markup doesn't
// have: a <tr> directly in a <table> gets a <tbody>, which html adds as well;
// the rest throws. Text in them may be whitespace only. A hidden <input> and
// an empty <form> stay too, outside a <colgroup>; see `place()`.
const scripting = ['script', 'style', 'template'];
const rows = new Set(['tr', ...scripting]);
const tableContent = new Map([
  [
    'table',
    new Set([
      'caption',
      'colgroup',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      ...scripting,
    ]),
  ],
  ['thead', rows],
  ['tbody', rows],
  ['tfoot', rows],
  ['tr', new Set(['td', 'th', ...scripting])],
  ['colgroup', new Set(['col', 'template'])],
]);
// The children of a <table> that end a <tbody> HTML's parser added.
const tableParts = new Set(['caption', 'colgroup', 'thead', 'tbody', 'tfoot']);
// Table elements, which HTML's parser keeps only in the table elements above
// (or a <template>). Anywhere else it drops their tags, or closes elements
// to place them, so they throw there. As a template's root, or given as a
// value, they are placed as written, as lit places them.
const tableTags = new Set([...tableParts, 'tr', 'td', 'th', 'col']);

const words = (list: string) => new Set(list.split(' '));

// HTML's "special" elements: an end tag that isn't theirs, or a <li>, <dd> or
// <dt> looking for an open one to close, stops at them.
const special = words(
  'address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp'
);
// The HTML elements that bound an element's scope, as HTML's parser has it.
const scopeEdge = words(
  'applet caption html table td th marquee object template'
);
// MathML elements whose content HTML's parser reads as HTML.
const mathText = words('mi mo mn ms mtext');
// Start tags that close an open <p> in button scope.
const closesP = words(
  'address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing form li dd dt plaintext table hr xmp'
);
// The elements HTML's parser closes when it generates implied end tags.
const impliedEnd = [
  'dd',
  'dt',
  'li',
  'optgroup',
  'option',
  'p',
  'rb',
  'rp',
  'rt',
  'rtc',
];
// End tags HTML's parser matches with an element in scope; any other end
// tag closes the nearest open element of its name, unless a special element
// comes first.
const scopedEnd = words(
  'address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section select summary ul li dd dt p h1 h2 h3 h4 h5 h6 applet marquee object template form a b big code em font i nobr s small strike strong tt u'
);
// Start tags that end an <svg> or <math> in HTML's parser.
const breakout = words(
  'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'
);
const heading = /^h[1-6]$/;
// How HTML's parser mends a misnested formatting element.
const adoption = ', moving elements out of it where it must';
// The formatting elements, whose misnested end tag HTML's parser mends by
// moving elements out of them (its adoption agency).
const formatting = words(
  'a b big code em font i nobr s small strike strong tt u'
);
// HTML elements whose content HTML's parser reads as text up to their end
// tag: raw text, where character references stay as written, and escapable
// raw text, where they are decoded.
const rawText = words('script style xmp iframe noembed noframes');
const escapableRawText = words('textarea title');
// HTML elements with no end tag. On any other HTML element, HTML's parser
// ignores the / of />.
const voids = words(
  'area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr'
);
// The start tags Chromium 115's parser keeps in a <select>, through its
// <option>s and <optgroup>s: the last four close the <select>, which throws.
const inSelect115 = words(
  'option optgroup script template input keygen textarea select'
);
// Tags HTML's parser drops from a template's markup, keeping their content.
const dropped = words('html head body frame frameset');
// The start tags after which a <template>'s content is read as a table's
// parts, by the first of them; any other start tag but the ones in
// `headTags` has it read as body content.
const templateModes = new Map<string, TemplateMode>([
  ['caption', 'table'],
  ['colgroup', 'table'],
  ['tbody', 'table'],
  ['tfoot', 'table'],
  ['thead', 'table'],
  ['col', 'column group'],
  ['tr', 'table body'],
  ['td', 'row'],
  ['th', 'row'],
]);
// Start tags that leave a <template>'s reading as it is.
const headTags = words(
  'base basefont bgsound link meta noframes script style template title'
);

/** The names as a list in prose: "the <a>, the <b> and the <c>". */
const prose = (names: string[]) =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * Parse a template into the `h()` calls it makes and return the top-level
 * children. Text is kept as written, as HTML keeps it, whitespace and line
 * breaks included; whitespace outside every element is a `Blank`. A
 * value is a child (text position), a whole attribute value (`name=${…}`
 * or `name="${…}"`, given to `h()` as it is) or part of one, quoted or not
 * (`name="a ${…}"`, `name=a${…}`, turned into text); anywhere else it
 * throws, as do unclosed and mismatched tags and tags HTML's parser would
 * close or drop, so a broken template fails when it is first built. A
 * comment is a Comment node, except outside every element, where it is
 * left out; a value in a comment is left out of its text, a space in its
 * place. A <!DOCTYPE>, a CDATA section, and a <!, <? or </ HTML would read
 * as a comment throw.
 */
function parse(strings: TemplateStringsArray, values: unknown[]): unknown[] {
  const root: Open = {
    tag: '',
    name: '',
    ns: HTML_NS,
    props: noProps(),
    children: [],
  };
  const stack = [root];
  // Set in closures too, as openTag(), which TypeScript doesn't follow.
  let mode = 'text' as Mode;
  let buffer = '';
  let attr = '';
  let quote = '';
  let element = root;
  // The attribute value being read: its text and its values, in order.
  let parts: (string | { value: unknown })[] = [];
  // Just inside a <pre>, <textarea> or <listing> start tag, where a line
  // break is dropped.
  let dropNewline = false;
  // HTML's form element pointer: a <form> open, or one self-closed, which
  // HTML's parser never closes, as it ignores the /.
  let form: 'open' | 'self-closed' | null = null;
  // Where the last static text went: its parent's children, and their number
  // after it, so text that follows with nothing pushed between joins it.
  let textEnd: [unknown[], number] | null = null;
  // A comment's text so far, with a space for each value in it.
  let comment = '';

  const fail = (message: string): never => {
    throw new Error(`html: ${message}`);
  };
  const where = () => (element === root ? '' : ` in <${element.tag}>`);
  const top = () => stack[stack.length - 1]!;
  // An element's tag as written; an added <tbody> is its <table>'s or
  // <template>'s.
  const written = (open: Open) => open.implicit ?? open.tag;
  const contentOf = (open: Open) =>
    open.ns === HTML_NS ? tableContent.get(asciiLower(open.name)) : undefined;
  // Whether `open` is an HTML element of one of `names`.
  const isHtml = (open: Open, ...names: string[]) =>
    open.ns === HTML_NS && names.includes(asciiLower(open.name));
  const inTemplate = () => stack.some((open) => isHtml(open, 'template'));
  // Whether HTML's parser reads `open`'s content as text, up to its end tag.
  const isRaw = (open: Open) =>
    open.ns === HTML_NS &&
    (rawText.has(asciiLower(open.name)) ||
      escapableRawText.has(asciiLower(open.name)));
  // The elements whose content HTML's parser reads as HTML, in SVG or MathML.
  const integration = (open: Open) =>
    open.ns === SVG
      ? htmlInSvg.has(open.name)
      : open.ns === MATHML &&
        (mathText.has(open.name) || open.name === 'annotation-xml');
  // An end tag's name as Chromium matches it: given SVG's case when the
  // current element is SVG, lower case otherwise, then matched exactly, in
  // the foreign walk and in HTML's rules after it. Under a <math>,
  // </foreignObject> matches no open <foreignObject>; under an <svg>,
  // </clipPath> matches no HTML <clippath>.
  const endName = (name: string) => {
    const lower = asciiLower(name);
    return top().ns === SVG ? (svgTagCase.get(lower) ?? lower) : lower;
  };
  // The index of the open SVG or MathML element HTML's foreign-content rules
  // would close on the end tag `name`: they walk up the open foreign
  // elements, to the first HTML one, for one so named. -1 if none.
  const foreignMatch = (name: string) => {
    const target = endName(name);
    for (let i = stack.length - 1; i > 0 && stack[i]!.ns !== HTML_NS; i--) {
      if (stack[i]!.name === target) return i;
    }
    return -1;
  };
  const closesForeign = (name: string) => foreignMatch(name) > 0;
  // Whether HTML's parser takes text in `open` by HTML's rules, not by its
  // foreign-content rules: in an HTML element, a MathML text element (<mi>,
  // <mtext>) or an element whose content is read as HTML (<foreignObject>,
  // an <annotation-xml> with an HTML encoding).
  const textAsHtml = (open: Open) =>
    open.ns === HTML_NS ||
    (open.ns === SVG && htmlInSvg.has(open.name)) ||
    (open.ns === MATHML &&
      (mathText.has(open.name) ||
        (open.name === 'annotation-xml' &&
          htmlEncodings.includes(
            asciiLower(String(propOf(open.props, 'encoding') ?? ''))
          ))));
  // Where the open elements HTML's foreign-content rules close on a </p> or
  // </br> start in the stack, before they take it by HTML's rules: they
  // close SVG and MathML elements down to an HTML element, a MathML text
  // element (<mi>, <mtext>) or an element whose content is read as HTML
  // (<foreignObject>, an <annotation-xml> with an HTML encoding). Its
  // length when they close none.
  const breakoutFrom = () => {
    let i = stack.length;
    while (i > 1 && !textAsHtml(stack[i - 1]!)) i--;
    return i;
  };
  const isSpecial = (open: Open) =>
    open === root ||
    (open.ns === HTML_NS
      ? special.has(asciiLower(open.name))
      : integration(open));
  // The index in the stack of the nearest open element that `is`, if it is
  // in scope: no element bounding scope, or one of `edge`, comes first. The
  // walk starts at `from`, the top of the stack by default.
  const inScope = (
    is: (open: Open) => boolean,
    edge: string[] = [],
    from = stack.length - 1
  ) => {
    for (let i = from; i > 0; i--) {
      const open = stack[i]!;
      if (is(open)) return i;
      if (
        integration(open) ||
        (open.ns === HTML_NS &&
          (scopeEdge.has(asciiLower(open.name)) ||
            edge.includes(asciiLower(open.name))))
      ) {
        return -1;
      }
    }
    return -1;
  };
  // Where the open elements HTML's parser closes as it generates implied
  // end tags start in the stack: its length when it closes none.
  const impliedFrom = (except: string[] = []) => {
    const names = impliedEnd.filter((name) => !except.includes(name));
    let i = stack.length;
    while (i > 1 && isHtml(stack[i - 1]!, ...names)) i--;
    return i;
  };
  const shown = (open: Open) => `the <${open.implicit ? 'tbody' : open.tag}>`;
  // A start tag before which HTML's parser closes the open elements from
  // stack[i] on.
  const closedBefore = (i: number, more = ''): never =>
    fail(
      `<${element.tag}> in an open <${stack[i]!.tag}>; HTML's parser would close ${prose(stack.slice(i).reverse().map(shown))} before the <${element.tag}>${more}, so close ${stack.length - i > 1 ? 'them' : 'it'} first`
    );
  const flushText = () => {
    // Character references are decoded, as HTML's parser decodes them,
    // except in raw text. Then a NUL is a U+FFFD in raw text and in SVG or
    // MathML, where HTML's tokenizer or foreign-content rules replace it,
    // and dropped elsewhere, as HTML's rules drop it: after decoding, as a
    // NUL ends a reference, so &am\0p; is &amp;, not &.
    let text =
      top().ns === HTML_NS && rawText.has(asciiLower(top().name))
        ? buffer
        : decodeText(buffer);
    text = text.replace(
      /\0/g,
      mode === 'raw' || !textAsHtml(top()) ? '\ufffd' : ''
    );
    if (dropNewline && text[0] === '\n') text = text.slice(1);
    dropNewline = false;
    if (text && top().empty) mustBeEmpty(`text ${JSON.stringify(text)}`);
    // In a <template>, HTML's parser places text after a <tbody> it added
    // in the template, not in the <tbody>.
    if (text && top().implicit === 'template' && !blank.test(text)) {
      finish(stack.pop()!);
    }
    if (text && top().mode === 'column group' && !blank.test(text)) {
      byFirst(top(), `text ${JSON.stringify(text)}`);
    }
    if (text && contentOf(top()) && !blank.test(text)) {
      fail(
        `text ${JSON.stringify(text)} in <${written(top())}>; HTML's parser would move it out of the table`
      );
    }
    if (text) {
      const { children } = top();
      // Text right after text, across an end tag HTML's parser ignores, is
      // one text node, as HTML appends it to the text node before.
      if (textEnd?.[0] === children && textEnd[1] === children.length) {
        const before = children.pop();
        text = (before instanceof Blank ? before.text : before) + text;
      }
      children.push(
        top() === root && blank.test(text) ? new Blank(text) : text
      );
      textEnd = [children, children.length];
    }
    buffer = '';
  };
  const mustBeEmpty = (what: string): never =>
    fail(
      `${what} in <${top().tag}>; HTML's parser closes a <${top().tag}> directly in a table part as soon as it opens, so it must be empty`
    );
  // A start tag or text that HTML's parser drops from a <template>'s content,
  // as the template's first start tag has it read.
  const byFirst = (template: Open, what: string, why = 'drop it'): never =>
    fail(
      `${what} in a <template> whose content starts with a <${template.first}>; HTML's parser reads that content as ${readAs[template.mode!]}, and would ${why}`
    );
  // The <template> whose content HTML's parser reads as a table's parts at
  // the top of the stack, if any: no cell or caption comes first.
  const tableTemplate = () => {
    for (let i = stack.length - 1; i > 0; i--) {
      const open = stack[i]!;
      if (isHtml(open, 'td', 'th', 'caption')) return undefined;
      if (isHtml(open, 'template')) {
        return open.mode && open.mode !== 'body' && open.mode !== 'column group'
          ? open
          : undefined;
      }
    }
    return undefined;
  };
  // The index of the cell or caption whose rules HTML's parser takes an end
  // tag by, if any: the nearest open <td>, <th> or <caption>, with no
  // <table>, table part or <template> before it. -1 if none.
  const tableCell = () => {
    for (let i = stack.length - 1; i > 0; i--) {
      const open = stack[i]!;
      if (isHtml(open, 'td', 'th', 'caption')) return i;
      if (isHtml(open, 'table', 'tbody', 'thead', 'tfoot', 'tr', 'template')) {
        return -1;
      }
    }
    return -1;
  };
  // Whether the top of the stack is in a <select>, through <option>s and
  // <optgroup>s.
  const inSelect = () => {
    let i = stack.length - 1;
    while (i > 0 && isHtml(stack[i]!, 'option', 'optgroup')) i--;
    return i > 0 && isHtml(stack[i]!, 'select');
  };
  // Whether HTML's parser keeps `element` in a table part, though it isn't
  // table content, and closes it at once: a hidden <input>, or a <form> with
  // no <form> or <template> open around it.
  const keptEmpty = (name: string) => {
    if (name === 'form') return !form && !inTemplate();
    const type = propOf(element.props, 'type');
    return (
      name === 'input' &&
      typeof type === 'string' &&
      asciiLower(type) === 'hidden'
    );
  };
  // Whether HTML's parser reads a start tag `name` in `parent` as HTML, not
  // as SVG or MathML content.
  const readsHtml = (parent: Open, name: string) => {
    if (parent.ns === HTML_NS) return true;
    if (parent.ns === SVG) return htmlInSvg.has(parent.name);
    if (mathText.has(parent.name)) {
      return name !== 'mglyph' && name !== 'malignmark';
    }
    if (parent.name !== 'annotation-xml') return false;
    const encoding = String(propOf(parent.props, 'encoding') ?? '');
    return name === 'svg' || htmlEncodings.includes(asciiLower(encoding));
  };
  // Give `element` its namespace and name, as HTML's parser does in `parent`.
  // In SVG or MathML, an HTML start tag that would end it throws.
  const resolve = (parent: Open, name: string) => {
    if (!readsHtml(parent, name)) {
      // A <font> ends it only with one of these attributes written.
      const font =
        name === 'font' &&
        ['color', 'face', 'size'].some((key) => {
          const value = propOf(element.props, key);
          return value != null && value !== false;
        });
      if (breakout.has(name) || font) {
        let outer = stack.length - 1;
        while (
          outer > 1 &&
          stack[outer - 1]!.ns !== HTML_NS &&
          !integration(stack[outer - 1]!)
        )
          outer--;
        // A template whose root is an SVG element, as <g>, has no <svg>.
        const outermost = stack[outer]!;
        const ended =
          outermost.name === 'svg' || outermost.name === 'math'
            ? `the <${outermost.tag}>`
            : outermost.ns === SVG
              ? 'the SVG'
              : 'the MathML';
        fail(
          `<${element.tag}> in <${parent.tag}>; HTML's parser would end ${ended} there, as <${name}> is an HTML element`
        );
      }
      element.ns = parent.ns;
      element.name = parent.ns === SVG ? (svgTagCase.get(name) ?? name) : name;
    } else if (name === 'svg' || name === 'math') {
      element.ns = name === 'svg' ? SVG : MATHML;
      element.name = name;
    } else if (parent === root && isSvg(element.tag)) {
      // An SVG element as a template's root, to be placed in an <svg>, named
      // as HTML's parser names it there: <FeGaussianBlur> is a
      // feGaussianBlur, and an invented <feFoo> a <fefoo>. Inside an HTML
      // element, HTML's parser makes it an HTML element.
      element.ns = SVG;
      element.name = svgTagCase.get(name) ?? name;
    }
  };
  // Check a start tag against the open elements, add or close an implicit
  // <tbody> as HTML's parser does, and throw where HTML's parser would close
  // an open element the template didn't close, or drop the tag.
  const place = () => {
    const name = asciiLower(element.tag);
    let parent = top();
    if (parent.empty) mustBeEmpty(`<${element.tag}>`);
    // A table part ends a <tbody> HTML's parser added; in a <template>, so
    // does anything but a row.
    if (
      parent.implicit &&
      (tableParts.has(name) ||
        (parent.implicit === 'template' && !rows.has(name)))
    ) {
      stack.pop();
      finish(parent);
      parent = top();
    }
    if (parent.ns === HTML_NS && inSelect() && !inSelect115.has(name)) {
      fail(
        `<${element.tag}> in <${parent.tag}>; Chromium 115, which vMix uses, drops every element in a <select> but an <option>, an <optgroup>, a <script> or a <template> (newer Chromium, as 158, keeps it)`
      );
    }
    resolve(parent, name);
    // An HTML or SVG script made by script runs once it is connected.
    if (name === 'script' && element.ns !== MATHML) {
      fail(
        `<script> in a template is not supported; html makes ${element.ns === SVG ? 'an SVG' : 'a'} <script> that runs once it is placed in the page, where a script HTML's parser reads into a <template>, as lit's templates are, never runs`
      );
    }
    if (!readsHtml(parent, name)) return;
    if (element.ns === HTML_NS) {
      if (dropped.has(name)) {
        fail(
          `<${element.tag}> is not supported; HTML's parser drops it from a template's markup, keeping what is in it`
        );
      }
      if (name === 'image') {
        fail(
          `<${element.tag}> in <${parent.tag}>; HTML's parser makes an <img> of it outside an <svg>, so write <img>`
        );
      }
    }
    if (isHtml(parent, 'template')) inTemplateContent(parent, name);
    if (
      (name === 'table' || name === 'form') &&
      element.ns === HTML_NS &&
      tableTemplate()
    ) {
      byFirst(
        tableTemplate()!,
        `<${element.tag}>`,
        name === 'form'
          ? 'drop it, where Chromium keeps it, so html refuses it'
          : 'drop it'
      );
    }
    const allowed = contentOf(parent);
    const into = written(parent);
    const elsewhere = (why = "HTML's parser wouldn't keep it here") =>
      fail(`<${element.tag}> can't be a child of <${into}>; ${why}`);
    if (!allowed) {
      if (
        tableTags.has(name) &&
        parent !== root &&
        !isHtml(parent, 'template')
      ) {
        elsewhere();
      }
      if (name === 'form' && form && !inTemplate()) {
        fail(
          form === 'open'
            ? `<form> in an open <form>; HTML's parser drops a <form> while another is open`
            : `<form> after a self-closed <form />; HTML's parser ignores the /, so it never reads that form's end tag, and drops every later <form>`
        );
      }
      if (element.ns === HTML_NS) inBody(name);
      return;
    }
    if (allowed.has(name)) {
      if (name === 'tr' && isHtml(parent, 'table')) addTbody('table');
    } else if (name === 'td' || name === 'th') {
      fail(
        `<${element.tag}> in <${into}> must be in a <tr>; HTML's parser would add one`
      );
    } else if (name === 'col' && asciiLower(into) === 'table') {
      fail(
        `<${element.tag}> in <${into}> must be in a <colgroup>; HTML's parser would add one`
      );
    } else if (asciiLower(into) !== 'colgroup' && keptEmpty(name)) {
      element.empty = true;
    } else if (
      name === 'form' &&
      asciiLower(into) !== 'colgroup' &&
      inTemplate()
    ) {
      // Chromium keeps it, where the spec's parser drops it.
      elsewhere(
        "in a <template>, HTML's parser drops a <form> in a table, where Chromium keeps it, so html refuses it"
      );
    } else if (name === 'form' && asciiLower(into) !== 'colgroup') {
      elsewhere(
        form === 'open'
          ? "HTML's parser drops a <form> in a table while another <form> is open"
          : "HTML's parser drops a <form> in a table after a self-closed <form />, whose end tag it never reads, as it ignores the /"
      );
    } else {
      elsewhere();
    }
  };
  // Push the <tbody> HTML's parser adds for a <tr> in a <table> or in a
  // <template> read as a table's parts.
  const addTbody = (within: string) =>
    stack.push({
      tag: 'tbody',
      name: 'tbody',
      ns: HTML_NS,
      props: noProps(),
      children: [],
      implicit: within,
    });
  // A start tag `name` directly in a <template>: the first one but the
  // `headTags` sets how HTML's parser reads the rest of its content, as a
  // table's parts or as body content, and a later one it would drop or wrap
  // in an element the markup doesn't have throws.
  const inTemplateContent = (template: Open, name: string) => {
    if (!template.mode && !headTags.has(name)) {
      template.mode = templateModes.get(name) ?? 'body';
      template.first = element.tag;
    }
    const tag = `<${element.tag}>`;
    switch (template.mode) {
      case 'body':
        if (tableTags.has(name)) byFirst(template, tag);
        break;
      case 'column group':
        if (name !== 'col' && name !== 'template') byFirst(template, tag);
        break;
      case 'table':
        if (name === 'td' || name === 'th') {
          byFirst(template, tag, 'add a <tbody> and a <tr> around it');
        }
        if (name === 'col')
          byFirst(template, tag, 'add a <colgroup> around it');
        if (name === 'tr') addTbody('template');
        break;
      case 'table body':
        if (name === 'td' || name === 'th') {
          byFirst(template, tag, 'add a <tr> around it');
        }
        if (tableParts.has(name) || name === 'col') byFirst(template, tag);
        break;
      case 'row':
        if (tableTags.has(name) && name !== 'td' && name !== 'th') {
          byFirst(template, tag);
        }
        break;
    }
  };
  // The "in body" rules of HTML's parser for a start tag `name` that close
  // open elements the template didn't close: each throws.
  const inBody = (name: string) => {
    if (name === 'plaintext') {
      fail(
        `<plaintext> is not supported; HTML's parser reads everything after it as text`
      );
    }
    if (name === 'li' || name === 'dd' || name === 'dt') {
      const same = name === 'li' ? ['li'] : ['dd', 'dt'];
      for (let i = stack.length - 1; i > 0; i--) {
        const open = stack[i]!;
        if (isHtml(open, ...same)) closedBefore(i);
        if (isSpecial(open) && !isHtml(open, 'address', 'div', 'p')) break;
      }
    }
    if (closesP.has(name)) {
      const p = inScope((open) => isHtml(open, 'p'), ['button']);
      if (p > 0) {
        closedBefore(
          p,
          name === 'table'
            ? ' (in a page in no-quirks mode, as with <!doctype html>)'
            : ''
        );
      }
    }
    if (
      heading.test(name) &&
      isHtml(top(), 'h1', 'h2', 'h3', 'h4', 'h5', 'h6')
    ) {
      closedBefore(stack.length - 1);
    }
    if (name === 'a') {
      for (let i = stack.length - 1; i > 0; i--) {
        const open = stack[i]!;
        if (isHtml(open, 'a')) closedBefore(i, adoption);
        if (
          isHtml(
            open,
            'applet',
            'object',
            'marquee',
            'template',
            'td',
            'th',
            'caption'
          )
        )
          break;
      }
    }
    if (name === 'nobr' || name === 'button') {
      const open = inScope((o) => isHtml(o, name));
      if (open > 0) closedBefore(open, name === 'nobr' ? adoption : '');
    }
    const select = inScope((open) => isHtml(open, 'select')) > 0;
    if (select && ['select', 'input', 'textarea', 'keygen'].includes(name)) {
      closedBefore(
        inScope((open) => isHtml(open, 'select')),
        name === 'select'
          ? ' and drop it'
          : name === 'textarea' || name === 'keygen'
            ? ' (newer Chromium, as 158, keeps it in the <select>)'
            : ''
      );
    }
    let implied = stack.length;
    if (name === 'option' || name === 'optgroup') {
      if (select) implied = impliedFrom(name === 'option' ? ['optgroup'] : []);
      else if (isHtml(top(), 'option')) implied = stack.length - 1;
    }
    if (
      ['rb', 'rtc', 'rp', 'rt'].includes(name) &&
      inScope((open) => isHtml(open, 'ruby')) > 0
    ) {
      implied = impliedFrom(name === 'rp' || name === 'rt' ? ['rtc'] : []);
    }
    if (implied < stack.length) closedBefore(implied);
  };
  // What HTML's parser does with an end tag `name` that isn't the open
  // element's.
  const endTag = (name: string) => {
    const lower = asciiLower(name);
    // A </p> or </br> in SVG or MathML closes foreign elements first, then
    // HTML's rules take it from the element below them.
    const from =
      lower === 'p' || lower === 'br' ? breakoutFrom() : stack.length;
    const first =
      from < stack.length
        ? `close ${prose(stack.slice(from).reverse().map(shown))}, then `
        : '';
    // In SVG or MathML, HTML's parser takes any other end tag by its
    // foreign-content rules: it closes the open foreign element so named and
    // every element in it.
    const foreign = from < stack.length ? -1 : foreignMatch(name);
    if (foreign > 0) {
      const closed = stack.slice(foreign).reverse().map(shown);
      return `HTML's parser would close ${prose(closed)} there`;
    }
    // In a cell, HTML's parser takes a </tr>, </tbody>, </thead>, </tfoot>
    // or </table> whose element is in table scope by closing the cell, then
    // that element; in a caption, a </table> by closing the caption, then
    // the table. It ignores the others there.
    if (['table', 'tbody', 'thead', 'tfoot', 'tr'].includes(lower)) {
      const cell = tableCell();
      if (cell > 0) {
        let at = -1;
        if (!isHtml(stack[cell]!, 'caption') || lower === 'table') {
          for (let i = cell - 1; i > 0; i--) {
            if (isHtml(stack[i]!, lower)) at = i;
            if (at > 0 || isHtml(stack[i]!, 'table', 'template')) break;
          }
        }
        if (at < 0) return `HTML's parser would ignore the </${name}>`;
        const closed = stack.slice(at).reverse().map(shown);
        return `HTML's parser would close ${prose(closed)} there`;
      }
    }
    // A </td>, </th> or </caption> whose element is in table scope (no other
    // cell or caption, table or template comes first) closes it and every
    // element in it, special ones too; HTML's parser ignores it otherwise.
    if (lower === 'td' || lower === 'th' || lower === 'caption') {
      let at = -1;
      for (let i = stack.length - 1; i > 0; i--) {
        if (isHtml(stack[i]!, lower)) at = i;
        if (
          at > 0 ||
          isHtml(stack[i]!, 'td', 'th', 'caption', 'table', 'template')
        ) {
          break;
        }
      }
      if (at < 0) return `HTML's parser would ignore the </${name}>`;
      const closed = stack.slice(at).reverse().map(shown);
      return `HTML's parser would close ${prose(closed)} there`;
    }
    // A </template> closes the nearest open <template> and every element in
    // it, in any scope; with none open, HTML's parser ignores it.
    if (lower === 'template') {
      let at = stack.length - 1;
      while (at > 0 && !isHtml(stack[at]!, 'template')) at--;
      if (at < 1) return `HTML's parser would ignore the </${name}>`;
      const closed = stack.slice(at).reverse().map(shown);
      return `HTML's parser would close ${prose(closed)} there`;
    }
    // In a <select>, through its <option>s and <optgroup>s, HTML's parser
    // takes an end tag by its "in select" rules: a </select> closes the
    // <select>, a </optgroup> an <option> in an <optgroup> and the
    // <optgroup>; it ignores the others, but for a </p>, which newer
    // Chromium, with its customizable <select>, takes as elsewhere. The
    // table end tags were taken above, in a cell or caption.
    if (inSelect()) {
      if (lower === 'select' || lower === 'optgroup') {
        let at = stack.length - 1;
        while (!isHtml(stack[at]!, 'select')) at--;
        if (lower === 'optgroup') {
          const n = stack.length;
          at =
            isHtml(stack[n - 1]!, 'option') && isHtml(stack[n - 2]!, 'optgroup')
              ? n - 2
              : -1;
        }
        if (at > 0) {
          const closed = stack.slice(at).reverse().map(shown);
          return `HTML's parser would close ${prose(closed)} there`;
        }
      }
      if (lower === 'p') {
        return `Chromium 115, which vMix uses, would ignore the </p> in a <select>, and newer Chromium, as 158, add an empty <p> in ${shown(top())}`;
      }
      return `HTML's parser would ignore the </${name}> in a <select>`;
    }
    // Outside a <template>, a </form> takes the open <form> off the stack of
    // open elements, after closing the ones it closes on implied end tags,
    // and leaves the elements in it open.
    if (lower === 'form' && !inTemplate()) {
      const at = inScope((open) => isHtml(open, 'form'));
      if (form !== 'open' || at < 0) {
        return `HTML's parser would ignore the </${name}>`;
      }
      const implied = impliedFrom();
      const closed = stack.slice(implied).reverse().map(shown);
      const left = stack.slice(at + 1, implied);
      if (!left.length) {
        return `HTML's parser would close ${prose([...closed, shown(stack[at]!)])} there`;
      }
      return `HTML's parser would ${closed.length ? `close ${prose(closed)}, then ` : ''}take the <${stack[at]!.tag}> off its open elements and leave ${prose(left.map(shown))} open in it, so what follows goes in ${shown(stack[implied - 1]!)}`;
    }
    // HTML's "any other end tag" rule matches HTML elements only; the open
    // foreign elements above the first HTML one are foreignMatch()'s.
    const target = endName(name);
    const matches = (open: Open) =>
      heading.test(lower) && open.ns === HTML_NS
        ? heading.test(asciiLower(open.name))
        : open.ns === HTML_NS && asciiLower(open.name) === target;
    let at = -1;
    if (scopedEnd.has(lower)) {
      at = inScope(
        matches,
        lower === 'p' ? ['button'] : lower === 'li' ? ['ol', 'ul'] : [],
        from - 1
      );
    } else if (lower !== 'br') {
      for (let i = stack.length - 1; i > 0; i--) {
        if (matches(stack[i]!)) {
          at = i;
          break;
        }
        if (isSpecial(stack[i]!)) break;
      }
    }
    if (at > 0 && formatting.has(lower)) {
      // Its adoption agency closes it, and moves elements out of it.
      return `HTML's parser would close ${shown(stack[at]!)} there${adoption}`;
    }
    // It closes the element it matches, and every element in it.
    if (at > 0) {
      const closed = stack.slice(at).reverse().map(shown);
      return `HTML's parser would close ${prose(closed)} there`;
    }
    if (lower === 'p') {
      return `HTML's parser would ${first}add an empty <p> there`;
    }
    if (lower === 'br') {
      return `HTML's parser would ${first}read it as a <br> there`;
    }
    return `HTML's parser would ignore the </${name}>`;
  };
  const finish = (open: Open) =>
    top().children.push(h(open.name, open.ns, open.props, open.children));
  // Set the form element pointer for a <form> just placed, as HTML's parser
  // does outside a <template>.
  const pointTo = (state: 'open' | 'self-closed') => {
    if (isHtml(element, 'form') && !inTemplate()) form = state;
  };
  const openTag = () => {
    place();
    // A void HTML element has no content and no end tag: <br> is closed as
    // it is written, as <br /> is.
    if (element.ns === HTML_NS && voids.has(asciiLower(element.tag))) {
      finish(element);
      element = root;
      mode = 'text';
      return;
    }
    pointTo('open');
    stack.push(element);
    mode = isRaw(element) ? 'raw' : 'text';
    dropNewline = newlineAfterStart.has(asciiLower(element.tag));
  };
  const selfClose = () => {
    place();
    // HTML's parser ignores the / on an HTML element that isn't void, and
    // leaves it open, unless it closes it at once in a table part.
    if (
      element.ns === HTML_NS &&
      !voids.has(asciiLower(element.tag)) &&
      !element.empty
    ) {
      fail(
        `<${element.tag} /> is not closed; HTML's parser ignores the / in it, as <${element.tag}> isn't a void element, so write <${element.tag}></${element.tag}>${isSvg(element.tag) ? `, or put it in an <svg>, where it is SVG` : ''}`
      );
    }
    pointTo('self-closed');
    finish(element);
    element = root;
    mode = 'text';
  };
  // A markup declaration at s[j], a <! not followed by -- or a <?: HTML's
  // parser drops a <!DOCTYPE>, makes a CDATA section in SVG or MathML its
  // text, and anything else a comment up to the next >. Each throws.
  const declaration = (s: string, j: number, later: string[]): never => {
    const open = top();
    const last = later.length === 0;
    const cdata = s.startsWith('[CDATA[', j + 1) && open.ns !== HTML_NS;
    const close = cdata ? s.indexOf(']]>', j) + 2 : s.indexOf('>', j);
    if (cdata && close < 2) {
      // With no ]]>, the section runs to the end of the markup.
      const text = JSON.stringify(s.slice(j + 8).replace(/\0/g, '\ufffd'));
      // Where text is read as HTML, Chromium 115 makes a comment up to the
      // next >, as of any other <!.
      const end = s.indexOf('>', j);
      const comment = JSON.stringify(
        s.slice(j + 1, end < 0 ? undefined : end).replace(/\0/g, '\ufffd')
      );
      // What newer Chromium makes text: a value comes before any ]]> in a
      // later part, and the section ends at the first ]]>, which a value
      // can hold or complete (]${']>'}), or else at a later part's own.
      const section = later.some((part) => part.includes(']]>'))
        ? 'the section, up to the next ]]>, one a value makes or else its own,'
        : 'the section, up to the next ]]> a value makes, or else to the end of the markup,';
      fail(
        last
          ? textAsHtml(open)
            ? `<${s.slice(j)} in <${open.tag}> is not supported; the CDATA section has no ]]>, so Chromium 115, which vMix uses, makes a comment ${comment} there${end < 0 ? '' : ' and reads on after its >'}, and newer Chromium, as 158, makes everything after it to the end of the markup its text, ${text}`
            : `<${s.slice(j)} in <${open.tag}> is not supported; the CDATA section has no ]]>, so HTML's parser makes everything after it to the end of the markup its text, ${text}`
          : textAsHtml(open)
            ? `a value in the CDATA section <${s.slice(j)}…> in <${open.tag}> is not supported; Chromium 115, which vMix uses, makes a comment ${end < 0 ? `there from ${comment} to the next >, so the value, up to any > in it, lands in the comment` : `${comment} there and reads on after its >, so the value lands outside the comment`}, and newer Chromium, as 158, makes ${section} text, with the value, up to any ]]> it makes, in it, so write the text, with & and < as &amp; and &lt;`
            : `a value in the CDATA section <${s.slice(j)}…> in <${open.tag}> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text, so write the text, with & and < as &amp; and &lt;`
      );
    }
    if (close < 0) {
      fail(`<${s.slice(j)}… is not supported; write a comment as <!-- … -->`);
    }
    const written = `<${s.slice(j, close + 1)}`;
    const data = JSON.stringify(s.slice(j, close).replace(/\0/g, '\ufffd'));
    if (cdata) {
      // Chromium 115's comment ends at the first >, which may come before
      // the ]]>.
      const end = s.indexOf('>', j);
      const quoted = (from: number, to: number) =>
        JSON.stringify(s.slice(from, to).replace(/\0/g, '\ufffd'));
      fail(
        textAsHtml(open) && end < close
          ? `${written} in <${open.tag}> is not supported; Chromium 115, which vMix uses, makes a comment ${quoted(j + 1, end)} there and reads on after its >, from ${quoted(end + 1, close + 1)}, and newer Chromium, as 158, makes the section text, ${quoted(j + 8, close - 2)}, so write the text, with & and < as &amp; and &lt;`
          : textAsHtml(open)
            ? `${written} in <${open.tag}> is not supported; Chromium 115, which vMix uses, makes it a comment there, and newer Chromium, as 158, its text, so write the text, with & and < as &amp; and &lt;`
            : `${written} in <${open.tag}> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text, as written, so write the text, with & and < as &amp; and &lt;`
      );
    }
    if (asciiLower(s.slice(j + 1, j + 8)) === 'doctype') {
      fail(
        `${written} is not supported; HTML's parser drops a <!DOCTYPE> from a template's markup, so leave it out`
      );
    }
    // Newer Chromium makes a processing instruction of a <? whose target, an
    // ASCII letter or _, then letters, digits, - and _, whitespace, a ? or
    // the > ends, but for an xml or xml-stylesheet one; Chromium 115 makes
    // a comment of it.
    const target = /^\?([A-Za-z_][\w-]*)[\t\n\f\r ?>]/.exec(s.slice(j))?.[1];
    if (target && !/^xml(-stylesheet)?$/i.test(target)) {
      fail(
        `${written} is not supported; Chromium 115, which vMix uses, makes it a comment with the text ${data}, and newer Chromium, as 158, a processing instruction, so write a comment as <!-- … -->`
      );
    }
    // A <! comment's text starts after the !; a <? one's at the ?.
    return fail(
      `${written} is not supported; HTML's parser makes it a comment with the text ${s[j] === '!' ? JSON.stringify(s.slice(j + 1, close).replace(/\0/g, '\ufffd')) : data}, so write a comment as <!-- … -->`
    );
  };
  const setAttr = (value: unknown) => {
    // A NUL in a name is a U+FFFD, as HTML's tokenizer replaces it.
    attr = attr.replace(/\0/g, '\ufffd');
    // Names match in any case, as HTML reads them; className is class.
    const key = (name: string) =>
      asciiLower(name) === 'classname' ? 'class' : asciiLower(name);
    const twin = Object.keys(element.props).find(
      (name) => key(name) === key(attr)
    );
    if (twin !== undefined) {
      fail(
        `${twin === attr ? `${attr}= is` : `${twin}= and ${attr}= are`} written twice in <${element.tag}>; HTML's parser keeps the first and drops the second, so write it once`
      );
    }
    element.props[attr] = value;
  };
  // A value alone is the attribute's value as given, as lit has it; with
  // text or other values, each is text, null and undefined as ''.
  const endValue = () => {
    if (buffer) parts.push(buffer);
    buffer = '';
    const [only] = parts;
    if (parts.length === 1 && typeof only === 'object') {
      setAttr(only.value);
    } else {
      // Static text is decoded as HTML's parser decodes it, a NUL as a
      // U+FFFD, as HTML's tokenizer replaces it; values never.
      setAttr(
        parts
          .map((part, i) =>
            typeof part === 'string'
              ? decodeAttribute(
                  part.replace(/\0/g, '\ufffd'),
                  typeof parts[i + 1] === 'object'
                )
              : text(part.value)
          )
          .join('')
      );
    }
    parts = [];
  };
  const text = (value: unknown) => {
    if (value == null) return '';
    if (value instanceof UnsafeHTML) {
      fail(
        `unsafeHTML() in ${attr}=${where()}; it is allowed only as a child value`
      );
    }
    if (typeof value === 'function' || typeof value === 'object') {
      const kind =
        typeof value === 'function'
          ? 'a function'
          : Array.isArray(value)
            ? 'an array'
            : 'an object';
      fail(
        `${attr}= mixes text with ${kind}${where()}; style objects, event handlers and other objects must be the whole value, as ${attr}=\${…}`
      );
    }
    return String(value);
  };

  for (let i = 0; i < strings.length; i++) {
    // The markup's line breaks as HTML reads them: a CR LF or a lone CR is a
    // line feed (an escape such as `\r\n` in the template; a template's
    // own line ends already are). Values are not markup and stay as given.
    const s = strings[i]!.replace(/\r\n?/g, '\n');
    for (let j = 0; j < s.length; j++) {
      const char = s[j]!;
      switch (mode) {
        case 'text':
          if (char === '<') {
            flushText();
            element = root;
            mode = 'tag';
          } else {
            buffer += char;
          }
          break;

        case 'raw': {
          // Text up to the element's end tag: </name, in any case, then
          // whitespace, / or >.
          const end = `</${top().tag}`;
          const tail = buffer.slice(-end.length);
          if (
            (space.test(char) || char === '/' || char === '>') &&
            asciiLower(tail) === asciiLower(end)
          ) {
            buffer = buffer.slice(0, -end.length);
            flushText();
            buffer = top().tag;
            mode = 'close';
            j--; // read the character again, in the end tag
          } else {
            buffer += char;
          }
          break;
        }

        case 'comment': {
          // A comment ends at -->, or --!>, as HTML's tokenizer ends it, and
          // at once with <!--> or <!--->.
          const end =
            char !== '>'
              ? -1
              : comment === '' || comment === '-'
                ? 0
                : comment.endsWith('--')
                  ? comment.length - 2
                  : comment.endsWith('--!')
                    ? comment.length - 3
                    : -1;
          if (end < 0) {
            comment += char;
            break;
          }
          if (top().empty) mustBeEmpty('a comment');
          // A comment outside every element is left out, as whitespace is.
          if (top() !== root) {
            // A NUL is a U+FFFD, as HTML's tokenizer replaces it.
            top().children.push(
              document.createComment(
                comment.slice(0, end).replace(/\0/g, '\ufffd')
              )
            );
          }
          mode = 'text';
          break;
        }

        case 'tag':
          if (char === '/' && buffer === '') {
            mode = 'close';
          } else if (
            char === '!' &&
            buffer === '' &&
            s.startsWith('--', j + 1)
          ) {
            mode = 'comment';
            comment = '';
            j += 2;
          } else if ((char === '!' || char === '?') && buffer === '') {
            declaration(s, j, strings.slice(i + 1));
          } else if (buffer === '' && !/[A-Za-z]/.test(char)) {
            // HTML's tokenizer reads a < that no ASCII letter, /, ! or ?
            // follows as text, and reads on from that character as text:
            // <1>, < x> and <Äb> are text. A NUL right after the < is a
            // U+FFFD, as Chromium's tokenizer replaces a NUL it reads there.
            buffer = char === '\0' ? '<\ufffd' : '<';
            mode = 'text';
            if (char !== '\0') j--; // read the character again, as text
          } else if (space.test(char) || char === '>' || char === '/') {
            // A NUL in a tag name is a U+FFFD, as HTML's tokenizer replaces it.
            const tag = buffer.replace(/\0/g, '\ufffd');
            element = {
              tag,
              name: tag,
              ns: HTML_NS,
              props: noProps(),
              children: [],
            };
            buffer = '';
            if (char === '>') openTag();
            else mode = char === '/' ? 'slash' : 'attrs';
          } else {
            buffer += char;
          }
          break;

        case 'close':
          if (char === '>') {
            // Whitespace may end the name, as in </div >; HTML's tokenizer
            // reads </ and anything but a letter, whitespace too, up to the
            // next > as a comment, and drops </>.
            if (!/^[A-Za-z]/.test(buffer)) {
              fail(
                buffer
                  ? `</${buffer.replace(/\0/g, '\ufffd')}> is not supported; HTML's parser makes it a comment with the text ${JSON.stringify(buffer.replace(/\0/g, '\ufffd'))}, so write a comment as <!-- … -->`
                  : `</> is not supported; HTML's parser drops it, so leave it out`
              );
            }
            // The name ends at whitespace or a /: what follows (attributes,
            // a /) HTML's parser ignores on an end tag. A NUL is a U+FFFD, as
            // HTML's tokenizer replaces it.
            const raw = buffer
              .replace(/\0/g, '\ufffd')
              .replace(/[ \t\n\f\r]+$/, '');
            const name = raw.split(/[ \t\n\f\r/]/)[0] || raw;
            // HTML's parser reads past a > inside a quoted attribute value,
            // so an end tag whose attributes leave a quote open here would
            // end elsewhere.
            if (quoteOpenIn(raw.slice(name.length))) {
              fail(
                `a quoted > in the end tag </${raw}>; HTML's parser ignores attributes on an end tag, but reads on past a > inside quotes: write </${name}>`
              );
            }
            buffer = '';
            // A void element's end tag, in HTML content or an element whose
            // content HTML's parser reads as HTML (a <foreignObject>, an
            // <mtext>): HTML's parser ignores it, but reads </br> as another
            // <br> in most places. Under other SVG or MathML elements, a
            // </br> closes them first, which endTag() says.
            if (
              voids.has(asciiLower(name)) &&
              (asciiLower(name) === 'br'
                ? breakoutFrom() === stack.length
                : top().ns === HTML_NS ||
                  (integration(top()) && !closesForeign(name)))
            ) {
              if (asciiLower(name) === 'br' && inSelect()) {
                fail(
                  `</${name}> in <${top().tag}>; a <br> has no end tag, and Chromium 115, which vMix uses, ignores a </br> in a <select>, where newer Chromium, as 158, reads it as a <br>: leave it out`
                );
              }
              if (asciiLower(name) === 'br') {
                fail(
                  `</${name}>; a <br> has no end tag, and HTML's parser reads </br> as another <br> in most places: write <br> or <br />`
                );
              }
              element = root;
              mode = 'text';
              break;
            }
            // Any end tag but </tbody> ends an implicit <tbody> first.
            if (top().implicit && asciiLower(name) !== 'tbody') {
              finish(stack.pop()!);
            }
            const open = top();
            if (open === root) fail(`</${name}> closes no element`);
            // Tag names match in any case, SVG and MathML ones too.
            if (asciiLower(open.name) !== asciiLower(name)) {
              fail(`<${open.tag}> is closed by </${name}>; ${endTag(name)}`);
            }
            stack.pop();
            if (isHtml(open, 'form') && !inTemplate()) form = null;
            finish(open);
            element = root;
            mode = 'text';
          } else {
            buffer += char;
          }
          break;

        case 'attrs':
          if (char === '>') openTag();
          else if (char === '/') mode = 'slash';
          else if (char === '=' || char === '"' || char === "'") {
            fail(`unexpected ${char}${where()}`);
          } else if (!space.test(char)) {
            buffer = char;
            mode = 'name';
          }
          break;

        case 'name':
          if (char === '=') {
            attr = buffer;
            buffer = '';
            mode = 'value';
          } else if (space.test(char)) {
            // An = may still follow, after whitespace, as HTML allows.
            attr = buffer;
            buffer = '';
            mode = 'afterName';
          } else if (char === '>' || char === '/') {
            attr = buffer;
            buffer = '';
            setAttr(true);
            if (char === '>') openTag();
            else mode = 'slash';
          } else if (char === '"' || char === "'") {
            fail(`unexpected ${char}${where()}`);
          } else {
            buffer += char;
          }
          break;

        case 'afterName':
          if (char === '=') {
            mode = 'value';
          } else if (!space.test(char)) {
            setAttr(true);
            mode = 'attrs';
            j--; // read the character again, between attributes
          }
          break;

        case 'value':
          parts = [];
          if (char === '"' || char === "'") {
            quote = char;
            mode = 'quoted';
          } else if (space.test(char)) {
            // Whitespace after =, as HTML allows.
          } else if (char === '>') {
            fail(`${attr}= has no value${where()}`);
          } else {
            buffer = char;
            mode = 'bare';
          }
          break;

        case 'quoted':
          if (char === quote) {
            endValue();
            mode = 'attrs';
          } else {
            buffer += char;
          }
          break;

        case 'bare':
          if (char === '/' && s[j + 1] === '>') {
            fail(
              `/> right after the unquoted value of ${attr}= in <${element.tag}>; HTML's parser reads the / as part of the value, so quote the value, or put a space before the />`
            );
          } else if (space.test(char) || char === '>') {
            endValue();
            if (char === '>') openTag();
            else mode = 'attrs';
          } else {
            buffer += char;
          }
          break;

        case 'slash':
          if (char === '>') {
            selfClose();
          } else {
            // A / not followed by > is ignored, as HTML's tokenizer ignores
            // it: <br/ > is a <br>, and <div/ class="x"> has its class.
            mode = 'attrs';
            j--; // read the character again, between attributes
          }
          break;
      }
    }

    if (i === strings.length - 1) break;
    const value = values[i];
    switch (mode) {
      case 'raw':
      case 'text': {
        flushText();
        if (top().empty) mustBeEmpty('a value');
        const code = stack.find((open) =>
          ['script', 'style'].includes(asciiLower(open.name))
        );
        if (code) {
          fail(
            `a value in <${code.tag}> is not supported; text there is ${asciiLower(code.name) === 'script' ? 'run as script' : 'read as CSS'}, so a value could inject code`
          );
        }
        if (mode === 'raw' && !isText(value)) {
          fail(
            `${valueKind(value)} in <${top().tag}>; HTML's parser reads its content as text, so a value there must be text`
          );
        }
        top().children.push(value);
        break;
      }
      case 'comment':
        // A value in a comment is left out of it, and a space put in its
        // place, so the text on either side can't join into a --> or --!>.
        comment += ' ';
        break;
      case 'value':
        parts = [{ value }];
        mode = 'bare';
        break;
      case 'quoted':
      case 'bare':
        if (buffer) parts.push(buffer);
        buffer = '';
        parts.push({ value });
        break;
      case 'tag':
        if (!buffer)
          fail(
            'a tag or component from a value (<${…}>) is not supported; for a < before a value as text, write &lt;'
          );
        fail(`a value in the tag name <${buffer}…> is not supported`);
        break;
      case 'name':
        if (buffer === '...')
          fail(`spread attributes (...\${…}) are not supported${where()}`);
        fail(
          `a value in the attribute name ${buffer}…${where()} is not supported`
        );
        break;
      case 'close':
        fail(`a value in a closing tag </${buffer}…> is not supported`);
        break;
      default:
        fail(
          `a value${where()} must be a child or in an attribute value, as name=\${…}`
        );
    }
  }

  // A < or </ at the end of the markup is text, as HTML's tokenizer reads it.
  if ((mode === 'tag' || mode === 'close') && buffer === '') {
    buffer = mode === 'tag' ? '<' : '</';
    mode = 'text';
  }
  if (mode === 'comment') fail('a comment is not closed');
  if (mode === 'tag') fail(`the template ends inside <${buffer}`);
  if (mode === 'close') fail(`the template ends inside </${buffer}`);
  if (mode !== 'text' && mode !== 'raw') {
    fail(`the template ends inside a tag${where()}`);
  }
  flushText();
  if (stack.length > 1) fail(`<${written(top())}> is not closed`);
  return root.children;
}

/**
 * Tagged template that builds DOM elements with JSX-like syntax: style
 * objects, event handlers, SVG. The template must have one root element,
 * which it returns. Interpolated strings are text, never markup; trusted
 * markup goes in with `unsafeHTML()`.
 * Whitespace between tags is text as in HTML, line breaks included, so
 * inline elements on separate lines have a space between them. Whitespace
 * around the root element is not a node in the element returned; where
 * the template is a child value of another template, it is text around
 * the element there, as in lit. A template whose root is a value adds its
 * whitespace around the whitespace of the template the value was written
 * in, as lit's nesting does. The whitespace is kept with the element, and a
 * later such template replaces an earlier one's: wrapping one element in
 * several templates gives the last one's whitespace, not all of them, and
 * a template wrapping a template that wraps the element keeps only the
 * outer one's (lit keeps both). The element carries it wherever it is
 * placed next, as itself too: after `` html`\n${el}\n` ``, even unused,
 * `` html`<p>[${el}]</p>` `` gives `[\n<i>…</i>\n]`, where lit gives none.
 * An element placed in a second template leaves its whitespace text behind
 * in the first, as a DOM move does. Text on both sides of an end tag HTML
 * ignores, as in `a</input>b`, is one text node, as in HTML; a value is a
 * node of its own, so `a${v}b` is three. A comment is a comment node, as
 * HTML keeps it, with a space in place of each value in it, so the text on
 * either side of a value can't join into an end of comment. Outside the
 * root element it is not a node, as whitespace there is not, also where
 * the template is a child value of another template, where lit keeps it.
 * A `<!DOCTYPE>` throws, as HTML drops it from a template's markup, and
 * so do a CDATA section, a `<!` or `<?` that isn't `<!--`, and a `</` that
 * no letter follows, which HTML reads as a comment (in SVG and MathML, a
 * CDATA section as text). A `<` that no ASCII letter, `/`, `!` or `?`
 * follows is text, as HTML reads it: `a <= b` and `<1>` are text. A `<`
 * right before a value throws, as in lit; write it as `&lt;`.
 *
 * It parses on every call, so two calls never share nodes. A value is a
 * child or an attribute value. A whole attribute value (`name=${…}` or
 * `name="${…}"`) is given as it is: a style object, an event handler, or
 * `false`, `null` or `undefined` to leave the attribute out. In a value that
 * mixes text and values (`class="box ${a}"`), each value is text, `null`
 * and `undefined` as `''`, and an object, array or function throws.
 * Whitespace around `=` is allowed, as in HTML. An attribute written
 * twice, in any case, throws, as HTML keeps only the first. An attribute
 * or element name HTML makes, as `@click`, `✓` or `a<b`, is made also where
 * the browser's setAttribute() or createElement() refuses it, as Chromium
 * 115's do. Character references (`&amp;`, `&#65;`) in the template's own
 * text and attribute values are decoded, as HTML decodes them; values never
 * are. A NUL in the template is dropped from text, and is a U+FFFD in raw
 * text, SVG and MathML text, tag and attribute names, attribute values and
 * comments, and right after a `<` read as text, as Chromium has it.
 * Components and spread attributes are not supported. Every element but a
 * void one must have its end tag, and an unclosed or mismatched tag throws.
 * A void element (`<img>`, `<br>`) is closed as written, with or without
 * `/>`; its end tag is ignored, as HTML ignores it, but `</br>` throws, as
 * HTML reads it as another `<br>`. `/>` on another HTML element, as
 * `<div />`, throws, as HTML ignores the `/` and leaves the element open; in
 * SVG and MathML, `/>` closes any element. A `/` in a tag that no `>`
 * follows is ignored, as HTML ignores it: `<br/ >` is a `<br>`. A `/>` right
 * after an unquoted value throws, as HTML reads the `/` as part of the
 * value: `<img src=x.png/>` has the `src` `x.png/`.
 *
 * Where HTML's parser would close an element the template left open, it
 * throws, naming both elements and what HTML would do: a `<div>`, `<p>`,
 * `<ul>` or `<table>` in an open `<p>`, an `<li>` in an open `<li>`, a
 * `<dd>` in a `<dt>`, an `<option>` in an `<option>`, an `<rt>` in an
 * `<rt>`, an `<h2>` in an `<h1>`, an `<a>` in an `<a>`, a `<button>` in a
 * `<button>`, and an end tag over an open element, as in `<ul><li>a</ul>`.
 * A template that writes every end tag builds as written only where HTML
 * keeps its nesting too: `<p><div></div></p>` throws however it is closed.
 * A `<form>` in an open `<form>` throws, as HTML's parser drops it, and so
 * does any `<form>` after a `<form />` in a table outside a `<template>`:
 * HTML ignores the `/`, so it never reads that form's end tag. In a
 * `<select>`, any element but an `<option>`, an `<optgroup>` or a
 * `<template>` throws, as Chromium 115, which vMix uses, drops it.
 *
 * Inside an `<svg>` or `<math>`, every element is SVG or MathML, a `<tr>`
 * too, and SVG names get SVG's case however they are written: `<TITLE>` is
 * an SVG title, `<foreignobject>` a foreignObject, `viewbox=` a viewBox
 * attribute, and `xlink:href=` is in the XLink namespace, all as HTML has
 * them. The content of a `<foreignObject>`, an SVG `<title>` or `<desc>`, a
 * MathML `<mi>`, `<mo>`, `<mn>`, `<ms>` or `<mtext>`, or an `<annotation-xml>`
 * with an HTML encoding is HTML again, as HTML's parser has it. An HTML
 * element that would end the `<svg>` there, such as a `<div>`, `<p>`,
 * `<span>` or `<table>`, throws; it goes in a `<foreignObject>`. An SVG
 * element as a template's root, to be placed in an `<svg>`, is made as SVG,
 * by its name in any case, and named as HTML names it there
 * (`<FeGaussianBlur>` is a `feGaussianBlur`); an invented one only written
 * as `<feFoo>` or `<animateFoo>`, which is a `<fefoo>` or `<animatefoo>`. A
 * root `<a>`, `<style>` or `<script>` is HTML, in any case. Inside an HTML
 * element an SVG name is HTML, as HTML's parser makes it
 * (`<div><title>` is an HTML title), and an `<image>` there throws: HTML
 * makes it an `<img>`.
 *
 * A `<template>`'s children and values are its `.content`, as HTML's parser
 * places them, and its first element sets how HTML reads the rest, as a
 * table's parts after a `<caption>`, `<tr>`, `<td>` or `<col>`, or as body
 * content: a table element after a `<div>`, or a `<tr>` after a `<td>`,
 * throws, as HTML drops it. The content of a `<textarea>`, `<title>`,
 * `<style>`, `<xmp>`, `<iframe>`, `<noembed>` or `<noframes>` is text up to
 * its end tag, as HTML reads it, markup included. A value in a `<style>`
 * throws, as in lit's dev mode; in the others it must be text. A `<script>`
 * throws: html's would run once placed in the page, where a script HTML
 * parses into a `<template>`, as lit's are, never does. So do `<html>`,
 * `<head>`, `<body>`, `<frame>` and `<frameset>`, which HTML drops from a
 * template's markup. Attributes HTML's parser turns into state are set as
 * it sets them: `muted` (or `muted=${true}`) mutes a `<video>` or
 * `<audio>`, and `is` makes a customized built-in element.
 *
 * Tables are built as HTML's parser builds them: a `<tr>` directly in a
 * `<table>` gets a `<tbody>`, so `table > tbody > tr` matches. Content that
 * HTML's parser wouldn't keep where it is written throws: text or a `<div>`
 * in a `<table>` or `<tr>`, a `<td>` outside a `<tr>`, a `<col>` outside a
 * `<colgroup>`, and a table element such as a `<tr>` in an element that
 * isn't a table part. A hidden `<input>` and an empty `<form>` in a table
 * stay, as in HTML. A table element as the template's root, and elements
 * given as values, are placed as they are, as lit places them. A `<form>`
 * in a table inside a `<template>` throws: the spec's parser drops it, but
 * Chromium keeps it.
 *
 * @example
 * html`<div style=${{ color: 'red' }}>${name}</div>`
 */
export function html(
  strings: TemplateStringsArray,
  ...values: unknown[]
): HTMLElement {
  const children = parse(strings, values);
  const at = children.findIndex((child) => !(child instanceof Blank));
  const root = children[at];
  const rest = children.slice(at + 1);
  if (
    !(root instanceof Element) ||
    !rest.every((child) => child instanceof Blank)
  ) {
    throw new Error('html: the template must have one root element');
  }
  const text = (blanks: unknown[]) =>
    blanks.map((blank) => (blank as Blank).text).join('');
  const before = text(children.slice(0, at));
  const after = text(rest);
  // A root given as a value keeps the whitespace of the template it was
  // written in, inside this one's, as lit nests them; this template's
  // replaces an earlier wrapper's.
  if (values.includes(root)) {
    if (before || after) wrapper.set(root, [before, after]);
    else wrapper.delete(root);
  } else if (before || after) {
    own.set(root, [before, after]);
  }
  return root as HTMLElement;
}

/** An element type: a constructor such as `HTMLDivElement`. */
type ElementType = abstract new () => Element;

/**
 * The element type of each ref, by its name in `data-ref`: a type for a
 * name that marks one element, or the type in brackets for a name that
 * marks any number.
 */
type RefTypes = Record<string, ElementType | readonly [ElementType]>;

type Refs<T extends RefTypes> = {
  [K in keyof T]: T[K] extends readonly [infer E extends ElementType]
    ? InstanceType<E>[]
    : T[K] extends ElementType
      ? InstanceType<T[K]>
      : never;
};

/**
 * The elements in `root` marked with `data-ref`, `root` included, by name.
 * A name given a type, as `{ box: HTMLDivElement }`, must mark exactly one
 * element, of that type. A name given its type in brackets, as
 * `{ row: [HTMLLIElement] }`, gives an array of every element it marks, in
 * document order: none or any number, each of that type. Anything else
 * throws, so a misspelt or misplaced ref in the single form fails when the
 * element is built rather than when it is first animated; an array ref
 * that matches nothing is empty.
 *
 * Like `querySelectorAll`, it doesn't look inside a `<template>`'s content.
 *
 * Use the array form for numbered refs: a computed name such as
 * `` [`row${i}`] `` gives an index-signature type, whose reads TypeScript
 * types as possibly undefined.
 *
 * @example
 * const refs = collectRefs(
 *   html`<div data-ref="box">
 *     <span data-ref="text"></span>
 *     <ul><li data-ref="row"></li><li data-ref="row"></li></ul>
 *   </div>`,
 *   { box: HTMLDivElement, text: HTMLSpanElement, row: [HTMLLIElement] }
 * );
 */
export function collectRefs<T extends RefTypes>(
  root: Element,
  types: T
): Refs<T> {
  const marked = [root, ...root.querySelectorAll('[data-ref]')];
  const refs: Record<string, Element | Element[]> = {};
  for (const [name, spec] of Object.entries(types)) {
    const found = marked.filter((el) => el.getAttribute('data-ref') === name);
    const what = () =>
      found.map((el) => el.constructor.name).join(', ') || 'none';
    if (Array.isArray(spec)) {
      const [type] = spec as readonly [ElementType];
      if (!found.every((el) => el instanceof type)) {
        throw new Error(
          `collectRefs: expected each element with data-ref="${name}" to be a ${type.name}, found ${what()}`
        );
      }
      refs[name] = found;
      continue;
    }
    const type = spec as ElementType;
    const [element] = found;
    if (found.length !== 1 || !(element instanceof type)) {
      throw new Error(
        `collectRefs: expected one ${type.name} with data-ref="${name}", found ${what()}`
      );
    }
    refs[name] = element;
  }
  return refs as Refs<T>;
}

/** Queries under one root; see `within()`. */
export interface Within {
  /** Every element under the root matching the selector, now. */
  all(selector: string): Element[];
  /**
   * Every element under the root matching the selector, now, each checked
   * to be a `type`: throws, naming the selector, when one isn't.
   */
  all<T extends Element>(selector: string, type: abstract new () => T): T[];
  /** The first element under the root matching the selector, or null. */
  one(selector: string): Element | null;
  /**
   * The first element under the root matching the selector, or null,
   * checked to be a `type`: throws, naming the selector, when it isn't.
   */
  one<T extends Element>(
    selector: string,
    type: abstract new () => T
  ): T | null;
}

/**
 * Selectors scoped to one root: a graphic's element or shadow root. Each
 * call queries when it is made and returns elements, so an animation built
 * from them holds element references. Results are descendants of the root
 * only; a light-DOM root also matches inside a graphic nested in it, while
 * a graphic's own shadow root keeps its elements out of other graphics'
 * queries. Given an element type, as `one('img', HTMLImageElement)`, a
 * query returns that type and throws when a match is of another. Like
 * `querySelectorAll`, the queries don't look inside a `<template>`'s
 * content.
 *
 * @example
 * const $ = within(shadowRoot);
 * timeline().from($.all('.word'), { opacity: 0, stagger: 50 });
 * const logo = $.one('img', HTMLImageElement);
 */
export function within(root: ParentNode): Within {
  const check = (
    selector: string,
    found: Element[],
    type: (abstract new () => Element) | undefined
  ) => {
    if (type && !found.every((el) => el instanceof type)) {
      const what = found.map((el) => el.constructor.name).join(', ');
      throw new Error(
        `within: expected each match of "${selector}" to be a ${type.name}, found ${what}`
      );
    }
    return found;
  };
  return {
    all: (selector: string, type?: abstract new () => Element) =>
      check(selector, Array.from(root.querySelectorAll(selector)), type),
    one: (selector: string, type?: abstract new () => Element) => {
      const found = root.querySelector(selector);
      return found && check(selector, [found], type)[0]!;
    },
  } as Within;
}
