import { describe, expect, expectTypeOf, test } from 'vitest';
import { collectRefs, html, within } from '@taktful/html';

const SVG = 'http://www.w3.org/2000/svg';

describe('html', () => {
  test('makes SVG filter primitives and animation elements in the SVG namespace', () => {
    const svg = html`<svg>
      <filter>
        <feTurbulence />
        <feDisplacementMap />
        <feMorphology />
      </filter>
      <animateTransform />
    </svg>` as unknown as SVGElement;
    for (const name of [
      'feTurbulence',
      'feDisplacementMap',
      'feMorphology',
      'animateTransform',
    ]) {
      const element =
        svg.querySelector(name) ?? svg.getElementsByTagNameNS(SVG, name)[0];
      expect(element?.namespaceURI, name).toBe(SVG);
    }
  });

  // Prettier formats html`` templates; the templates in these tests are
  // written as they are to test the parser.

  test('attributes: quoted, bare, boolean, and a value whole or in quotes', () => {
    const style = { color: 'red' };
    // prettier-ignore
    const el = html`<div
      class="a b"
      id=x
      data-single='one'
      hidden
      title=${'t'}
      data-quoted="${'q'}"
      style=${style}
      data-off=${false}
    ></div>`;
    expect(el.getAttribute('class')).toBe('a b');
    expect(el.getAttribute('id')).toBe('x');
    expect(el.getAttribute('data-single')).toBe('one');
    expect(el.getAttribute('hidden')).toBe('');
    expect(el.getAttribute('title')).toBe('t');
    expect(el.getAttribute('data-quoted')).toBe('q');
    expect(el.style.color).toBe('red');
    expect(el.hasAttribute('data-off')).toBe(false);
  });

  test('attribute values that mix text and values, as in lit', () => {
    // The issue's case.
    const [a, b] = ['wide', 'dark'];
    // prettier-ignore
    expect(html`<div class="box ${a} ${b}"></div>`.className).toBe('box wide dark');
    // Each value is text, null and undefined as ''.
    // prettier-ignore
    const el = html`<p
      class='x ${null} ${undefined}y'
      title="${1}${false}${true}"
      data-n="${0}px"
      style="color: ${'red'}; width: ${10}px"
    ></p>`;
    expect(el.getAttribute('class')).toBe('x  y');
    expect(el.getAttribute('title')).toBe('1falsetrue');
    expect(el.getAttribute('data-n')).toBe('0px');
    expect(el.style.color).toBe('red');
    expect(el.style.width).toBe('10px');
    // Unquoted, text and values run up to whitespace, > or />.
    // prettier-ignore
    const bare = html`<a href=${'/base'}/x?q=${1} id=a${'b'}c data-x=${'p'}${'q'}/>`;
    expect(bare.getAttribute('href')).toBe('/base/x?q=1');
    expect(bare.id).toBe('abc');
    expect(bare.getAttribute('data-x')).toBe('pq');
    // prettier-ignore
    expect(html`<i title=${'a'} b></i>`.attributes).toHaveLength(2);
  });

  test('a whole attribute value is given as it is', () => {
    // prettier-ignore
    const el = html`<p
      data-null=${null}
      data-undefined="${undefined}"
      data-false=${false}
      data-true="${true}"
      title=${'t'}
    ></p>`;
    expect(el.hasAttribute('data-null')).toBe(false);
    expect(el.hasAttribute('data-undefined')).toBe(false);
    expect(el.hasAttribute('data-false')).toBe(false);
    expect(el.getAttribute('data-true')).toBe('');
    expect(el.getAttribute('title')).toBe('t');
  });

  // prettier-ignore
  test.each([
    ['an object', () => html`<div style="color: red; ${{ width: '1px' }}"></div>`, 'style= mixes text with an object in <div>'],
    ['an array', () => html`<div class="a ${['b', 'c']}"></div>`, 'class= mixes text with an array'],
    ['a function', () => html`<button onclick=${() => {}}x></button>`, 'onclick= mixes text with a function'],
    ['two values, one an object', () => html`<p title="${'a'}${{}}"></p>`, 'title= mixes text with an object'],
  ])('a mixed attribute value with %s throws', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('self-closing tags, bare values before />, and event handlers', () => {
    let clicks = 0;
    // prettier-ignore
    const el = html`<p><img src=a.png/><br/><button
      onClick=${() => clicks++}
    /></p>`;
    expect(el.outerHTML).toBe('<p><img src="a.png"><br><button></button></p>');
    el.querySelector('button')!.click();
    expect(clicks).toBe(1);
  });

  test('children: text and values mixed, arrays, and no output for booleans and null', () => {
    // prettier-ignore
    const el = html`<p>a ${'b'} c${['d', html`<i>e</i>`]}${false}${null}${true}${0}</p>`;
    expect(el.outerHTML).toBe('<p>a b cd<i>e</i>0</p>');
  });

  test('interpolated strings are text, never markup', () => {
    const el = html`<p>${'<b>x</b>'}</p>`;
    expect(el.children).toHaveLength(0);
    expect(el.textContent).toBe('<b>x</b>');
  });

  test('whitespace between inline elements is text, line breaks included, as in HTML', () => {
    // prettier-ignore
    const el = html`<p><b>a</b>
      <i>b</i></p>`;
    expect(el.innerHTML).toBe('<b>a</b>\n      <i>b</i>');
    expect(el.childNodes).toHaveLength(3);
    expect(el.childNodes[1]).toBeInstanceOf(Text);
  });

  test('whitespace between blocks and at the ends of an element is a text node', () => {
    // prettier-ignore
    const el = html`<div>
      <p>one</p>
      <p>
        two ${'three'}
        four
      </p>
    </div>`;
    expect(el.innerHTML).toBe(
      '\n      <p>one</p>\n      <p>\n        two three\n        four\n      </p>\n    '
    );
    expect([...el.childNodes].map((node) => node.nodeName)).toEqual([
      '#text',
      'P',
      '#text',
      'P',
      '#text',
    ]);
  });

  test('whitespace around the root element is not a node', () => {
    // prettier-ignore
    const el = html`
      <p>a</p>
    `;
    expect(el.outerHTML).toBe('<p>a</p>');
    expect(el.parentNode).toBeNull();
    // prettier-ignore
    expect(html` <p></p>	`.outerHTML).toBe('<p></p>');
    // prettier-ignore
    expect(() => html`<p></p> x`).toThrow('one root element');
    // prettier-ignore
    expect(() => html`\u00a0<p></p>`).toThrow('one root element');
  });

  test('whitespace next to values is kept as written', () => {
    // prettier-ignore
    const el = html`<p>
      ${'a'}
      ${'b'}${'c'} ${'d'}
    </p>`;
    expect(el.textContent).toBe('\n      a\n      bc d\n    ');
  });

  test('<pre>, <textarea> and <listing> drop one line break after the start tag, as HTML does', () => {
    // prettier-ignore
    const pre = html`<pre>
  one

</pre>`;
    expect(pre.textContent).toBe('  one\n\n');
    // prettier-ignore
    expect(html`<PRE>\n\nx</PRE>`.textContent).toBe('\nx');
    // prettier-ignore
    const textarea = html`<textarea>
text</textarea>` as unknown as HTMLTextAreaElement;
    expect(textarea.value).toBe('text');
    // prettier-ignore
    expect(html`<listing>\nx</listing>`.textContent).toBe('x');
    // A CR LF or a lone CR is a line break, as HTML reads the markup.
    // prettier-ignore
    expect(html`<pre>\r\nx</pre>`.textContent).toBe('x');
    // prettier-ignore
    expect(html`<pre>\rx</pre>`.textContent).toBe('x');
    // prettier-ignore
    expect((html`<textarea>\r\nx</textarea>` as unknown as HTMLTextAreaElement).value).toBe('x');
    // prettier-ignore
    expect(html`<listing>\r\nx</listing>`.textContent).toBe('x');
    // prettier-ignore
    expect(html`<p>a\r\nb\rc</p>`.textContent).toBe('a\nb\nc');
    // prettier-ignore
    expect(html`<pre>${'\r\n'}x</pre>`.textContent).toBe('\r\nx');
    // A value's line break, or one after a comment, is kept.
    // prettier-ignore
    expect(html`<pre>${'\n'}x</pre>`.textContent).toBe('\nx');
    // prettier-ignore
    expect(html`<pre><!-- -->\nx</pre>`.textContent).toBe('\nx');
    // Only right after the start tag.
    // prettier-ignore
    expect(html`<div>\nx</div>`.textContent).toBe('\nx');
    // prettier-ignore
    expect(html`<pre><b>a</b>\nx</pre>`.textContent).toBe('a\nx');
  });

  test('whitespace between SVG elements is kept, as HTML keeps it', () => {
    // prettier-ignore
    const svg = html`<svg><text>
  <tspan>a</tspan>
  <tspan>b</tspan></text></svg>`;
    expect(svg.textContent).toBe('\n  a\n  b');
  });

  test('comments are left out, with any value in them', () => {
    // prettier-ignore
    const el = html`<p><!-- a ${'b'} <i></i> -${1}-> -->c<!---->d</p>`;
    expect(el.outerHTML).toBe('<p>cd</p>');
  });

  test('HTML closing tags match in any case, SVG ones only in the same case', () => {
    expect(html`<DIV>text</div>`.outerHTML).toBe('<div>text</div>');
    expect(() => html`<svg><clipPath></clippath></svg>`).toThrow(
      '<clipPath> is closed by </clippath>'
    );
  });

  test('a no-break space is part of a bare attribute value', () => {
    // prettier-ignore
    const el = html`<p title=one\u00a0two></p>`;
    expect(el.getAttribute('title')).toBe('one\u00a0two');
    expect(el.attributes).toHaveLength(1);
  });

  test("whitespace in tags is HTML's set: space, tab, LF, FF and CR", () => {
    // prettier-ignore
    const el = html`<p\fid=a\fclass=b\ftitle="c"\fhidden\f></p\f>`;
    expect(el.getAttribute('id')).toBe('a');
    expect(el.getAttribute('class')).toBe('b');
    expect(el.getAttribute('title')).toBe('c');
    expect(el.hasAttribute('hidden')).toBe(true);
    expect(el.attributes).toHaveLength(4);
    // prettier-ignore
    expect(html`<p\tid=a\r\nclass=b></p\t\n>`.attributes).toHaveLength(2);
    // A closing tag's name ends at HTML whitespace only, not at a no-break
    // space.
    // prettier-ignore
    expect(() => html`<p></p\u00a0>`).toThrow('<p> is closed by </p\u00a0>');
    // prettier-ignore
    expect(() => html`<p></ p>`).toThrow('whitespace after </');
  });

  test('each call builds new nodes', () => {
    const make = () => html`<div><span>a</span></div>`;
    const a = make();
    const b = make();
    expect(a).not.toBe(b);
    expect(a.firstChild).not.toBe(b.firstChild);
  });

  // prettier-ignore
  test.each([
    ['unclosed', () => html`<div><span></div>`, '<span> is closed by </div>'],
    ['not closed', () => html`<div><span></span>`, '<div> is not closed'],
    ['stray close', () => html`<div></div></div>`, '</div> closes no element'],
    ['<//>', () => html`<div><//>`, '<div> is closed by <//>'],
    ['component', () => html`<${'div'}></div>`, 'from a value'],
    ['spread', () => html`<div ...${{ a: 1 }}></div>`, 'spread attributes'],
    ['value in tag', () => html`<div ${'x'}></div>`, 'must be a child or in an attribute value'],
    ['value after /', () => html`<div /${'x'}></div>`, 'must be a child or in an attribute value'],
    ['value in name', () => html`<div data-${'x'}=1></div>`, 'attribute name'],
    ['no value', () => html`<div class= ></div>`, 'class= has no value'],
    ['ends in tag', () => html`<div`, 'ends inside <div'],
    ['ends in attrs', () => html`<div><img src=a /></div><p class=a`, 'ends inside a tag in <p>'],
    ['ends in close', () => html`<div><img src=a /></div`, 'ends inside </div'],
    ['open comment', () => html`<div><!-- </div>`, 'comment is not closed'],
    ['no root', () => html`text`, 'one root element'],
    ['two roots', () => html`<i></i><b></b>`, 'one root element'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('makes custom elements named like SVG ones in the HTML namespace', () => {
    const div = html`<div>
      <animated-number></animated-number>
      <fe-glow></fe-glow>
    </div>` as unknown as HTMLElement;
    for (const name of ['animated-number', 'fe-glow']) {
      expect(div.querySelector(name)?.namespaceURI, name).toBe(
        'http://www.w3.org/1999/xhtml'
      );
    }
  });
});

describe('collectRefs', () => {
  const form = () =>
    html`<form data-ref="form"><input data-ref="field" /></form>`;

  test('returns the root and its descendant with their declared element types', () => {
    const root = form();
    const refs = collectRefs(root, {
      form: HTMLFormElement,
      field: HTMLInputElement,
    });
    expect(refs.form).toBe(root);
    expect(refs.field).toBe(root.querySelector('input'));
    refs.field.value = 'ready';
    expect(root.querySelector('input')!.value).toBe('ready');
  });

  test('rejects missing, mistyped and duplicate refs', () => {
    const root = form();
    expect(() => collectRefs(root, { missing: HTMLInputElement })).toThrow(
      'found none'
    );
    expect(() => collectRefs(root, { field: HTMLButtonElement })).toThrow(
      'found HTMLInputElement'
    );
    root.append(html`<input data-ref="field" />`);
    expect(() => collectRefs(root, { field: HTMLInputElement })).toThrow(
      'found HTMLInputElement, HTMLInputElement'
    );
  });
});

describe('collectRefs arrays', () => {
  test('a name in brackets gives every element it marks, in document order', () => {
    // The issue's case.
    const list = html`<ul>
      <li data-ref="row">a</li>
      <li data-ref="row">b</li>
    </ul>`;
    const { row } = collectRefs(list, { row: [HTMLLIElement] });
    expectTypeOf(row).toEqualTypeOf<HTMLLIElement[]>();
    expect(row.map((li) => li.textContent)).toEqual(['a', 'b']);

    // The root first, then descendants as they come, at any depth.
    const root = html`<div data-ref="item">
      <p data-ref="item"><b data-ref="item"></b></p>
      <i data-ref="item"></i>
    </div>`;
    const { item } = collectRefs(root, { item: [HTMLElement] });
    expect(item.map((el) => el.localName)).toEqual(['div', 'p', 'b', 'i']);
  });

  test('none is allowed, as rows from data can be none', () => {
    const refs = collectRefs(html`<ul data-ref="list"></ul>`, {
      list: HTMLUListElement,
      row: [HTMLLIElement],
    });
    expectTypeOf(refs.list).toEqualTypeOf<HTMLUListElement>();
    expectTypeOf(refs.row).toEqualTypeOf<HTMLLIElement[]>();
    expect(refs.row).toEqual([]);
  });

  test('each element must be of the type', () => {
    const list = html`<ul>
      <li data-ref="row"></li>
      <p data-ref="row"></p>
    </ul>`;
    expect(() => collectRefs(list, { row: [HTMLLIElement] })).toThrow(
      'collectRefs: expected each element with data-ref="row" to be a HTMLLIElement, found HTMLLIElement, HTMLParagraphElement'
    );
  });

  test('SVG elements in an array', () => {
    const svg = html`<svg>
      <path data-ref="bar" />
      <path data-ref="bar" />
    </svg>`;
    const { bar } = collectRefs(svg, { bar: [SVGPathElement] });
    expectTypeOf(bar).toEqualTypeOf<SVGPathElement[]>();
    expect(bar).toHaveLength(2);
  });

  test('a computed name is typed as an index signature', () => {
    // Why numbered refs take the array form: TypeScript can't know which
    // names a computed key makes, so a read may be undefined.
    const i = Number('0');
    const refs = collectRefs(html`<p data-ref="row0"></p>`, {
      [`row${i}`]: HTMLParagraphElement,
    });
    expectTypeOf(refs[`row${i}`]).toEqualTypeOf<
      HTMLParagraphElement | undefined
    >();
  });
});

describe('within', () => {
  test('queries under its root only, when called', () => {
    const a = html`<div>
      <p class="x">a1</p>
      <p class="x">a2</p>
    </div>`;
    const b = html`<div><p class="x">b</p></div>`;
    document.body.append(a, b);
    const $ = within(a);
    expect($.all('.x').map((e) => e.textContent)).toEqual(['a1', 'a2']);
    expect($.one('.x')?.textContent).toBe('a1');
    expect($.one('.missing')).toBeNull();
    a.append(html`<p class="x">a3</p>`);
    expect($.all('.x')).toHaveLength(3);
    a.remove();
    b.remove();
  });

  test('a type checks the matches and types the result', () => {
    // The issue's case.
    const root = html`<div>
      <img class="a" />
      <p class="a"></p>
      <img />
    </div>`;
    const $ = within(root);
    const img = $.one('img', HTMLImageElement);
    expectTypeOf(img).toEqualTypeOf<HTMLImageElement | null>();
    expect(img).toBe(root.querySelector('img'));
    const imgs = $.all('img', HTMLImageElement);
    expectTypeOf(imgs).toEqualTypeOf<HTMLImageElement[]>();
    expect(imgs).toHaveLength(2);
    expect($.one('video', HTMLVideoElement)).toBeNull();
    expect($.all('video', HTMLVideoElement)).toEqual([]);
    // The untyped forms stay.
    expectTypeOf($.one('img')).toEqualTypeOf<Element | null>();
    expectTypeOf($.all('img')).toEqualTypeOf<Element[]>();
  });

  test('a match of another type throws, naming the selector', () => {
    const $ = within(
      html`<div>
        <p class="a"></p>
        <img class="a" />
      </div>`
    );
    expect(() => $.one('.a', HTMLImageElement)).toThrow(
      'within: expected each match of ".a" to be a HTMLImageElement, found HTMLParagraphElement'
    );
    expect(() => $.all('.a', HTMLImageElement)).toThrow(
      'within: expected each match of ".a" to be a HTMLImageElement, found HTMLParagraphElement, HTMLImageElement'
    );
    // SVG types, and a supertype.
    const svg = within(html`<svg><circle /></svg>`);
    expect(svg.one('circle', SVGCircleElement)).toBeInstanceOf(
      SVGCircleElement
    );
    expect(svg.all('circle', SVGGraphicsElement)).toHaveLength(1);
    expect(() => svg.one('circle', HTMLElement)).toThrow(
      'found SVGCircleElement'
    );
  });
});
