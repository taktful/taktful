// Filter primitives (fe…) and animation elements (animate…) by pattern.
const svgTags = new Set([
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
]);

/** Whether `type` is made in the SVG namespace. */
const isSvg = (type: string) =>
  svgTags.has(type) || /^(fe[A-Z]|animate)[A-Za-z]*$/.test(type);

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

const SVG = 'http://www.w3.org/2000/svg';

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
 * where it parses as HTML, as HTML's parser has it. In SVG, an HTML element
 * such as a `<div>`, or a `</svg>`, ends the SVG, and markup from there on
 * is dropped. It is allowed only as a child value; in an attribute it
 * throws.
 */
export function unsafeHTML(markup: string): UnsafeHTML {
  return new UnsafeHTML(String(markup));
}

// The SVG elements whose content HTML's parser reads as HTML.
const htmlInSvg = new Set(['foreignObject', 'title', 'desc']);

/** The nodes `markup` parses into as children of `parent`. */
function parseMarkup(parent: Element, markup: string): DocumentFragment {
  const template = document.createElement('template');
  const svg = parent.namespaceURI === SVG && !htmlInSvg.has(parent.localName);
  if (!svg) {
    template.innerHTML = markup;
    return template.content;
  }
  template.innerHTML = `<svg>${markup}</svg>`;
  const fragment = document.createDocumentFragment();
  fragment.append(...template.content.firstChild!.childNodes);
  return fragment;
}

/** Whitespace outside every element of a template. */
class Blank {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}

function h(
  type: string,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): Element {
  const element = isSvg(type)
    ? document.createElementNS(SVG, type)
    : document.createElement(type);

  for (const [key, value] of Object.entries(props ?? {})) {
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
      element.setAttribute(key, value === true ? '' : String(value));
    }
  }

  for (const child of children.flat()) {
    // Booleans render nothing, as in JSX, so `${cond && html`…`}` leaves the
    // element out when cond is false.
    if (child == null || typeof child === 'boolean') continue;
    if (child instanceof UnsafeHTML) {
      element.append(parseMarkup(element, child.markup));
      continue;
    }
    const margin = child instanceof Element && marginsOf(child);
    if (margin) {
      const [before, after] = margin;
      // An empty string would be an empty text node.
      element.append(...[before, child as Element, after].filter((n) => n));
      continue;
    }
    element.append(child instanceof Node ? child : String(child));
  }
  return element;
}

/** An element whose closing tag the parser has not reached yet. */
interface Open {
  tag: string;
  props: Record<string, unknown>;
  children: unknown[];
  /** A <tbody> the markup leaves out, which HTML's parser adds. */
  implicit?: boolean;
  /**
   * An element HTML's parser closes as soon as it opens: a hidden <input>
   * or a <form> directly in a table part. It can have no children.
   */
  empty?: boolean;
}

type Mode =
  | 'text'
  | 'comment'
  | 'tag' // the name after `<`
  | 'close' // the name after `</`
  | 'attrs' // between attributes
  | 'name' // an attribute's name
  | 'afterName' // whitespace after an attribute's name, before any `=`
  | 'value' // just after `=`
  | 'quoted'
  | 'bare' // an unquoted value, text or values
  | 'slash'; // after the `/` of `/>`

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
const tableContent: Record<string, Set<string>> = {
  table: new Set([
    'caption',
    'colgroup',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    ...scripting,
  ]),
  thead: rows,
  tbody: rows,
  tfoot: rows,
  tr: new Set(['td', 'th', ...scripting]),
  colgroup: new Set(['col', 'template']),
};
// The children of a <table> that end a <tbody> HTML's parser added.
const tableParts = new Set(['caption', 'colgroup', 'thead', 'tbody', 'tfoot']);
// Table elements, which HTML's parser keeps only in the table elements above
// (or a <template>). Anywhere else it drops their tags, or closes elements
// to place them, so they throw there. As a template's root, or given as a
// value, they are placed as written, as lit places them.
const tableTags = new Set([...tableParts, 'tr', 'td', 'th', 'col']);

/**
 * Parse a template into the `h()` calls it makes and return the top-level
 * children. Text is kept as written, as HTML keeps it, whitespace and line
 * breaks included; whitespace outside every element is a `Blank`. A
 * value is a child (text position), a whole attribute value (`name=${…}`
 * or `name="${…}"`, given to `h()` as it is) or part of one, quoted or not
 * (`name="a ${…}"`, `name=a${…}`, turned into text); anywhere else it
 * throws, as do unclosed and mismatched tags, so a broken template fails
 * when it is first built. Values in comments are ignored.
 */
function parse(strings: TemplateStringsArray, values: unknown[]): unknown[] {
  const root: Open = { tag: '', props: {}, children: [] };
  const stack = [root];
  let mode: Mode = 'text';
  let buffer = '';
  let attr = '';
  let quote = '';
  let element = root;
  // The attribute value being read: its text and its values, in order.
  let parts: (string | { value: unknown })[] = [];
  // Just inside a <pre>, <textarea> or <listing> start tag, where a line
  // break is dropped.
  let dropNewline = false;

  const fail = (message: string): never => {
    throw new Error(`html: ${message}`);
  };
  const where = () => (element === root ? '' : ` in <${element.tag}>`);
  const top = () => stack[stack.length - 1]!;
  // An element's tag as written; an added <tbody> is its <table>'s.
  const written = (open: Open) => (open.implicit ? 'table' : open.tag);
  const contentOf = (open: Open) =>
    isSvg(open.tag) ? undefined : tableContent[open.tag.toLowerCase()];
  const flushText = () => {
    let text = buffer;
    if (dropNewline && text[0] === '\n') text = text.slice(1);
    dropNewline = false;
    if (text && top().empty) mustBeEmpty(`text ${JSON.stringify(text)}`);
    if (text && contentOf(top()) && !blank.test(text)) {
      fail(
        `text ${JSON.stringify(text)} in <${written(top())}>; HTML's parser would move it out of the table`
      );
    }
    if (text) {
      top().children.push(
        top() === root && blank.test(text) ? new Blank(text) : text
      );
    }
    buffer = '';
  };
  const mustBeEmpty = (what: string): never =>
    fail(
      `${what} in <${top().tag}>; HTML's parser closes a <${top().tag}> directly in a table part as soon as it opens, so it must be empty`
    );
  // Whether HTML's parser keeps `element` in a table part, though it isn't
  // table content, and closes it at once: a hidden <input>, or a <form> with
  // no <form> or <template> open around it.
  const keptEmpty = (name: string) => {
    if (name === 'form') {
      return !stack.some((open) =>
        ['form', 'template'].includes(open.tag.toLowerCase())
      );
    }
    const type = Object.entries(element.props).find(
      ([key]) => key.toLowerCase() === 'type'
    )?.[1];
    return (
      name === 'input' &&
      typeof type === 'string' &&
      type.toLowerCase() === 'hidden'
    );
  };
  // Check a start tag against the element it is in, and add or close an
  // implicit <tbody> as HTML's parser does.
  const place = () => {
    const name = element.tag.toLowerCase();
    let parent = top();
    if (parent.empty) mustBeEmpty(`<${element.tag}>`);
    if (parent.implicit && tableParts.has(name)) {
      stack.pop();
      finish(parent);
      parent = top();
    }
    const allowed = contentOf(parent);
    const into = written(parent);
    const elsewhere = () =>
      fail(
        `<${element.tag}> can't be a child of <${into}>; HTML's parser wouldn't keep it here`
      );
    if (!allowed) {
      if (
        tableTags.has(name) &&
        parent !== root &&
        parent.tag.toLowerCase() !== 'template'
      ) {
        elsewhere();
      }
      return;
    }
    if (allowed.has(name)) {
      if (name === 'tr' && parent.tag.toLowerCase() === 'table') {
        stack.push({ tag: 'tbody', props: {}, children: [], implicit: true });
      }
    } else if (name === 'td' || name === 'th') {
      fail(
        `<${element.tag}> in <${into}> must be in a <tr>; HTML's parser would add one`
      );
    } else if (name === 'col' && into.toLowerCase() === 'table') {
      fail(
        `<${element.tag}> in <${into}> must be in a <colgroup>; HTML's parser would add one`
      );
    } else if (into.toLowerCase() !== 'colgroup' && keptEmpty(name)) {
      element.empty = true;
    } else {
      elsewhere();
    }
  };
  const finish = (open: Open) =>
    top().children.push(h(open.tag, open.props, ...open.children));
  const openTag = () => {
    place();
    stack.push(element);
    mode = 'text';
    dropNewline = newlineAfterStart.has(element.tag.toLowerCase());
  };
  const selfClose = () => {
    place();
    finish(element);
    element = root;
    mode = 'text';
  };
  const setAttr = (value: unknown) => {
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
      setAttr(
        parts
          .map((part) => (typeof part === 'string' ? part : text(part.value)))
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

        case 'comment':
          if (char === '>' && buffer === '--') {
            mode = 'text';
            buffer = '';
          } else {
            buffer = (buffer + char).slice(-2);
          }
          break;

        case 'tag':
          if (char === '/' && buffer === '') {
            mode = 'close';
          } else if (space.test(char) || char === '>' || char === '/') {
            if (!buffer) fail(`"<" without a tag name`);
            element = { tag: buffer, props: {}, children: [] };
            buffer = '';
            if (char === '>') openTag();
            else mode = char === '/' ? 'slash' : 'attrs';
          } else {
            buffer += char;
            if (buffer === '!--') {
              mode = 'comment';
              buffer = '';
            }
          }
          break;

        case 'close':
          if (char === '>') {
            // Whitespace may end the name, as in </div >; HTML reads
            // whitespace right after </ as a comment.
            if (space.test(buffer[0] ?? '')) {
              fail(`whitespace after </ in </${buffer}>`);
            }
            const name = buffer.replace(/[ \t\n\f\r]+$/, '');
            buffer = '';
            // Any end tag but </tbody> ends an implicit <tbody> first.
            if (top().implicit && name.toLowerCase() !== 'tbody') {
              finish(stack.pop()!);
            }
            const open = top();
            if (open === root) fail(`</${name}> closes no element`);
            // HTML tag names are case-insensitive, SVG ones are not.
            const same = isSvg(open.tag)
              ? open.tag === name
              : open.tag.toLowerCase() === name.toLowerCase();
            if (!same) fail(`<${open.tag}> is closed by </${name}>`);
            stack.pop();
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
          if (
            space.test(char) ||
            char === '>' ||
            (char === '/' && s[j + 1] === '>')
          ) {
            endValue();
            if (char === '>') openTag();
            else mode = char === '/' ? 'slash' : 'attrs';
          } else {
            buffer += char;
          }
          break;

        case 'slash':
          if (char !== '>') fail(`expected > after /${where()}`);
          selfClose();
          break;
      }
    }

    if (i === strings.length - 1) break;
    const value = values[i];
    switch (mode) {
      case 'text':
        flushText();
        if (top().empty) mustBeEmpty('a value');
        top().children.push(value);
        break;
      case 'comment':
        // Dashes on either side of a value are not adjacent.
        buffer = '';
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
          fail('a tag or component from a value (<${…}>) is not supported');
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

  if (mode === 'comment') fail('a comment is not closed');
  if (mode === 'tag') fail(`the template ends inside <${buffer}`);
  if (mode === 'close') fail(`the template ends inside </${buffer}`);
  if (mode !== 'text') fail(`the template ends inside a tag${where()}`);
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
 * in the first, as a DOM move does.
 *
 * It parses on every call, so two calls never share nodes. A value is a
 * child or an attribute value. A whole attribute value (`name=${…}` or
 * `name="${…}"`) is given as it is: a style object, an event handler, or
 * `false`, `null` or `undefined` to leave the attribute out. In a value that
 * mixes text and values (`class="box ${a}"`), each value is text, `null`
 * and `undefined` as `''`, and an object, array or function throws.
 * Whitespace around `=` is allowed, as in HTML. Components and spread
 * attributes are not supported. Tags must be closed (`<img />`), and an
 * unclosed or mismatched tag throws.
 *
 * Tables are built as HTML's parser builds them: a `<tr>` directly in a
 * `<table>` gets a `<tbody>`, so `table > tbody > tr` matches. Content that
 * HTML's parser wouldn't keep where it is written throws: text or a `<div>`
 * in a `<table>` or `<tr>`, a `<td>` outside a `<tr>`, a `<col>` outside a
 * `<colgroup>`, and a table element such as a `<tr>` in an element that
 * isn't a table part. A hidden `<input>` and an empty `<form>` in a table
 * stay, as in HTML. A table element as the template's root, and elements
 * given as values, are placed as they are, as lit places them.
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
 * query returns that type and throws when a match is of another.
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
