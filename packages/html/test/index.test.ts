import { describe, expect, expectTypeOf, test, vi } from 'vitest';
import { collectRefs, html, unsafeHTML, within } from '@taktful/html';

const SVG = 'http://www.w3.org/2000/svg';
const MATHML = 'http://www.w3.org/1998/Math/MathML';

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
    // Unquoted, text and values run up to whitespace or >.
    // prettier-ignore
    const bare = html`<img src=${'/base'}/x?q=${1} id=a${'b'}c data-x=${'p'}${'q'} />`;
    expect(bare.getAttribute('src')).toBe('/base/x?q=1');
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

  test('self-closing tags and event handlers', () => {
    let clicks = 0;
    // prettier-ignore
    const el = html`<p><img src="a.png"/><br/><button
      onClick=${() => clicks++}
    ></button></p>`;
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

  test("whitespace around a nested template's root is text, as in lit and inline markup", () => {
    // The issue's case.
    // prettier-ignore
    const p = html`<p>a${html` <b>b</b> `}c</p>`;
    expect(p.innerHTML).toBe('a <b>b</b> c');
    // prettier-ignore
    expect(p.innerHTML).toBe(html`<p>a <b>b</b> c</p>`.innerHTML);
    // In an array, and on separate lines.
    // prettier-ignore
    const ul = html`<ul>${['x', 'y'].map((item) => html`
      <li>${item}</li>`)}
</ul>`;
    expect(ul.innerHTML).toBe('\n      <li>x</li>\n      <li>y</li>\n');
    // Not dropped in a <pre>: the value isn't markup.
    // prettier-ignore
    expect(html`<pre>${html`\n<b>x</b>`}</pre>`.textContent).toBe('\nx');
  });

  test('a template on its own returns its bare root element', () => {
    // prettier-ignore
    const b = html` <b>b</b>\n`;
    expect(b.outerHTML).toBe('<b>b</b>');
    expect(b.parentNode).toBeNull();
    // Placed by the DOM rather than a template, it has no whitespace.
    const div = document.createElement('div');
    div.append(b);
    expect(div.innerHTML).toBe('<b>b</b>');
  });

  test("a template whose root is a value keeps both templates' whitespace, as lit's nesting does", () => {
    // The review's case; lit gives `a <i>x</i> b`.
    // prettier-ignore
    const x = html` ${html`<i>x</i>`} `;
    expect(html`<p>a${x}b</p>`.innerHTML).toBe('a <i>x</i> b');
    // The outer template's whitespace goes around the inner one's.
    // prettier-ignore
    const y = html`\n${html` <i>y</i>\t`}  `;
    expect(html`<p>${y}</p>`.innerHTML).toBe('\n <i>y</i>\t  ');
    // Placed in a second template, the element leaves its whitespace text
    // behind, as a DOM move does.
    // prettier-ignore
    const z = html` <b>z</b> `;
    const first = html`<p>${z}</p>`;
    const second = html`<p>${z}</p>`;
    expect(first.innerHTML).toBe('  ');
    expect(second.innerHTML).toBe(' <b>z</b> ');
  });

  test("wrapping one element again replaces the earlier wrapper's whitespace", () => {
    // The review's cases; lit gives one space each side every time.
    const shared = html`<i>x</i>`;
    for (let i = 0; i < 3; i++) {
      // prettier-ignore
      const wrapped = html` ${shared} `;
      expect(html`<p>a${wrapped}b</p>`.innerHTML).toBe('a <i>x</i> b');
    }
    const el = html`<u>u</u>`;
    // prettier-ignore
    html` ${el} `;
    // prettier-ignore
    const b = html` ${el} `;
    expect(html`<p>a${b}b</p>`.innerHTML).toBe('a <u>u</u> b');
    // A wrapper with no whitespace clears the earlier one's.
    expect(html`<p>a${html`${el}`}b</p>`.innerHTML).toBe('a<u>u</u>b');
    // A wrapper of a wrapper keeps only the outer one's; lit keeps both.
    const s = html`<s>s</s>`;
    // prettier-ignore
    const inner = html` ${s} `;
    // prettier-ignore
    const outer = html`  ${inner}  `;
    expect(html`<p>${outer}</p>`.innerHTML).toBe('  <s>s</s>  ');
    // The element brings the latest wrapper's whitespace wherever it is
    // placed next, itself too, even if that wrapper is never placed; lit
    // would give `[<i>e</i>]`.
    const e = html`<i>e</i>`;
    // prettier-ignore
    html`\n${e}\n`;
    expect(html`<p>[${e}]</p>`.innerHTML).toBe('[\n<i>e</i>\n]');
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

  test('a comment is a node, as HTML keeps it, with a space for each value in it', () => {
    // prettier-ignore
    const el = html`<p><!-- a ${'b'} <i></i> -${1}-> -->c<!---->d</p>`;
    expect(el.outerHTML).toBe('<p><!-- a   <i></i> - -> -->c<!---->d</p>');
    // The text on either side of a value doesn't join into a --> or --!>,
    // so the comment's outerHTML parses back to the same comment.
    // prettier-ignore
    const joined = html`<p><!--a-${'v'}->b--><!--a-${'v'}-!>b--></p>`;
    expect(nsTree(joined)).toBe('p[#comment("a- ->b"),#comment("a- -!>b")]');
    const back = document.createElement('div');
    back.innerHTML = joined.outerHTML;
    expect(back.innerHTML).toBe(joined.outerHTML);
  });

  test('closing tags match in any case, SVG ones too, as in HTML', () => {
    expect(html`<DIV>text</div>`.outerHTML).toBe('<div>text</div>');
    // prettier-ignore
    expect(html`<svg><clipPath></clippath></svg>`.firstElementChild!.localName).toBe('clipPath');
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
    // HTML reads whitespace right after </ as a comment.
    // prettier-ignore
    expect(() => html`<p></ p>`).toThrow(`</ p> is not supported; HTML's parser makes it a comment with the text " p"`);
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
    ['<//>', () => html`<div><//>`, `<//> is not supported; HTML's parser makes it a comment with the text "/"`],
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

// A node as Chromium's parser was checked to give it: text as JSON, an
// element as its name and its children in brackets.
const tree = (node: Node): string =>
  node instanceof Text
    ? JSON.stringify(node.data)
    : `${node.nodeName.toLowerCase()}[${[...node.childNodes].map(tree).join(',')}]`;

describe('html tables', () => {
  test('a <tr> in a <table> gets the <tbody> HTML adds', () => {
    // The issue's case.
    // prettier-ignore
    const table = html`<table><tr><td>a</td></tr></table>`;
    expect(table.outerHTML).toBe(
      '<table><tbody><tr><td>a</td></tr></tbody></table>'
    );
    expect(table.querySelector(':scope > tbody > tr')).not.toBeNull();
  });

  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['rows share one <tbody>, with the whitespace between them', () => html`<table>\n  <tr><td>a</td></tr>\n  <tr><td>b</td></tr>\n</table>`, 'table["\\n  ",tbody[tr[td["a"]],"\\n  ",tr[td["b"]],"\\n"]]'],
    ['</tbody> closes an added <tbody>', () => html`<table><tr></tr></tbody></table>`, 'table[tbody[tr[]]]'],
    ['a <tr> after <thead>', () => html`<table><thead></thead><tr></tr></table>`, 'table[thead[],tbody[tr[]]]'],
    ['<caption> and <tfoot> around rows', () => html`<table> <caption>c</caption> <tr></tr> <tfoot></tfoot></table>`, 'table[" ",caption["c"]," ",tbody[tr[]," "],tfoot[]]'],
    ['whitespace in a <tr>', () => html`<table><tr>\n<td></td>\n</tr></table>`, 'table[tbody[tr["\\n",td[],"\\n"]]]'],
    ['<col> in <colgroup>', () => html`<table><colgroup> <col /> </colgroup></table>`, 'table[colgroup[" ",col[]," "]]'],
    ['<template> in a table and a row', () => html`<table><template></template><tr><template></template></tr></table>`, 'table[template[],tbody[tr[template[]]]]'],
    ['an explicit <tbody> gets no other', () => html`<TABLE><TBODY><TR></TR></TBODY></TABLE>`, 'table[tbody[tr[]]]'],
    ['a hidden <input> in a table', () => html`<table><input type="hidden" /></table>`, 'table[input[]]'],
    ['a hidden <input> after a row', () => html`<table><tr></tr><input TYPE="HIDDEN" /></table>`, 'table[tbody[tr[],input[]]]'],
    ['an empty <form> in a table', () => html`<table><form></form></table>`, 'table[form[]]'],
    ['an empty <form> in a row', () => html`<table><tr><form /></tr></table>`, 'table[tbody[tr[form[]]]]'],
    ['a <form> with content in a cell', () => html`<table><tr><td><form><input /></form></td></tr></table>`, 'table[tbody[tr[td[form[input[]]]]]]'],
  ])('%s', (_, build, expected) => {
    expect(tree(build())).toBe(expected);
  });

  test('nested tables each get their <tbody>', () => {
    const table = html`<table>
      <tr>
        <td>
          <table>
            <tr>
              <td>x</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
    expect(
      table.querySelector(':scope > tbody > tr > td > table > tbody > tr > td')
        ?.textContent
    ).toBe('x');
    expect(table.querySelectorAll('tbody')).toHaveLength(2);
  });

  test('rows given as values are placed as given, as lit places them', () => {
    // prettier-ignore
    const rows = ['a', 'b'].map((x) => html`<tr><td>${x}</td></tr>`);
    // prettier-ignore
    expect(tree(html`<table>${rows}</table>`)).toBe('table[tr[td["a"]],tr[td["b"]]]');
    // prettier-ignore
    expect(tree(html`<table><tr></tr>${html`<tr></tr>`}</table>`)).toBe('table[tbody[tr[],tr[]]]');
  });

  // prettier-ignore
  test.each([
    ['text in <table>', () => html`<table>x<tr></tr></table>`, `text "x" in <table>; HTML's parser would move it out of the table`],
    ['text after a row', () => html`<table><tr></tr> x </table>`, 'text " x " in <table>'],
    ['no-break spaces in <tr>', () => html`<table><tr>\u00a0</tr></table>`, 'text "\u00a0" in <tr>'],
    ['text in <tr>', () => html`<table><tr>x</tr></table>`, 'text "x" in <tr>'],
    ['text in <colgroup>', () => html`<table><colgroup>x</colgroup></table>`, 'text "x" in <colgroup>'],
    ['<div> in <table>', () => html`<table><div></div></table>`, `<div> can't be a child of <table>; HTML's parser wouldn't keep it here`],
    ['<div> after a row', () => html`<table><tr></tr><div></div></table>`, `<div> can't be a child of <table>`],
    ['<div> in <tr>', () => html`<table><tr><div></div></tr></table>`, `<div> can't be a child of <tr>`],
    ['<div> in <tbody>', () => html`<table><tbody><div /></tbody></table>`, `<div> can't be a child of <tbody>`],
    ['<td> in <table>', () => html`<table><td></td></table>`, `<td> in <table> must be in a <tr>; HTML's parser would add one`],
    ['<th> in <thead>', () => html`<table><thead><th></th></thead></table>`, '<th> in <thead> must be in a <tr>'],
    ['<col> in <table>', () => html`<table><col /></table>`, `<col> in <table> must be in a <colgroup>; HTML's parser would add one`],
    ['<style> in <colgroup>', () => html`<table><colgroup><style></style></colgroup></table>`, `<style> can't be a child of <colgroup>; HTML's parser wouldn't keep it here`],
    ['<tbody> in <tbody>', () => html`<table><tbody><tbody></tbody></tbody></table>`, `<tbody> can't be a child of <tbody>`],
    ['<tr> in <tr>', () => html`<table><tr><tr></tr></tr></table>`, `<tr> can't be a child of <tr>`],
    ['a text <input> in a table', () => html`<table><input type="text" /></table>`, `<input> can't be a child of <table>`],
    ['a hidden <input> in <colgroup>', () => html`<table><colgroup><input type="hidden" /></colgroup></table>`, `<input> can't be a child of <colgroup>`],
    ['a <form> in a table in a <form>', () => html`<form><table><form></form></table></form>`, `<form> can't be a child of <table>`],
    ['whitespace in a <form> in a table', () => html`<table><form> </form></table>`, `text " " in <form>; HTML's parser closes a <form> directly in a table part as soon as it opens, so it must be empty`],
    ['an element in a <form> in a table', () => html`<table><tr><form><input /></form></tr></table>`, '<input> in <form>; '],
    ['a value in a <form> in a table', () => html`<table><form>${'x'}</form></table>`, 'a value in <form>; '],
    // An <input> is void, so the text is the table's.
    ['text after a hidden <input> in a table', () => html`<table><input type="hidden">x</input></table>`, 'text "x" in <table>; '],
    ['an unclosed table', () => html`<table><tr></tr>`, '<table> is not closed'],
    ['a table closed by </div>', () => html`<div><table><tr></tr></div>`, '<table> is closed by </div>'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // div["x"]
    ['<td> in <div>', () => html`<div><td>x</td></div>`, `<td> can't be a child of <div>; HTML's parser wouldn't keep it here`],
    // ul[li["a"]]
    ['<tr> in <li>', () => html`<ul><li><tr><td>a</td></tr></li></ul>`, `<tr> can't be a child of <li>`],
    // table[tbody[tr[td[]],tr[]]]
    ['<tr> in <td>', () => html`<table><tr><td><tr></tr></td></tr></table>`, `<tr> can't be a child of <td>`],
    // table[caption[],tbody[tr[]]]
    ['<tr> in <caption>', () => html`<table><caption><tr></tr></caption></table>`, `<tr> can't be a child of <caption>`],
    // div[]
    ['<col> in <div>', () => html`<div><col /></div>`, `<col> can't be a child of <div>`],
  ])('a table element outside a table part throws: %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('a table element in a <template> is allowed, as HTML keeps it there', () => {
    // prettier-ignore
    expect(() => html`<div><template><tr><td></td></tr></template></div>`).not.toThrow();
  });

  test("a row or a cell can be a template's root, as in lit", () => {
    // prettier-ignore
    expect(html`<tr><td>x</td></tr>`.outerHTML).toBe('<tr><td>x</td></tr>');
    expect(html`<td>x</td>`.outerHTML).toBe('<td>x</td>');
  });
});

describe('unsafeHTML', () => {
  const icon =
    '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/><circle r="2"/></svg>';

  test('trusted markup is parsed, where a string is text', () => {
    // The issue's case.
    expect(html`<div>${icon}</div>`.textContent).toBe(icon);
    const div = html`<div>${unsafeHTML(icon)}</div>`;
    const svg = div.firstElementChild!;
    expect(svg.namespaceURI).toBe(SVG);
    expect(svg.querySelector('path')).toBeInstanceOf(SVGPathElement);
    expect(div.innerHTML).toBe(
      '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"></path><circle r="2"></circle></svg>'
    );
    // Text and elements, in place among other children.
    // prettier-ignore
    expect(html`<p>a${unsafeHTML('<b>b</b> c')}d</p>`.innerHTML).toBe('a<b>b</b> cd');
  });

  test("it gets HTML's own fix-ups", () => {
    // A <div> ends an open <p>, as does another <p>. (happy-dom, which
    // these tests run in, doesn't add a table's <tbody>; a browser does.)
    // prettier-ignore
    const div = html`<div>${unsafeHTML('<p>a<div>b</div><p>c')}</div>`;
    expect(div.innerHTML).toBe('<p>a</p><div>b</div><p>c</p>');
  });

  test('inside an SVG element it parses as SVG, inside foreignObject as HTML', () => {
    const svg = html`<svg>
      <g>${unsafeHTML('<path d="M0 0"/><text>t</text>')}</g>
      <foreignObject>${unsafeHTML('<p>p</p>')}</foreignObject>
    </svg>`;
    const g = svg.querySelector('g')!;
    expect([...g.children].map((el) => el.namespaceURI)).toEqual([SVG, SVG]);
    expect(g.firstElementChild).toBeInstanceOf(SVGPathElement);
    expect(svg.querySelector('p')).toBeInstanceOf(HTMLParagraphElement);
  });

  test('inside SVG <title> and <desc> it parses as HTML, as in Chromium', () => {
    // Chromium: svg[title(svg)[b["Title"]],desc(svg)[i["d"]]], b and i HTML.
    // prettier-ignore
    const svg = html`<svg><title>${unsafeHTML('<b>Title</b>')}</title><desc>${unsafeHTML('<i>d</i>')}</desc></svg>`;
    expect(svg.querySelector('b')).toBeInstanceOf(HTMLElement);
    expect(svg.querySelector('i')).toBeInstanceOf(HTMLElement);
    expect(svg.querySelector('b')!.namespaceURI).toBe(
      'http://www.w3.org/1999/xhtml'
    );
  });

  test('inside MathML it parses as MathML, and as HTML where MathML has it', () => {
    // happy-dom, which these tests run in, makes every element it parses
    // HTML, MathML ones too, so this checks the markup html has the browser
    // parse: in a <math>, and in the MathML element where that element's
    // content is read as HTML, in part or whole. In Chromium 158 and 115 the
    // case gives
    // math[mi["x"],mi[b["b"],mglyph[]],annotation-xml[div[]],annotation-xml[svg[]]]
    // with each element but the <b>, the <div> and the <svg> MathML.
    const real = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'innerHTML'
    )!;
    const parsed: string[] = [];
    Object.defineProperty(HTMLTemplateElement.prototype, 'innerHTML', {
      configurable: true,
      set(this: HTMLTemplateElement, markup: string) {
        parsed.push(markup);
        real.set!.call(this, markup);
      },
    });
    try {
      // The issue's case, and the integration points.
      // prettier-ignore
      const math = html`<math>${unsafeHTML('<mi>x</mi>')}<mi>${unsafeHTML('<b>b</b><mglyph></mglyph>')}</mi><annotation-xml encoding="TEXT/HTML">${unsafeHTML('<div></div>')}</annotation-xml><annotation-xml>${unsafeHTML('<svg></svg>')}</annotation-xml><mrow>${unsafeHTML('<mi>y</mi>')}</mrow></math>`;
      // Inner elements are built first, the <math>'s own children last.
      expect(parsed).toEqual([
        '<math><mi><b>b</b><mglyph></mglyph>',
        '<math><annotation-xml encoding="text/html"><div></div>',
        '<math><annotation-xml><svg></svg>',
        '<math><mi>y</mi>',
        '<math><mi>x</mi>',
      ]);
      // The nodes are the ones parsed inside the elements added.
      expect(math.querySelector('mi')!.textContent).toBe('x');
      expect(math.querySelector('annotation-xml')!.innerHTML).toBe(
        '<div></div>'
      );
      expect(math.lastElementChild!.textContent).toBe('y');
    } finally {
      delete (HTMLTemplateElement.prototype as { innerHTML?: string })
        .innerHTML;
    }
  });

  test('one value placed twice gives new nodes each time', () => {
    const value = unsafeHTML('<b>x</b>');
    const a = html`<p>${value}</p>`;
    const b = html`<p>${[value]}</p>`;
    expect(a.innerHTML).toBe('<b>x</b>');
    expect(b.innerHTML).toBe('<b>x</b>');
    expect(a.firstChild).not.toBe(b.firstChild);
  });

  // prettier-ignore
  test.each([
    ['a whole attribute value', () => html`<p title=${unsafeHTML('x')}></p>`, 'unsafeHTML() in title= in <p>; it is allowed only as a child value'],
    ['a quoted whole value', () => html`<p title="${unsafeHTML('x')}"></p>`, 'unsafeHTML() in title= in <p>'],
    ['a mixed attribute value', () => html`<p class="a ${unsafeHTML('x')}"></p>`, 'unsafeHTML() in class= in <p>'],
  ])('throws in %s', (_, build, message) => {
    expect(build).toThrow(message);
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

// A tree with namespaces: an SVG element as svg:name, a MathML one as
// math:name, and a <template>'s content as its children.
const nsTree = (node: Node): string => {
  if (node instanceof Text) return JSON.stringify(node.data);
  if (node instanceof Comment) return `#comment(${JSON.stringify(node.data)})`;
  const el = node as Element;
  const prefix =
    el.namespaceURI === SVG
      ? 'svg:'
      : el.namespaceURI === 'http://www.w3.org/1998/Math/MathML'
        ? 'math:'
        : '';
  const kids =
    el instanceof HTMLTemplateElement ? el.content.childNodes : el.childNodes;
  return `${prefix}${el.localName}[${[...kids].map(nsTree).join(',')}]`;
};

describe('html implied end tags', () => {
  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // The issue's case. p[],div[],p[]
    ['a <div> in a <p>', () => html`<p><div></div></p>`, `<div> in an open <p>; HTML's parser would close the <p> before the <div>, so close it first`],
    // div[p[span[]],div[],p[]]
    ['a <div> in a <span> in a <p>', () => html`<div><p><span><div></div></span></p></div>`, 'would close the <span> and the <p> before the <div>, so close them first'],
    // div[p[],p[],p[]]
    ['a <p> in a <p>', () => html`<div><p><p></p></p></div>`, '<p> in an open <p>'],
    // div[p[],table[],p[]]
    ['a <table> in a <p>', () => html`<div><p><table></table></p></div>`, '<table> in an open <p>; '],
    // div[p[],hr[],p[]]
    ['an <hr> in a <p>', () => html`<div><p><hr /></p></div>`, '<hr> in an open <p>'],
    // div[p[],li[],p[]]
    ['an <li> in a <p>', () => html`<div><p><li></li></p></div>`, '<li> in an open <p>'],
    // ul[li[],li[]]
    ['an <li> in an <li>', () => html`<ul><li><li></li></li></ul>`, '<li> in an open <li>; '],
    // ul[li[span[]],li[]]
    ['an <li> in a <span> in an <li>', () => html`<ul><li><span><li></li></span></li></ul>`, 'would close the <span> and the <li>'],
    // ul[li[div[]],li[]]
    ['an <li> in a <div> in an <li>', () => html`<ul><li><div><li></li></div></li></ul>`, 'would close the <div> and the <li>'],
    // dl[dt[],dd[]]
    ['a <dd> in a <dt>', () => html`<dl><dt><dd></dd></dt></dl>`, '<dd> in an open <dt>'],
    // dl[dd[],dt[]]
    ['a <dt> in a <dd>', () => html`<dl><dd><dt></dt></dd></dl>`, '<dt> in an open <dd>'],
    // div[h1[],h2[]]
    ['an <h2> in an <h1>', () => html`<div><h1><h2></h2></h1></div>`, '<h2> in an open <h1>'],
    // select[option[],option[]]
    ['an <option> in an <option>', () => html`<select><option><option></option></option></select>`, '<option> in an open <option>'],
    // select[optgroup[],optgroup[]]
    ['an <optgroup> in an <optgroup>', () => html`<select><optgroup><optgroup></optgroup></optgroup></select>`, '<optgroup> in an open <optgroup>'],
    // select[option[],optgroup[]]
    ['an <optgroup> in an <option>', () => html`<select><option><optgroup></optgroup></option></select>`, '<optgroup> in an open <option>'],
    // select[option[],hr[]]; Chromium 115: select[option[]]
    ['an <hr> in an <option>', () => html`<select><option><hr /></option></select>`, 'Chromium 115, which vMix uses, drops every element in a <select>'],
    // select[]
    ['a <select> in a <select>', () => html`<div><select><select></select></select></div>`, 'would close the <select> before the <select> and drop it'],
    // select[],input[]
    ['an <input> in a <select>', () => html`<div><select><input /></select></div>`, '<input> in an open <select>'],
    // Chromium 115: select[],textarea[]; 158: select[textarea[]]
    ['a <textarea> in a <select>', () => html`<div><select><textarea></textarea></select></div>`, "would close the <select> before the <textarea> (newer Chromium, as 158, keeps it in the <select>)"],
    // Chromium 115: select[],keygen[]; 158: select[keygen[]]
    ['a <keygen> in a <select>', () => html`<div><select><keygen></select></div>`, "would close the <select> before the <keygen> (newer Chromium, as 158, keeps it in the <select>)"],
    // ruby[rt[],rt[]]
    ['an <rt> in an <rt>', () => html`<ruby><rt><rt></rt></rt></ruby>`, '<rt> in an open <rt>'],
    // ruby[rb[],rt[]]
    ['an <rt> in an <rb>', () => html`<ruby><rb><rt></rt></rb></ruby>`, '<rt> in an open <rb>'],
    // ruby[rt[],rtc[]]
    ['an <rtc> in an <rt>', () => html`<ruby><rt><rtc></rtc></rt></ruby>`, '<rtc> in an open <rt>'],
    // div[a[],a[]]
    ['an <a> in an <a>', () => html`<div><a><a></a></a></div>`, '<a> in an open <a>'],
    // div[button[],button[]]
    ['a <button> in a <button>', () => html`<div><button><button></button></button></div>`, '<button> in an open <button>'],
    // div[nobr[],nobr[]]
    ['a <nobr> in a <nobr>', () => html`<div><nobr><nobr></nobr></nobr></div>`, '<nobr> in an open <nobr>'],
    // div[form[]]
    ['a <form> in a <form>', () => html`<div><form><form></form></form></div>`, `<form> in an open <form>; HTML's parser drops a <form> while another is open`],
    // div[template[li[],li[]]]
    ['an <li> in an <li> in a <template>', () => html`<div><template><li><li></li></li></template></div>`, '<li> in an open <li>'],
    // td[p[],div[],p[]]
    ['a <div> in a <p> in a cell', () => html`<table><tr><td><p><div></div></p></td></tr></table>`, '<div> in an open <p>'],
    ['<plaintext>', () => html`<div><plaintext></plaintext></div>`, "HTML's parser reads everything after it as text"],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // An end tag that closes an outer element over an open inner one says
  // what HTML's parser would do with it.
  // prettier-ignore
  test.each([
    // ul[li["a"]]
    ['</ul> over an <li>', () => html`<ul><li>a</ul>`, `<li> is closed by </ul>; HTML's parser would close the <li> and the <ul> there`],
    // div[p[span[]]]
    ['</p> over a <span>', () => html`<div><p><span></p></div>`, `<span> is closed by </p>; HTML's parser would close the <span> and the <p> there`],
    // div[h1[]]
    ['</h2> over an <h1>', () => html`<div><h1></h2></div>`, `<h1> is closed by </h2>; HTML's parser would close the <h1> there`],
    // td[span[]]: a <td> ends the <div>'s scope
    ['</div> outside a cell', () => html`<div><table><tr><td><span></div>`, `<span> is closed by </div>; HTML's parser would ignore the </div>`],
    // div[b[],div[b[]]]
    ['a misnested </b>', () => html`<div><b><div></b></div></div>`, `<div> is closed by </b>; HTML's parser would close the <b> there, moving elements out of it where it must`],
    // div[p[]]
    ['a stray </p>', () => html`<div></p></div>`, `<div> is closed by </p>; HTML's parser would add an empty <p> there`],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['a <p> after a <p>', () => html`<div><p></p><p></p></div>`, 'div[p[],p[]]'],
    ['a <div> in a <button> in a <p>', () => html`<div><p><button><div></div></button></p></div>`, 'div[p[button[div[]]]]'],
    ['a <div> in a <span>', () => html`<div><span><div></div></span></div>`, 'div[span[div[]]]'],
    ['nested lists', () => html`<ul><li><ul><li></li></ul></li></ul>`, 'ul[li[ul[li[]]]]'],
    ['an <h2> in a <span> in an <h1>', () => html`<div><h1><span><h2></h2></span></h1></div>`, 'div[h1[span[h2[]]]]'],
    ['an <rt> in an <rtc>', () => html`<ruby><rtc><rt></rt></rtc></ruby>`, 'ruby[rtc[rt[]]]'],
    ['<option>s outside a <select>, closed', () => html`<div><optgroup><optgroup></optgroup></optgroup></div>`, 'div[optgroup[optgroup[]]]'],
    ['a <div> in a <template> in a <p>', () => html`<div><p><template><div></div></template></p></div>`, 'div[p[template[div[]]]]'],
    ['a <div> in a <foreignObject> in a <p>', () => html`<div><p><svg><foreignObject><div></div></foreignObject></svg></p></div>`, 'div[p[svg:svg[svg:foreignObject[div[]]]]]'],
    ['two <form>s, each closed', () => html`<div><form></form><form></form></div>`, 'div[form[],form[]]'],
  ])('builds as before: %s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });
});

describe('html attributes', () => {
  test('whitespace around = is allowed, as in HTML', () => {
    // prettier-ignore
    const el = html`<div class = "x" id= y title =z data-a = 'q' hidden data-v = ${'v'} data-m =\n"a ${'b'}"></div>`;
    expect(el.getAttribute('class')).toBe('x');
    expect(el.getAttribute('id')).toBe('y');
    expect(el.getAttribute('title')).toBe('z');
    expect(el.getAttribute('data-a')).toBe('q');
    expect(el.hasAttribute('hidden')).toBe(true);
    expect(el.getAttribute('data-v')).toBe('v');
    expect(el.getAttribute('data-m')).toBe('a b');
    expect(el.attributes).toHaveLength(7);
    // A whole value after whitespace is given as it is.
    const style = { color: 'red' };
    // prettier-ignore
    expect(html`<p style = ${style}></p>`.style.color).toBe('red');
    // A boolean attribute before > or /> after whitespace.
    // prettier-ignore
    expect(html`<p><input disabled /></p>`.querySelector('input')!.disabled).toBe(true);
    // prettier-ignore
    expect(() => html`<div class ${'x'}></div>`).toThrow('must be a child or in an attribute value');
  });
});

describe('html <template>', () => {
  test("its children are its content, as HTML's parser places them", () => {
    // In a browser, append() on a <template> adds to the element itself, not
    // its content; happy-dom adds to its content. So html must place
    // children in .content, never with the template's own append().
    const append = vi.spyOn(HTMLTemplateElement.prototype, 'append');
    try {
      // The issue's case, with a value and an element value.
      // prettier-ignore
      const template = html`<template><p>a</p><b>${'b'}</b>${html`<i></i>`}</template>`;
      expect(template).toBeInstanceOf(HTMLTemplateElement);
      expect(template.childNodes).toHaveLength(0);
      const content = (template as HTMLTemplateElement).content;
      expect(nsTree(template)).toBe('template[p["a"],b["b"],i[]]');
      expect(content.querySelector('b')!.textContent).toBe('b');
      // collectRefs and within don't look inside its content, as
      // querySelectorAll doesn't.
      // prettier-ignore
      const root = html`<div data-ref="root"><template><p data-ref="row"></p></template></div>`;
      expect(collectRefs(root, { row: [HTMLParagraphElement] }).row).toEqual(
        []
      );
      expect(within(root).all('p')).toEqual([]);
      expect(append).not.toHaveBeenCalled();
    } finally {
      append.mockRestore();
    }
  });

  test('a <form> in a table in a <template> throws, saying why', () => {
    // The issue's case: the spec's parser drops the <form>, Chromium keeps
    // it, as template[table[form[]]].
    // prettier-ignore
    expect(() => html`<div><template><table><form></form></table></template></div>`).toThrow(
      `<form> can't be a child of <table>; in a <template>, HTML's parser drops a <form> in a table, where Chromium keeps it, so html refuses it`
    );
  });
});

describe('html <script> and <style>', () => {
  // prettier-ignore
  test.each([
    // The issue's case. A <script> throws as it is written, before its value.
    ['<script>', () => html`<div><script>${'alert(1)'}</script></div>`, '<script> in a template is not supported'],
    ['<style>', () => html`<div><style>${'p { color: red }'}</style></div>`, 'a value in <style> is not supported; text there is read as CSS'],
    ['text and a value in <style>', () => html`<div><style>p { color: ${'red'} }</style></div>`, 'a value in <style>'],
    ['an SVG <style>', () => html`<svg><style>${'*{}'}</style></svg>`, 'a value in <style>'],
  ])('a value in %s throws', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('<textarea> and <title> take a text value, as their text is inert', () => {
    expect(html`<textarea>${'<b>'}</textarea>`.textContent).toBe('<b>');
    expect(html`<div><title>${'t'}</title></div>`.textContent).toBe('t');
  });
});

describe('html form pointer', () => {
  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // The issue's case. table[form[]]
    ['a second self-closed <form /> in a table', () => html`<table><form /><form /></table>`, `<form> can't be a child of <table>; HTML's parser drops a <form> in a table after a self-closed <form />`],
    // table[form[],tbody[tr[td[]]]]
    ['a <form> in a cell after a self-closed <form />', () => html`<table><form /><tr><td><form></form></td></tr></table>`, `<form> after a self-closed <form />; HTML's parser ignores the /, so it never reads that form's end tag, and drops every later <form>`],
    // div[table[form[]]]
    ['a <form> after the table', () => html`<div><table><form /></table><form></form></div>`, '<form> after a self-closed <form />'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['two closed <form>s in a table', () => html`<table><form></form><form></form></table>`, 'table[form[],form[]]'],
    ['a self-closed <form /> and other elements', () => html`<div><table><form /></table><div><input /></div></div>`, 'div[table[form[]],div[input[]]]'],
    ['nested <form>s in a <template>', () => html`<div><table><form /></table><template><form><form></form></form></template></div>`, 'div[table[form[]],template[form[form[]]]]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });
});

describe('html SVG and MathML', () => {
  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    // The issue's case.
    ['a <tr> in an <svg>', () => html`<svg><tr></tr></svg>`, 'svg:svg[svg:tr[]]'],
    ['cells and table parts in an <svg>', () => html`<svg><td></td><th></th><tbody></tbody><thead></thead><caption></caption><colgroup></colgroup><col /></svg>`, 'svg:svg[svg:td[],svg:th[],svg:tbody[],svg:thead[],svg:caption[],svg:colgroup[],svg:col[]]'],
    ['a <tr> in a <math>', () => html`<math><tr></tr></math>`, 'math:math[math:tr[]]'],
    ['a <tr> in an <svg> in a cell', () => html`<table><tr><td><svg><tr></tr></svg></td></tr></table>`, 'table[tbody[tr[td[svg:svg[svg:tr[]]]]]]'],
    ['a <font> with no color, face or size', () => html`<svg><font></font></svg>`, 'svg:svg[svg:font[]]'],
    ['a <font> whose color, face and size are left out', () => html`<svg><font color=${false} face=${null} size=${undefined}></font></svg>`, 'svg:svg[svg:font[]]'],
    ['HTML in a <foreignObject>', () => html`<svg><foreignObject><div><p></p></div></foreignObject></svg>`, 'svg:svg[svg:foreignObject[div[p[]]]]'],
    ['HTML in a MathML <mi>', () => html`<math><mi><div></div></mi></math>`, 'math:math[math:mi[div[]]]'],
    ['an <mglyph> in an <mi>', () => html`<math><mi><mglyph></mglyph></mi></math>`, 'math:math[math:mi[math:mglyph[]]]'],
    ['HTML in an HTML <annotation-xml>', () => html`<math><annotation-xml encoding="text/html"><div></div></annotation-xml></math>`, 'math:math[math:annotation-xml[div[]]]'],
    ['an <svg> in an <annotation-xml>', () => html`<math><annotation-xml><svg></svg></annotation-xml></math>`, 'math:math[math:annotation-xml[svg:svg[]]]'],
    ['any element in an <svg>', () => html`<svg><foo-bar></foo-bar></svg>`, 'svg:svg[svg:foo-bar[]]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // svg[],table[]
    ['a <table> in an <svg>', () => html`<div><svg><table></table></svg></div>`, `<table> in <svg>; HTML's parser would end the <svg> there, as <table> is an HTML element`],
    // svg[g[]],div[]
    ['a <div> in a <g>', () => html`<div><svg><g><div></div></g></svg></div>`, `<div> in <g>; HTML's parser would end the <svg> there`],
    // svg[],p[]
    ['a <p> in an <svg>', () => html`<div><svg><p></p></svg></div>`, '<p> in <svg>'],
    // svg[],font[]
    ['a <font color> in an <svg>', () => html`<div><svg><font color="red"></font></svg></div>`, '<font> in <svg>'],
    // math[],table[]
    ['a <table> in a <math>', () => html`<div><math><table></table></math></div>`, `HTML's parser would end the <math> there`],
    // math[annotation-xml[]],div[]
    ['a <div> in a plain <annotation-xml>', () => html`<div><math><annotation-xml><div></div></annotation-xml></math></div>`, `HTML's parser would end the <math> there`],
    // g[],div[]
    ['a <div> in an SVG root', () => html`<g><div></div></g>`, `<div> in <g>; HTML's parser would end the SVG there`],
    // svg[foreignObject[]]
    ['a <tr> in a <foreignObject>', () => html`<svg><foreignObject><tr></tr></foreignObject></svg>`, `<tr> can't be a child of <foreignObject>; HTML's parser wouldn't keep it here`],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('tag names in an <svg> get their SVG case, in any case written', () => {
    // The issue's cases.
    // prettier-ignore
    expect(nsTree(html`<svg><TITLE>x</TITLE><foreignobject></foreignobject></svg>`)).toBe('svg:svg[svg:title["x"],svg:foreignObject[]]');
    // prettier-ignore
    expect(nsTree(html`<SVG><CLIPPATH></CLIPPATH><Rect /><feturbulence /></SVG>`)).toBe('svg:svg[svg:clipPath[],svg:rect[],svg:feTurbulence[]]');
    // prettier-ignore
    const title = html`<svg><TITLE>x</TITLE></svg>`.firstElementChild;
    expect(title).toBeInstanceOf(SVGTitleElement);
  });

  test('attribute names on SVG and MathML elements get the names HTML gives them', () => {
    // prettier-ignore
    const svg = html`<svg viewbox="0 0 1 1" PRESERVEASPECTRATIO="none" data-Foo="1"><feturbulence basefrequency="1" /></svg>`;
    expect([...svg.attributes].map((a) => a.name)).toEqual([
      'viewBox',
      'preserveAspectRatio',
      'data-foo',
    ]);
    expect(svg.firstElementChild!.getAttribute('baseFrequency')).toBe('1');
    // xlink: and xml: attributes are in their namespaces, as HTML puts them.
    // prettier-ignore
    const use = html`<svg><use xlink:href=${'#a'} /><text xml:space="preserve"></text></svg>`;
    const href = use.firstElementChild!.attributes[0]!;
    expect([href.namespaceURI, href.prefix, href.localName]).toEqual([
      'http://www.w3.org/1999/xlink',
      'xlink',
      'href',
    ]);
    expect(use.lastElementChild!.attributes[0]!.namespaceURI).toBe(
      'http://www.w3.org/XML/1998/namespace'
    );
    // prettier-ignore
    const math = html`<math definitionurl="x"><mi MathVariant="bold"></mi></math>`;
    expect(math.attributes[0]!.name).toBe('definitionURL');
    expect(math.firstElementChild!.attributes[0]!.name).toBe('mathvariant');
    // HTML elements are as before.
    // prettier-ignore
    expect(html`<div viewBox="1"></div>`.attributes[0]!.name).toBe('viewbox');
  });

  test("names that are an object's properties are plain names", () => {
    // Chromium: svg(constructor) with no namespace on the attribute.
    const svg = html`<svg constructor="x"></svg>`;
    expect(svg.getAttribute('constructor')).toBe('x');
    expect(svg.attributes[0]!.namespaceURI).toBe(null);
    // div(constructor __proto__ tostring)
    // prettier-ignore
    const div = html`<div constructor="x" __proto__="y" toString="z"></div>`;
    expect([...div.attributes].map((a) => a.name)).toEqual([
      'constructor',
      '__proto__',
      'tostring',
    ]);
    // div[constructor["a",i[]]]
    // prettier-ignore
    expect(nsTree(html`<div><constructor>a<i></i></constructor></div>`)).toBe('div[constructor["a",i[]]]');
  });
});

describe('html parser-only state', () => {
  test('a muted attribute mutes a <video> or <audio>, as the parser does', () => {
    // In a browser, muted is state of its own: setAttribute('muted') after
    // the element is made leaves it false, where the parser, which makes
    // the element with the attribute, sets it. happy-dom reads it from the
    // attribute, so it is given the browser's behaviour here.
    const proto = HTMLMediaElement.prototype;
    const real = Object.getOwnPropertyDescriptor(proto, 'muted')!;
    const muted = new WeakMap<HTMLMediaElement, boolean>();
    Object.defineProperty(proto, 'muted', {
      configurable: true,
      get(this: HTMLMediaElement) {
        return muted.get(this) ?? false;
      },
      set(this: HTMLMediaElement, value: boolean) {
        muted.set(this, value);
      },
    });
    try {
      // The issue's case.
      // prettier-ignore
      expect((html`<video muted></video>` as HTMLVideoElement).muted).toBe(true);
      // prettier-ignore
      expect((html`<div><audio muted=${true}></audio></div>`.firstElementChild as HTMLAudioElement).muted).toBe(true);
      // prettier-ignore
      expect((html`<video MUTED=""></video>` as HTMLVideoElement).muted).toBe(true);
      // prettier-ignore
      expect((html`<video muted=${false}></video>` as HTMLVideoElement).muted).toBe(false);
      expect((html`<video></video>` as HTMLVideoElement).muted).toBe(false);
    } finally {
      Object.defineProperty(proto, 'muted', real);
    }
  });

  test('an is attribute makes a customized built-in element, as the parser does', () => {
    class Fancy extends HTMLButtonElement {}
    customElements.define('fancy-button', Fancy, { extends: 'button' });
    const button = html`<button is="fancy-button"></button>`;
    expect(button).toBeInstanceOf(Fancy);
    expect(button.getAttribute('is')).toBe('fancy-button');
    // prettier-ignore
    expect(html`<div><button is=${'fancy-button'}></button></div>`.firstElementChild).toBeInstanceOf(Fancy);
  });
});

describe('html raw text', () => {
  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['markup in a <textarea>', () => html`<div><textarea><b>x</b></textarea></div>`, 'div[textarea["<b>x</b>"]]'],
    ['markup in a CSS string in a <style>', () => html`<div><style>p::after { content: "<b>" }</style></div>`, 'div[style["p::after { content: \\"<b>\\" }"]]'],
    ['markup in a <title>', () => html`<div><title><b>x</b></title></div>`, 'div[title["<b>x</b>"]]'],
    ['markup in an <xmp>', () => html`<div><xmp><b>x</b></xmp></div>`, 'div[xmp["<b>x</b>"]]'],
    ['markup in an <iframe>', () => html`<div><iframe><b>x</b></iframe></div>`, 'div[iframe["<b>x</b>"]]'],
    ['markup in a <noembed>', () => html`<div><noembed><b>x</b></noembed></div>`, 'div[noembed["<b>x</b>"]]'],
    ['markup in a <noframes>', () => html`<div><noframes><b>x</b></noframes></div>`, 'div[noframes["<b>x</b>"]]'],
    ['a comment in a <textarea>', () => html`<div><textarea>a <!-- b --></textarea></div>`, 'div[textarea["a <!-- b -->"]]'],
    ['its end tag in any case', () => html`<div><textarea>a </TEXTAREA></div>`, 'div[textarea["a "]]'],
    ['an end tag with a longer name', () => html`<div><textarea>a </textareax></textarea></div>`, 'div[textarea["a </textareax>"]]'],
    ['a <textarea> with whitespace in its end tag', () => html`<div><textarea>a</textarea ></div>`, 'div[textarea["a"]]'],
    ['references in a <textarea>, decoded', () => html`<div><textarea>a &amp; b</textarea></div>`, 'div[textarea["a & b"]]'],
    ['references in a <style>, as written', () => html`<div><style>a &amp; b</style></div>`, 'div[style["a &amp; b"]]'],
    ['text and a value in a <textarea>', () => html`<div><textarea><i>${'<b>'}</i></textarea></div>`, 'div[textarea["<i>","<b>","</i>"]]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  // prettier-ignore
  test.each([
    ['an element value in a <textarea>', () => html`<textarea>${html`<b></b>`}</textarea>`, "a node in <textarea>; HTML's parser reads its content as text, so a value there must be text"],
    ['unsafeHTML() in a <title>', () => html`<div><title>${unsafeHTML('<b></b>')}</title></div>`, 'unsafeHTML() in <title>'],
    ['an element in an array in an <xmp>', () => html`<div><xmp>${['a', html`<b></b>`]}</xmp></div>`, 'a node in <xmp>'],
    ['an unclosed <textarea>', () => html`<div><textarea><b></b></div>`, '<textarea> is not closed'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });
});

describe('html duplicate attributes', () => {
  // Chromium keeps the first of each, and drops the second.
  // prettier-ignore
  test.each([
    ['two static values', () => html`<div id="a" id="b"></div>`, "id= is written twice in <div>; HTML's parser keeps the first and drops the second, so write it once"],
    ['a static value and a value', () => html`<div id="a" ID=${'b'}></div>`, 'id= and ID= are written twice in <div>'],
    ['a mixed value and a static one', () => html`<div class="a ${'b'}" class="c"></div>`, 'class= is written twice'],
    ['two boolean attributes', () => html`<input hidden hidden />`, 'hidden= is written twice in <input>'],
    ['class and className', () => html`<div class="a" className="b"></div>`, 'class= and className= are written twice'],
    ['SVG attributes in two cases', () => html`<svg viewBox="0 0 1 1" viewbox="0 0 2 2"></svg>`, 'viewBox= and viewbox= are written twice in <svg>'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('names that differ only in a non-ASCII letter case are two attributes', () => {
    // HTML lowercases A to Z only: <div Ä ä> has Ä and ä in 158 and 115.
    // prettier-ignore
    const div = html`<div Ä ä></div>`;
    expect([...div.attributes].map((a) => a.name)).toEqual(['Ä', 'ä']);
  });

  test('an SVG or MathML attribute keeps a non-ASCII capital', () => {
    // svg[Ä@] and math[mi[Ä]] in 158 and 115.
    // prettier-ignore
    const svg = html`<svg Ä="v"></svg>`;
    expect([...svg.attributes].map((a) => a.name)).toEqual(['Ä']);
    // prettier-ignore
    const mi = html`<math><mi Ä="v"></mi></math>`.firstChild as Element;
    expect([...mi.attributes].map((a) => a.name)).toEqual(['Ä']);
  });
});

describe('html <template> content read as a table', () => {
  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // template[div[]]
    ['a <tr> after a <div>', () => html`<div><template><div></div><tr></tr></template></div>`, "<tr> in a <template> whose content starts with a <div>; HTML's parser reads that content as body content, and would drop it"],
    // template[td[]]
    ['a <tr> after a <td>', () => html`<div><template><td></td><tr></tr></template></div>`, "<tr> in a <template> whose content starts with a <td>; HTML's parser reads that content as a row's cells, and would drop it"],
    // template[col[]]
    ['a <div> after a <col>', () => html`<div><template><col /><div></div></template></div>`, "<div> in a <template> whose content starts with a <col>; HTML's parser reads that content as a column group's columns, and would drop it"],
    // template[col[]]
    ['text after a <col>', () => html`<div><template><col />x</template></div>`, 'text "x" in a <template> whose content starts with a <col>'],
    // template[tr[td[]],tr[td[]]]
    ['a <td> after a <tr>', () => html`<div><template><tr><td></td></tr><td></td></template></div>`, "<td> in a <template> whose content starts with a <tr>; HTML's parser reads that content as a table's rows, and would add a <tr> around it"],
    // template[tr[]]
    ['a <caption> after a <tr>', () => html`<div><template><tr></tr><caption></caption></template></div>`, '<caption> in a <template> whose content starts with a <tr>'],
    // template[caption[],tbody[tr[td[]]]]
    ['a <td> after a <caption>', () => html`<div><template><caption></caption><td></td></template></div>`, "would add a <tbody> and a <tr> around it"],
    // template[thead[],colgroup[col[]]]
    ['a <col> after a <thead>', () => html`<div><template><thead></thead><col /></template></div>`, 'would add a <colgroup> around it'],
    // template[caption[]]
    ['a <table> after a <caption>', () => html`<div><template><caption></caption><table></table></template></div>`, '<table> in a <template> whose content starts with a <caption>'],
    // template[caption[],div[]]
    ['a <table> in a <div> after a <caption>', () => html`<div><template><caption></caption><div><table></table></div></template></div>`, '<table> in a <template> whose content starts with a <caption>'],
    // template[td[],form[]]: the spec's parser drops it
    ['a <form> after a <td>', () => html`<div><template><td></td><form></form></template></div>`, 'and would drop it, where Chromium keeps it, so html refuses it'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['a <tr> after a <caption> gets a <tbody>', () => html`<div><template><caption></caption><tr></tr></template></div>`, 'div[template[caption[],tbody[tr[]]]]'],
    ['a <tr> after a <tbody> gets one', () => html`<div><template><tbody></tbody><tr></tr></template></div>`, 'div[template[tbody[],tbody[tr[]]]]'],
    ['a <div> after an added <tbody>', () => html`<div><template><caption></caption><tr></tr><div></div></template></div>`, 'div[template[caption[],tbody[tr[]],div[]]]'],
    ['text after an added <tbody>', () => html`<div><template><caption></caption><tr></tr>x</template></div>`, 'div[template[caption[],tbody[tr[]],"x"]]'],
    ['a <caption> after an added <tbody>', () => html`<div><template><caption></caption><tr></tr><caption></caption></template></div>`, 'div[template[caption[],tbody[tr[]],caption[]]]'],
    ['a <div> after a <caption>', () => html`<div><template><caption></caption><div></div></template></div>`, 'div[template[caption[],div[]]]'],
    ['text after a <td>', () => html`<div><template><td></td>x<th></th></template></div>`, 'div[template[td[],"x",th[]]]'],
    ['<col>s and a <template>', () => html`<div><template><col /><template></template><col /> </template></div>`, 'div[template[col[],template[],col[]," "]]'],
    ['a <style> first, then cells', () => html`<div><template><style></style><td></td></template></div>`, 'div[template[style[],td[]]]'],
    ['rows and a <template>', () => html`<div><template><tr></tr><template></template><tr></tr></template></div>`, 'div[template[tr[],template[],tr[]]]'],
    ['a <table> in a <caption>', () => html`<div><template><caption></caption><caption><table></table></caption></template></div>`, 'div[template[caption[],caption[table[]]]]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });
});

describe('html <select> content, as Chromium 115 parses it', () => {
  // Chromium 115, which vMix uses, gives each <select> here with only its
  // <option>s and <optgroup>s; Chromium 158 keeps the element.
  // prettier-ignore
  test.each([
    // select[]
    ['a <div> in a <select>', () => html`<select><div></div></select>`, "<div> in <select>; Chromium 115, which vMix uses, drops every element in a <select> but an <option>, an <optgroup>, a <script> or a <template> (newer Chromium, as 158, keeps it)"],
    // select[option["x"]]
    ['a <b> in an <option>', () => html`<select><option><b>x</b></option></select>`, '<b> in <option>; Chromium 115'],
    // select[optgroup[]]
    ['a <span> in an <optgroup>', () => html`<select><optgroup><span></span></optgroup></select>`, '<span> in <optgroup>; Chromium 115'],
    // select[]
    ['an <hr> in a <select>', () => html`<select><hr /></select>`, '<hr> in <select>; Chromium 115'],
    // select[]
    ['an <svg> in a <select>', () => html`<select><svg></svg></select>`, '<svg> in <select>; Chromium 115'],
    // div[select[]]
    ['a <button> in a <select>', () => html`<div><select><button></button></select></div>`, '<button> in <select>; Chromium 115'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // prettier-ignore
  test.each([
    ['options, groups and a <template>', () => html`<select><option>a</option><optgroup><option></option></optgroup><template><div></div></template></select>`, 'select[option["a"],optgroup[option[]],template[div[]]]'],
    ['a <b> in an <option> outside a <select>', () => html`<div><option><b></b></option></div>`, 'div[option[b[]]]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });
});

describe('html end tags in a <select>', () => {
  // HTML's parser takes an end tag in a <select> by its "in select" rules.
  // What Chromium's parser gives instead is in each case's comment, the same
  // in 158 and 115 unless both are given.
  // prettier-ignore
  test.each([
    // The review's case. div[form[select[option["x"]]]]
    ['</form> over an <option>', () => html`<div><form><select><option></form>x</option></select></form></div>`, "<option> is closed by </form>; HTML's parser would ignore the </form> in a <select>"],
    // div[form[select["x"]]]
    ['</form> over a <select>', () => html`<div><form><select></form>x</select></form></div>`, "<select> is closed by </form>; HTML's parser would ignore the </form> in a <select>"],
    // div[form[select[optgroup[option["x"]]]]]
    ['</form> over an <optgroup>', () => html`<div><form><select><optgroup><option></form>x</option></optgroup></select></form></div>`, "<option> is closed by </form>; HTML's parser would ignore the </form> in a <select>"],
    // div[template[form[select[option["x"]]]]]
    ['</form> in a <template>', () => html`<div><template><form><select><option></form>x</option></select></form></template></div>`, "<option> is closed by </form>; HTML's parser would ignore the </form> in a <select>"],
    // div[select[option["x"]]]
    ['</div>', () => html`<div><select><option></div>x</option></select></div>`, "<option> is closed by </div>; HTML's parser would ignore the </div> in a <select>"],
    // div[select[option[]]]
    ['</div> over a <select>', () => html`<div><select><option></option></div></select></div>`, "<select> is closed by </div>; HTML's parser would ignore the </div> in a <select>"],
    // div[b[select[option["x"]]]]
    ['</b> over a <select> in a <b>', () => html`<div><b><select><option></b>x</option></select></b></div>`, "<option> is closed by </b>; HTML's parser would ignore the </b> in a <select>"],
    // div[ul[li[select[option["x"]]]]]
    ['</li> over a <select> in a <li>', () => html`<div><ul><li><select><option></li>x</option></select></li></ul></div>`, "<option> is closed by </li>; HTML's parser would ignore the </li> in a <select>"],
    // 158: div[p[select[option[p[],"x"]]]]; 115: div[p[select[option["x"]]]]
    ['</p>', () => html`<div><p><select><option></p>x</option></select></p></div>`, "<option> is closed by </p>; Chromium 115, which vMix uses, would ignore the </p> in a <select>, and newer Chromium, as 158, add an empty <p> in the <option>"],
    // 158: div[select[p[],"x"]]; 115: div[select["x"]]
    ['</p> right in a <select>', () => html`<div><select></p>x</select></div>`, "<select> is closed by </p>; Chromium 115, which vMix uses, would ignore the </p> in a <select>, and newer Chromium, as 158, add an empty <p> in the <select>"],
    // 158: div[table[tbody[tr[td[select[option[p[],"x"]]]]]]]; 115: div[table[tbody[tr[td[select[option["x"]]]]]]]
    ['</p> in a <select> in a cell', () => html`<div><table><tr><td><select><option></p>x</option></select></td></tr></table></div>`, "<option> is closed by </p>; Chromium 115, which vMix uses, would ignore the </p>"],
    // 158: div[select[option[br[],"x"]]]; 115: div[select[option["x"]]]
    ['</br>', () => html`<div><select><option></br>x</option></select></div>`, "</br> in <option>; a <br> has no end tag, and Chromium 115, which vMix uses, ignores a </br> in a <select>, where newer Chromium, as 158, reads it as a <br>: leave it out"],
    // div[select[optgroup[option[]],"x"]]
    ['</optgroup> over an <option> in it', () => html`<div><select><optgroup><option></optgroup>x</select></div>`, "<option> is closed by </optgroup>; HTML's parser would close the <option> and the <optgroup> there"],
    // div[select[option["x"]]]
    ['</optgroup> with none open', () => html`<div><select><option></optgroup>x</option></select></div>`, "<option> is closed by </optgroup>; HTML's parser would ignore the </optgroup> in a <select>"],
    // div[select[optgroup["x"]]]
    ['</option> over an <optgroup>', () => html`<div><select><optgroup></option>x</optgroup></select></div>`, "<optgroup> is closed by </option>; HTML's parser would ignore the </option> in a <select>"],
    // div[select[optgroup[option[]]],"x"]
    ['</select>', () => html`<div><select><optgroup><option></select>x</div>`, "<option> is closed by </select>; HTML's parser would close the <option>, the <optgroup> and the <select> there"],
    // div[select[option["x"]]]
    ['</td> outside a table', () => html`<div><select><option></td>x</option></select></div>`, "<option> is closed by </td>; HTML's parser would ignore the </td>"],
    // div[table[tbody[tr[td[select[option["x"]]]]]]]
    ['</div> in a <select> in a cell', () => html`<div><table><tr><td><select><option></div>x</option></select></td></tr></table></div>`, "<option> is closed by </div>; HTML's parser would ignore the </div> in a <select>"],
    // div["x",table[tbody[tr[td[select[option[]]]]]]]
    ['</tr> in a <select> in a cell', () => html`<div><table><tr><td><select><option></tr>x</option></select></td></tr></table></div>`, "<option> is closed by </tr>; HTML's parser would close the <option>, the <select>, the <td> and the <tr> there"],
    // div[template[select[option[]]],"x"]
    ['</template>', () => html`<div><template><select><option></template>x</div>`, "<option> is closed by </template>; HTML's parser would close the <option>, the <select> and the <template> there"],
    // div[svg[foreignObject[select[option["x"]]]]]
    ['</foreignObject>', () => html`<div><svg><foreignObject><select><option></foreignObject>x</option></select></foreignObject></svg></div>`, "<option> is closed by </foreignObject>; HTML's parser would ignore the </foreignObject> in a <select>"],
  ])('%s', (_, build, message) => {
    expect(build).toThrow(message);
  });
});

describe('html </template>', () => {
  // A </template> closes the nearest open <template>, in any scope. What
  // Chromium's parser gives instead is in each case's comment, the same in
  // 158 and 115.
  // prettier-ignore
  test.each([
    // div[template[table[tbody[tr[td[span[]]]]]],"x"]
    ['in a cell', () => html`<div><template><table><tr><td><span></template>x</span></td></tr></table></template></div>`, "<span> is closed by </template>; HTML's parser would close the <span>, the <td>, the <tr>, the <tbody>, the <table> and the <template> there"],
    // div[template[svg[foreignObject[span[]]]],"x"]
    ['in a <foreignObject>', () => html`<div><template><svg><foreignObject><span></template>x</span></foreignObject></svg></template></div>`, "<span> is closed by </template>; HTML's parser would close the <span>, the <foreignObject>, the <svg> and the <template> there"],
    // div[select[option["x"]]]
    ['with none open', () => html`<div><select><option></template>x</option></select></div>`, "<option> is closed by </template>; HTML's parser would ignore the </template>"],
  ])('%s', (_, build, message) => {
    expect(build).toThrow(message);
  });
});

describe('html />', () => {
  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // div[form[input[]]]
    ['a self-closed <form>', () => html`<div><form /><input /></div>`, "<form /> is not closed; HTML's parser ignores the / in it, as <form> isn't a void element, so write <form></form>"],
    // div[span[i[]]]
    ['a self-closed <span>', () => html`<div><span /><i></i></div>`, '<span /> is not closed'],
    // table[tbody[tr[]]]
    ['a self-closed <tr>', () => html`<table><tr /></table>`, '<tr /> is not closed'],
    // div[path[]], an HTML element
    ['a self-closed <path> outside an <svg>', () => html`<div><path /></div>`, 'so write <path></path>, or put it in an <svg>, where it is SVG'],
    ['a self-closed custom element', () => html`<div><my-element /></div>`, '<my-element /> is not closed'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['void elements', () => html`<div><input /><br /><img /><hr /></div>`, 'div[input[],br[],img[],hr[]]'],
    ['SVG elements', () => html`<svg><g /><rect /></svg>`, 'svg:svg[svg:g[],svg:rect[]]'],
    ['MathML elements', () => html`<math><mi /><mo /></math>`, 'math:math[math:mi[],math:mo[]]'],
    ['an SVG root', () => html`<path />`, 'svg:path[]'],
    ['a <form> in a table, which HTML closes at once', () => html`<table><form /><tr></tr></table>`, 'table[form[],tbody[tr[]]]'],
  ])('builds %s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  // A / not followed by > is ignored, as HTML's tokenizer ignores it. Each
  // outerHTML is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    // The issue's case.
    ['<br/ >', () => html`<div><br/ ></div>`, '<div><br></div>'],
    ['<input/ / >', () => html`<div><input/ / ></div>`, '<div><input></div>'],
    ['an attribute after the /', () => html`<div/ class="x"></div>`, '<div class="x"></div>'],
    ['a value after the /', () => html`<div/ class=${'x'}></div>`, '<div class="x"></div>'],
    ['a / between attributes', () => html`<div class="a"/ id="b"></div>`, '<div class="a" id="b"></div>'],
    ['a / right before a name', () => html`<div a="x"/b /x></div>`, '<div a="x" b="" x=""></div>'],
    ['a / in SVG', () => html`<svg><g/ ></g><rect/ x="1"/></svg>`, '<svg><g></g><rect x="1"></rect></svg>'],
  ])('ignores a / not followed by >: %s', (_, build, expected) => {
    expect(build().outerHTML).toBe(expected);
  });

  // An unquoted value runs up to whitespace or >, so HTML reads the / of a
  // /> right after it as part of it. What Chromium's parser gives instead
  // is in each case's comment (158 and 115).
  // prettier-ignore
  test.each([
    // The review's case. div[img(src="x.png/")]
    ['a value', () => html`<div><img src=x.png/></div>`, "/> right after the unquoted value of src= in <img>; HTML's parser reads the / as part of the value, so quote the value, or put a space before the />"],
    // div[br(a="1/")]
    ['a value on a <br>', () => html`<div><br a=1/></div>`, '/> right after the unquoted value of a= in <br>'],
    // div[input(value="a/")]
    ['a value on an <input>', () => html`<div><input value=a/></div>`, '/> right after the unquoted value of value= in <input>'],
    // div[div(a="1/")]
    ['a value on a <div>', () => html`<div><div a=1/></div></div>`, '/> right after the unquoted value of a= in <div>'],
    // svg[path(d="M0/")]
    ['a value in SVG', () => html`<svg><path d=M0/></svg>`, '/> right after the unquoted value of d= in <path>'],
    // div[img(src="xv/")]
    ['text and a value', () => html`<div><img src=x${'v'}/></div>`, '/> right after the unquoted value of src= in <img>'],
    // div[img(src="u/")]
    ['a whole value', () => html`<div><img src=${'u'}/></div>`, '/> right after the unquoted value of src= in <img>'],
    // svg[path(d="M0/")]
    ['a whole value in SVG', () => html`<svg><path d=${'M0'}/></svg>`, '/> right after the unquoted value of d= in <path>'],
  ])('throws on /> right after an unquoted value: %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // Each outerHTML is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['a space before the />', () => html`<div><img src=x.png /></div>`, '<div><img src="x.png"></div>'],
    ['a quoted value', () => html`<div><img src="x.png"/></div>`, '<div><img src="x.png"></div>'],
    ['a / in a value', () => html`<div><img src=x/y></div>`, '<div><img src="x/y"></div>'],
    ['a / in a value after a value', () => html`<div><img src=${'a'}/b></div>`, '<div><img src="a/b"></div>'],
    ['a value that is a /', () => html`<div><img src=/></div>`, '<div><img src="/"></div>'],
  ])('keeps a / in an unquoted value: %s', (_, build, expected) => {
    expect(build().outerHTML).toBe(expected);
  });
});

describe('html elements HTML makes in a template', () => {
  // Each tree is what Chromium's parser gives the same markup.
  // prettier-ignore
  test.each([
    ['a <title> in a <div>', () => html`<div><title>x</title></div>`, 'div[title["x"]]'],
    ['a <text> in a <div>', () => html`<div><text>x</text></div>`, 'div[text["x"]]'],
    ['a <path> in a <div>', () => html`<div><path></path></div>`, 'div[path[]]'],
    ['a <title> in a <foreignObject>', () => html`<svg><foreignObject><title>t</title></foreignObject></svg>`, 'svg:svg[svg:foreignObject[title["t"]]]'],
    ['a <title> as the root, to place in an <svg>', () => html`<title>x</title>`, 'svg:title["x"]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  // What Chromium's parser gives instead is in each case's comment.
  // prettier-ignore
  test.each([
    // div[img[]]
    ['an <image> in a <div>', () => html`<div><image></image></div>`, "<image> in <div>; HTML's parser makes an <img> of it outside an <svg>, so write <img>"],
    // svg[foreignObject[img[]]]
    ['an <image> in a <foreignObject>', () => html`<svg><foreignObject><image></image></foreignObject></svg>`, 'so write <img>'],
    // div[script[]], which doesn't run
    ['a <script>', () => html`<div><script></script></div>`, "<script> in a template is not supported; html makes a <script> that runs once it is placed in the page, where a script HTML's parser reads into a <template>, as lit's templates are, never runs"],
    ['a <script> as the root', () => html`<script></script>`, '<script> in a template is not supported'],
    ['an SVG <script>', () => html`<svg><script></script></svg>`, 'html makes an SVG <script> that runs'],
    // div[]
    ['an <html>', () => html`<div><html></html></div>`, "<html> is not supported; HTML's parser drops it from a template's markup, keeping what is in it"],
    ['a <head>', () => html`<div><head></head></div>`, '<head> is not supported'],
    ['a <body>', () => html`<div><body></body></div>`, '<body> is not supported'],
    ['a <frame>', () => html`<div><frame /></div>`, '<frame> is not supported'],
    ['a <frameset>', () => html`<div><frameset></frameset></div>`, '<frameset> is not supported'],
    ['a <body> as the root', () => html`<body></body>`, '<body> is not supported'],
  ])('throws on %s', (_, build, message) => {
    expect(build).toThrow(message);
  });
});

describe('html character references', () => {
  test("static text and attributes are decoded, as HTML's parser decodes them", () => {
    // Chromium: div(title="a & b &copy=2 © x")["a & b   ©=2 AA"]
    // prettier-ignore
    const div = html`<div title="a &amp; b &copy=2 &copy x">a &amp; b &nbsp; &copy=2 &#x41;&#65;</div>`;
    expect(div.getAttribute('title')).toBe('a & b &copy=2 © x');
    expect(div.textContent).toBe('a & b   ©=2 AA');
    // Bare and mixed values; values themselves are never decoded.
    // prettier-ignore
    const p = html`<p id=a&amp;b title="&lt;${'&amp;'}&gt;">&lt;${'&amp;'}&gt;</p>`;
    expect(p.id).toBe('a&b');
    expect(p.getAttribute('title')).toBe('<&amp;>');
    expect(p.textContent).toBe('<&amp;>');
    // A line break from a reference right after <pre> is dropped too.
    // prettier-ignore
    expect(html`<div><pre>&#10;x</pre></div>`.textContent).toBe('x');
    // SVG text is decoded, an SVG <style> too, as it isn't raw text.
    // prettier-ignore
    expect(html`<svg><text>&amp;</text><style>&amp;</style></svg>`.textContent).toBe('&&');
  });

  test('&#13; is a CR, not a LF, as in Chromium', () => {
    // A browser's textarea.value turns CR into LF; happy-dom's doesn't, so
    // give it the browser's.
    const value = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value'
    )!;
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
      configurable: true,
      get() {
        return (value.get!.call(this) as string).replace(/\r\n?/g, '\n');
      },
      set: value.set,
    });
    try {
      // Chromium: p["a\rb"], div[textarea["\rx"]]
      // prettier-ignore
      expect(html`<p>a&#13;b-${'v'}</p>`.textContent).toBe('a\rb-v');
      // prettier-ignore
      expect(html`<div><pre>&#13;x</pre></div>`.textContent).toBe('\rx');
    } finally {
      Object.defineProperty(HTMLTextAreaElement.prototype, 'value', value);
    }
  });

  test('a static attribute part a value follows reads as if a letter came next, as in lit', () => {
    // lit: title="&copyv" (its marker starts with a letter); a part no
    // value follows decodes as before.
    // prettier-ignore
    const p = html`<p title="&copy${'v'}" lang="&copy x"></p>`;
    expect(p.getAttribute('title')).toBe('&copyv');
    expect(p.getAttribute('lang')).toBe('© x');
  });

  test('decoding is done once per static part, not at every build', () => {
    const made = vi.spyOn(document, 'createElement');
    const build = () => html`<p title="&amp;${'v'}">&lt;b&gt;</p>`;
    build();
    const first = made.mock.calls.length;
    made.mockClear();
    build();
    const decoders = made.mock.calls.filter(
      ([tag]) => tag === 'textarea' || tag === 'template'
    );
    made.mockRestore();
    expect(first).toBeGreaterThan(0);
    expect(decoders).toEqual([]);
  });
});

describe('html void elements', () => {
  test('are closed as written, with or without />, and their end tag is ignored, as HTML does', () => {
    // Chromium: div[br, "a", img, "b", hr, input]
    // prettier-ignore
    const div = html`<div><br>a<img src="x.png">b<hr></hr><input></input></div>`;
    expect(div.innerHTML).toBe('<br>a<img src="x.png">b<hr><input>');
    // prettier-ignore
    expect(html`<div><br></div>`.innerHTML).toBe('<br>');
  });

  test('</br> throws: HTML reads it as another <br>', () => {
    // Chromium: div[br, br]
    // prettier-ignore
    expect(() => html`<div><br></br></div>`).toThrow("</br>; a <br> has no end tag");
    // prettier-ignore
    expect(() => html`<div><br />a</br></div>`).toThrow("</br>; a <br> has no end tag");
  });

  test('their end tag is ignored where SVG or MathML content is read as HTML too', () => {
    // Chromium: svg[foreignObject[input]], svg[title[img]], math[mtext[hr]]
    // prettier-ignore
    const svg = html`<svg><foreignObject><input type="hidden"></input></foreignObject><title><img></img></title></svg>`;
    expect(svg.innerHTML).toBe(
      '<foreignObject><input type="hidden"></foreignObject><title><img></title>'
    );
    // prettier-ignore
    const math = html`<math><mtext><hr></hr></mtext></math>`;
    expect(math.innerHTML).toBe('<mtext><hr></mtext>');
    // prettier-ignore
    expect(() => html`<svg><foreignObject><br></br></foreignObject></svg>`).toThrow("</br>; a <br> has no end tag");
  });

  test('at an integration point, an end tag that closes an open SVG or MathML element so named throws', () => {
    // Chromium: svg[svg:input[svg:foreignObject[]], "x"]: the </input>
    // closes the SVG <input> and the <foreignObject> in it.
    // prettier-ignore
    expect(() => html`<svg><input><foreignObject></input>x</foreignObject></input></svg>`).toThrow("<foreignObject> is closed by </input>; HTML's parser would close the <foreignObject> and the <input> there");
    // prettier-ignore
    expect(() => html`<math><mrow><input><mtext></input>x</mtext></input></mrow></math>`).toThrow("<mtext> is closed by </input>; HTML's parser would close the <mtext> and the <input> there");
    // An integration point's own end tag, with an HTML element open in it:
    // HTML's in-body rule matches HTML elements only, so it is ignored.
    // Chromium: svg[desc[span["X"],"Y"],"Z"]
    // prettier-ignore
    expect(() => html`<svg><desc><span></desc></span></desc></svg>`).toThrow("<span> is closed by </desc>; HTML's parser would ignore the </desc>");
    // Under a <math>, the end tag keeps its lower case and matches no
    // SVG <foreignObject>, so it is ignored. Chromium (158 and 115):
    // svg[foreignObject[math["x"]]]; under an <svg>, it closes them.
    // prettier-ignore
    expect(() => html`<svg><foreignObject><math></foreignObject></math></foreignObject></svg>`).toThrow("<math> is closed by </foreignObject>; HTML's parser would ignore the </foreignObject>");
    // prettier-ignore
    expect(() => html`<svg><foreignObject><svg><g></foreignObject></g></svg></foreignObject></svg>`).toThrow("<g> is closed by </foreignObject>; HTML's parser would close the <g>, the <svg> and the <foreignObject> there");
    // After the foreign walk, HTML's rules match the SVG-cased name too: an
    // HTML <clippath> (in a <foreignObject>) isn't closed by </clipPath>
    // written under an <svg>. Chromium: …clippath[svg[g["X","Y"]]]…
    // prettier-ignore
    expect(() => html`<svg><foreignObject><clipPath><svg><g></clipPath></g></svg></clipPath></foreignObject></svg>`).toThrow("<g> is closed by </clipPath>; HTML's parser would ignore the </clipPath>");
    // A non-void end tag in SVG takes the same rules.
    // prettier-ignore
    expect(() => html`<svg><g><foreignObject></g></foreignObject></svg>`).toThrow("<foreignObject> is closed by </g>; HTML's parser would close the <foreignObject> and the <g> there");
  });

  test('in SVG, a name that is void in HTML is an element like any other', () => {
    // prettier-ignore
    const svg = html`<svg><source></source></svg>`;
    expect(svg.firstElementChild?.namespaceURI).toBe(
      'http://www.w3.org/2000/svg'
    );
  });
});

describe('html end tags with attributes or a /', () => {
  test('close their element, as HTML ignores the rest', () => {
    // Chromium: div[span["a"], textarea["x"]]
    // prettier-ignore
    const div = html`<div><span>a</span x><textarea>x</textarea/></div>`;
    expect(div.innerHTML).toBe('<span>a</span><textarea>x</textarea>');
  });

  test('a quoted > in an end tag throws: HTML reads on past it', () => {
    // Chromium: div[span["a"], "b"], where html would end the tag at the
    // quoted > and leave text behind.
    // prettier-ignore
    expect(() => html`<div><span>a</span x=">">b</div>`).toThrow('a quoted > in the end tag </span x=">; HTML\'s parser ignores attributes on an end tag');
    // prettier-ignore
    expect(() => html`<div><span>a</span x='>'>b</div>`).toThrow("a quoted > in the end tag </span x='>");
    // prettier-ignore
    expect(() => html`<div><span>a</span\nx\n=\n">">b</div>`).toThrow('a quoted > in the end tag');
    // prettier-ignore
    expect(() => html`<div><textarea>a</textarea title=">">b</div>`).toThrow('a quoted > in the end tag </textarea title=">');
  });

  test('quotes that hide no > close the element, as in Chromium', () => {
    // Chromium: div[span["a"], "b"] for each.
    for (const div of [
      // prettier-ignore
      html`<div><span>a</span a=b"c>b</div>`,
      // prettier-ignore
      html`<div><span>a</span a="bc">b</div>`,
      // prettier-ignore
      html`<div><span>a</span a"b>b</div>`,
      // prettier-ignore
      html`<div><span>a</span x='"' y="'">b</div>`,
      // prettier-ignore
      html`<div><span>a</span x=a'>b</div>`,
    ]) {
      expect(div.innerHTML).toBe('<span>a</span>b');
    }
  });
});

describe('html text around an ignored end tag or a comment', () => {
  // Each tree is what Chromium's parser gives the same markup in a
  // <template>'s innerHTML (158 and 115).
  // prettier-ignore
  test.each([
    // The issue's cases.
    ['an ignored void end tag', () => html`<div>a</input>b</div>`, 'div["ab"]'],
    ['a comment', () => html`<div>a<!---->b</div>`, 'div["a",#comment(""),"b"]'],
    ['two ignored end tags', () => html`<p>a</input>b</img>c</p>`, 'p["abc"]'],
    ['an ignored end tag at an integration point', () => html`<svg><foreignObject>a</input>b</foreignObject></svg>`, 'svg:svg[svg:foreignObject["ab"]]'],
    ['an ignored end tag then a comment', () => html`<div>a</input><!---->b</div>`, 'div["a",#comment(""),"b"]'],
    ['a line break after an ignored end tag in a <pre>', () => html`<pre></input>\nx</pre>`, 'pre["\\nx"]'],
    ['text next to a value', () => html`<div>a${'v'}b</div>`, 'div["a","v","b"]'],
    ['text next to an element', () => html`<div>a<b></b>c</div>`, 'div["a",b[],"c"]'],
    ['comments as <!-->, <!---> and --!>', () => html`<div><!-->a<!--->b<!-- c --!>d</div>`, 'div[#comment(""),"a",#comment(""),"b",#comment(" c "),"d"]'],
    ['-- inside a comment', () => html`<div><!-- a -- b -->c</div>`, 'div[#comment(" a -- b "),"c"]'],
    ['a comment in a table', () => html`<table><!--a--><tr></tr><!--b--></table>`, 'table[#comment("a"),tbody[tr[],#comment("b")]]'],
    ['a comment in an <svg>', () => html`<svg><!--a--><g></g></svg>`, 'svg:svg[#comment("a"),svg:g[]]'],
    ['a comment in a <template>', () => html`<div><template><tr></tr><!--a--></template></div>`, 'div[template[tr[],#comment("a")]]'],
    ['a comment after a <tbody> HTML adds in a <template>', () => html`<div><template><caption></caption><tr></tr><!--a--></template></div>`, 'div[template[caption[],tbody[tr[],#comment("a")]]]'],
    ['a comment in a <template> read as columns', () => html`<div><template><col /><!--a--></template></div>`, 'div[template[col[],#comment("a")]]'],
    ['a comment in a <select>', () => html`<select><!--a--><option>x</option></select>`, 'select[#comment("a"),option["x"]]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  test('a comment outside the root element is not a node, as whitespace there is not', () => {
    // prettier-ignore
    const div = html` <!-- a --> <div></div><!-- b -->`;
    expect(nsTree(div)).toBe('div[]');
    // prettier-ignore
    expect(html`<p>${html` <!--x--> <i></i>`}</p>`.innerHTML).toBe('  <i></i>');
  });

  // What Chromium's parser gives instead is in each case's comment, the same
  // in 158 and 115 unless both are given.
  // prettier-ignore
  test.each([
    // The review's case. div[#comment("x")]
    ['<!x>', () => html`<div><!x></div>`, `<!x> is not supported; HTML's parser makes it a comment with the text "x", so write a comment as <!-- … -->`],
    // div[#comment("")]
    ['<!>', () => html`<div><!></div>`, `<!> is not supported; HTML's parser makes it a comment with the text ""`],
    // div[#comment("-x")]
    ['<!-x>', () => html`<div><!-x></div>`, `<!-x> is not supported; HTML's parser makes it a comment with the text "-x"`],
    // div[#comment("[CDATA[x]]")]
    ['a CDATA section in HTML', () => html`<div><![CDATA[x]]></div>`, `<![CDATA[x]]> is not supported; HTML's parser makes it a comment with the text "[CDATA[x]]"`],
    // div[#comment("[CDATA[a"),"b]]>"]
    ['a CDATA section with a > in HTML', () => html`<div><![CDATA[a>b]]></div>`, `<![CDATA[a> is not supported; HTML's parser makes it a comment with the text "[CDATA[a"`],
    // 115: div[#comment("?x")]; 158: div[a processing instruction x]
    ['<?x>', () => html`<div><?x></div>`, `<?x> is not supported; Chromium 115, which vMix uses, makes it a comment with the text "?x", and newer Chromium, as 158, a processing instruction, so write a comment as <!-- … -->`],
    // div[#comment("?xml version=\"1.0\"?")]
    ['<?xml?>', () => html`<div><?xml version="1.0"?></div>`, String.raw`<?xml version="1.0"?> is not supported; HTML's parser makes it a comment with the text "?xml version=\"1.0\"?"`],
    // 115: div[#comment("?xmlfoo?")]; 158: div[a processing instruction xmlfoo]
    ['<?xmlfoo?>', () => html`<div><?xmlfoo?></div>`, `<?xmlfoo?> is not supported; Chromium 115, which vMix uses, makes it a comment with the text "?xmlfoo?", and newer Chromium, as 158, a processing instruction`],
    // 115: div[#comment("?xml-a b?")]; 158: div[a processing instruction xml-a]
    ['<?xml-a b?>', () => html`<div><?xml-a b?></div>`, `<?xml-a b?> is not supported; Chromium 115, which vMix uses, makes it a comment with the text "?xml-a b?", and newer Chromium, as 158, a processing instruction`],
    // 115: div[#comment("?_a?")]; 158: div[a processing instruction _a]
    ['<?_a?>', () => html`<div><?_a?></div>`, `<?_a?> is not supported; Chromium 115, which vMix uses, makes it a comment with the text "?_a?", and newer Chromium, as 158, a processing instruction`],
    // div[#comment("?XML x")]
    ['<?XML x>', () => html`<div><?XML x></div>`, `<?XML x> is not supported; HTML's parser makes it a comment with the text "?XML x"`],
    // div[#comment("?xml-stylesheet a?")]
    ['<?xml-stylesheet a?>', () => html`<div><?xml-stylesheet a?></div>`, `<?xml-stylesheet a?> is not supported; HTML's parser makes it a comment with the text "?xml-stylesheet a?"`],
    // div[#comment("?a:b?")]: a : ends no target
    ['<?a:b?>', () => html`<div><?a:b?></div>`, `<?a:b?> is not supported; HTML's parser makes it a comment with the text "?a:b?"`],
    // div[#comment("?aé?")]
    ['<?aé?>', () => html`<div><?aé?></div>`, `<?aé?> is not supported; HTML's parser makes it a comment with the text "?aé?"`],
    // svg["a>b"]
    ['a CDATA section in SVG', () => html`<svg><![CDATA[a>b]]></svg>`, "<![CDATA[a>b]]> in <svg> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text, as written, so write the text, with & and < as &amp; and &lt;"],
    // math["x"]
    ['a CDATA section in MathML', () => html`<math><![CDATA[x]]></math>`, "<![CDATA[x]]> in <math> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text"],
    // 115: svg[foreignObject[#comment("[CDATA[x]]")]]; 158: svg[foreignObject["x"]]
    ['a CDATA section in a <foreignObject>', () => html`<svg><foreignObject><![CDATA[x]]></foreignObject></svg>`, '<![CDATA[x]]> in <foreignObject> is not supported; Chromium 115, which vMix uses, makes it a comment there, and newer Chromium, as 158, its text'],
    // math[annotation-xml["a>b"]], in 158 and 115
    ['a CDATA section in a plain <annotation-xml>', () => html`<math><annotation-xml><![CDATA[a>b]]></annotation-xml></math>`, "<![CDATA[a>b]]> in <annotation-xml> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text, as written"],
    // math[annotation-xml["a>b"]], in 158 and 115
    ['a CDATA section in an <annotation-xml> of another encoding', () => html`<math><annotation-xml encoding="foo"><![CDATA[a>b]]></annotation-xml></math>`, "<![CDATA[a>b]]> in <annotation-xml> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text, as written"],
    // 115: math[annotation-xml[#comment("[CDATA[a"),"b]]>"]]; 158: math[annotation-xml["a>b"]]
    ['a CDATA section in an HTML <annotation-xml>', () => html`<math><annotation-xml encoding="Text/HTML"><![CDATA[a>b]]></annotation-xml></math>`, '<![CDATA[a>b]]> in <annotation-xml> is not supported; Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, from "b]]>", and newer Chromium, as 158, makes the section text, "a>b"'],
    // 115: math[mi[#comment("[CDATA[a"),"b]]>"]];
    // 158: math[mi["a>b"]]
    ['a CDATA section with a > in it in an <mi>', () => html`<math><mi><![CDATA[a>b]]></mi></math>`, '<![CDATA[a>b]]> in <mi> is not supported; Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, from "b]]>", and newer Chromium, as 158, makes the section text, "a>b", so write the text, with & and < as &amp; and &lt;'],
    // 115: svg[foreignObject[#comment("[CDATA[x]]</svg")]]; 158: svg[foreignObject["x]]</svg>"]]
    ['a CDATA section with no ]]> in a <foreignObject>', () => html`<svg><foreignObject><![CDATA[x]]</svg>`, `<![CDATA[x]]</svg> in <foreignObject> is not supported; the CDATA section has no ]]>, so Chromium 115, which vMix uses, makes a comment "[CDATA[x]]</svg" there and reads on after its >, and newer Chromium, as 158, makes everything after it to the end of the markup its text, "x]]</svg>"`],
    // 115: math[mi[#comment("[CDATA[x")]]; 158: math[mi["x"]]
    ['a CDATA section with no ]]> at the end in an <mi>', () => html`<math><mi><![CDATA[x`, `<![CDATA[x in <mi> is not supported; the CDATA section has no ]]>, so Chromium 115, which vMix uses, makes a comment "[CDATA[x" there, and newer Chromium, as 158, makes everything after it to the end of the markup its text, "x"`],
    // 115: math[annotation-xml[#comment("[CDATA[ab]]")]]; 158: math[annotation-xml["ab"]]
    ['a value in a CDATA section in an HTML <annotation-xml>', () => html`<math><annotation-xml encoding="text/html"><![CDATA[a${'b'}]]></annotation-xml></math>`, 'a value in the CDATA section <![CDATA[a…> in <annotation-xml> is not supported; Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it'],
    // svg["x]]</svg>"]
    ['a CDATA section with no ]]> in SVG', () => html`<svg><![CDATA[x]]</svg>`, `<![CDATA[x]]</svg> in <svg> is not supported; the CDATA section has no ]]>, so HTML's parser makes everything after it to the end of the markup its text, "x]]</svg>"`],
    // div[]
    ['a <!DOCTYPE> in an element', () => html`<div><!DOCTYPE html></div>`, "<!DOCTYPE html> is not supported; HTML's parser drops a <!DOCTYPE> from a template's markup, so leave it out"],
    // div[]
    ['a <!doctype> before the root', () => html`<!doctype html><div></div>`, '<!doctype html> is not supported; HTML\'s parser drops a <!DOCTYPE>'],
    // div[#comment(" x")]
    ['</ x>', () => html`<div></ x></div>`, `</ x> is not supported; HTML's parser makes it a comment with the text " x", so write a comment as <!-- … -->`],
    // div[#comment("1")]
    ['</1>', () => html`<div></1></div>`, `</1> is not supported; HTML's parser makes it a comment with the text "1"`],
    // div[]
    ['</>', () => html`<div></></div>`, "</> is not supported; HTML's parser drops it, so leave it out"],
  ])('throws on a comment HTML reads where none is written, or a dropped declaration: %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // A value in a CDATA section where text is read as HTML: Chromium 115
  // makes a comment of the section up to the first >, and newer Chromium,
  // as 158, makes the section text. What each gives for the markup with
  // "b" for the value is in each case's comment.
  // prettier-ignore
  test.each([
    // The issue's case. 115: math[mi[#comment("[CDATA[a"),"b]]>"]];
    // 158: math[mi["a>b"]]
    ['a > before the value', () => html`<math><mi><![CDATA[a>${'b'}]]></mi></math>`, 'a value in the CDATA section <![CDATA[a>…> in <mi> is not supported; Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment, and newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it, so write the text, with & and < as &amp; and &lt;'],
    // 115: math[mi[#comment("[CDATA[ab]]")]]; 158: math[mi["ab"]]
    ['no > before the value', () => html`<math><mi><![CDATA[a${'b'}]]></mi></math>`, 'a value in the CDATA section <![CDATA[a…> in <mi> is not supported; Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it, so write the text'],
    // 115: math[mi[#comment("[CDATA[ab"),"c]]>"]]; 158: math[mi["ab>c"]]
    ['a > after the value', () => html`<math><mi><![CDATA[a${'b'}>c]]></mi></math>`, 'makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment'],
    // 115: svg[foreignObject[#comment("[CDATA[a"),"b]]>"]];
    // 158: svg[foreignObject["a>b"]]
    ['a > before the value in a <foreignObject>', () => html`<svg><foreignObject><![CDATA[a>${'b'}]]></foreignObject></svg>`, 'a value in the CDATA section <![CDATA[a>…> in <foreignObject> is not supported; Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment'],
    // 115: math[mi[#comment("[CDATA[a"),"b"]]; 158: math[mi["a>b</mi></math>"]]
    ['a > before the value and no ]]>', () => html`<math><mi><![CDATA[a>${'b'}</mi></math>`, 'so the value lands outside the comment, and newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it'],
    // 115: math[mi[#comment("[CDATA[ab</mi")]]; 158: math[mi["ab</mi></math>"]]
    ['no > before the value and no ]]>', () => html`<math><mi><![CDATA[a${'b'}</mi></math>`, 'makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it'],
    // A ]]> only across values, with "b" and "" for them. 115:
    // math[mi[#comment("[CDATA[a"),"b]]>"]]; 158: math[mi["a>b"]]
    ['a ]]> across a value, a > before the first', () => html`<math><mi><![CDATA[a>${'b'}]]${''}></mi></math>`, 'so the value lands outside the comment, and newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it'],
    // 115: math[mi[#comment("[CDATA[ab]]")]]; 158: math[mi["ab"]]
    ['a ]]> across a value, no > before it', () => html`<math><mi><![CDATA[a${'b'}]]${''}></mi></math>`, 'so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text'],
    // With "" for the value. 115: math[mi[#comment("[CDATA[a]]")]];
    // 158: math[mi["a"]]
    ['a ]]> across the value', () => html`<math><mi><![CDATA[a]]${''}></mi></math>`, 'makes the section, up to the next ]]> a value makes, or else to the end of the markup, text'],
    // Item 91: a ]]> across a value before one in a later part, with "b",
    // "" and "c" for the values. 115:
    // math[mi[#comment("[CDATA[a"),"b]]>"],mi["c]]>"]];
    // 158: math[mi["a>b"],mi["c]]>"]]. With "x" for the second, 158:
    // math[mi["a>bx]]x></mi><mi>c"]]
    ['a ]]> across a value before its own', () => html`<math><mi><![CDATA[a>${'b'}]]${''}></mi><mi>${'c'}]]></mi></math>`, 'so the value lands outside the comment, and newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it'],
    // A ]]> across a value after its own. 115:
    // math[mi[#comment("[CDATA[ab]]")],mi["]]>"]];
    // 158: math[mi["ab"],mi["]]>"]]
    ['its own ]]> before one across a value', () => html`<math><mi><![CDATA[a${'b'}]]></mi><mi>]]${''}></mi></math>`, 'so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text'],
    // Item 91, round 1 of its review: a value that completes a ]]> or has
    // one ends the section before a later part's own. With "]>" for the
    // value, 115: math[mi[#comment("[CDATA[a]]"),b["x"],"]]>"]];
    // 158: math[mi["a",b["x"],"]]>"]]
    ['a value that completes a ]]> before an element and its own', () => html`<math><mi><![CDATA[a]${']>'}<b>x</b>]]></mi></math>`, 'so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it'],
    // With "]>", 115: math[mi[#comment("[CDATA[a]]"),"b]]>"]];
    // 158: math[mi["ab]]>"]]
    ['a value that completes a ]]> before its own', () => html`<math><mi><![CDATA[a]${']>'}b]]></mi></math>`, 'makes the section, up to the next ]]>, one a value makes or else its own, text'],
    // With "x]]>y", 115: math[mi[#comment("[CDATA[ax]]"),"yb]]>"]];
    // 158: math[mi["axyb]]>"]]
    ['a value with a ]]> before its own', () => html`<math><mi><![CDATA[a${'x]]>y'}b]]></mi></math>`, 'makes the section, up to the next ]]>, one a value makes or else its own, text'],
    // No ]]> in a part. With "x]]>y", 115:
    // math[mi[#comment("[CDATA[ax]]"),"y"]]; 158: math[mi["axy"]]. With
    // "x>y", 115: math[mi[#comment("[CDATA[ax"),"y"]];
    // 158: math[mi["ax>y</mi></math>"]]
    ['a value with a ]]> and no ]]> in a part', () => html`<math><mi><![CDATA[a${'x]]>y'}</mi></math>`, 'so the value, up to any > in it, lands in the comment, and newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it'],
  ])('a value in a CDATA section where text is read as HTML throws: %s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('a comment in an element HTML closes at once in a table part throws', () => {
    // Chromium: table[form[],#comment("a")]
    // prettier-ignore
    expect(() => html`<table><form><!--a--></form></table>`).toThrow("a comment in <form>; HTML's parser closes a <form> directly in a table part as soon as it opens, so it must be empty");
  });
});

describe('html end-tag messages name every element HTML closes', () => {
  // What Chromium's parser gives instead is in each case's comment, the same
  // in 158 and 115 (a <template>'s innerHTML, with "x" after the end tag).
  // prettier-ignore
  test.each([
    // The issue's case. svg[foreignObject[clippath[span[]],"x"]]
    ['an HTML element under the one an end tag matches', () => html`<svg><foreignObject><clippath><span></clipPath></span></clippath></foreignObject></svg>`, "<span> is closed by </clipPath>; HTML's parser would close the <span> and the <clippath> there"],
    // div[span[i[]],"x"]
    ['an any-other end tag over an element', () => html`<div><span><i></span></i></span></div>`, "<i> is closed by </span>; HTML's parser would close the <i> and the <span> there"],
    // div[svg[g[]],p[],"x"]
    ['</p> in SVG', () => html`<div><svg><g></p></g></svg></div>`, "<g> is closed by </p>; HTML's parser would close the <g> and the <svg>, then add an empty <p> there"],
    // div[svg[g[]],br[],"x"]
    ['</br> in SVG', () => html`<div><svg><g></br></g></svg></div>`, "<g> is closed by </br>; HTML's parser would close the <g> and the <svg>, then read it as a <br> there"],
    // p[svg[g[]]],"x"
    ['</p> in SVG in a <p>', () => html`<div><p><svg><g></p></g></svg></p></div>`, "<g> is closed by </p>; HTML's parser would close the <g>, the <svg> and the <p> there"],
    // p[math[annotation-xml[]]],"x": a plain <annotation-xml> is closed too
    ['</p> in a plain <annotation-xml> in a <p>', () => html`<div><p><math><annotation-xml></p></annotation-xml></math></p></div>`, "<annotation-xml> is closed by </p>; HTML's parser would close the <annotation-xml>, the <math> and the <p> there"],
    // div[math[annotation-xml[]],br[],"x"]
    ['</br> in a plain <annotation-xml>', () => html`<div><math><annotation-xml></br></annotation-xml></math></div>`, "<annotation-xml> is closed by </br>; HTML's parser would close the <annotation-xml> and the <math>, then read it as a <br> there"],
    // div[math[mi[svg[g[]],p[],"x"]]]: they stop at the <mi>
    ['</p> in SVG in an <mi>', () => html`<div><math><mi><svg><g></p></g></svg></mi></math></div>`, "<g> is closed by </p>; HTML's parser would close the <g> and the <svg>, then add an empty <p> there"],
    // svg[foreignObject[p[],"x"]]: nothing to close first
    ['</p> in a <foreignObject>', () => html`<svg><foreignObject><div></div></p></foreignObject></svg>`, "<foreignObject> is closed by </p>; HTML's parser would add an empty <p> there"],
  ])('%s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // In a cell or caption, HTML closes it before a table end tag it takes.
  // What Chromium's parser gives instead is in each case's comment, the same
  // in 158 and 115.
  // prettier-ignore
  test.each([
    // The review's case. div["x",table[tbody[tr[td[span[]]]]]]
    ['</tr> in a cell', () => html`<div><table><tr><td><span></tr></span></td></tr></table></div>`, "<span> is closed by </tr>; HTML's parser would close the <span>, the <td> and the <tr> there"],
    // div["x",table[tbody[tr[th[]]]]]
    ['</tr> right in a cell', () => html`<div><table><tr><th></tr></th></tr></table></div>`, "<th> is closed by </tr>; HTML's parser would close the <th> and the <tr> there"],
    // div["x",table[tbody[tr[td[span[]]]]]]
    ['</tbody> in a cell', () => html`<div><table><tbody><tr><td><span></tbody></span></td></tr></tbody></table></div>`, "<span> is closed by </tbody>; HTML's parser would close the <span>, the <td>, the <tr> and the <tbody> there"],
    // div[table[tbody[tr[td[span[]]]]],"x"]
    ['</table> in a cell', () => html`<div><table><tr><td><span></table></span></td></tr></table></div>`, "<span> is closed by </table>; HTML's parser would close the <span>, the <td>, the <tr>, the <tbody> and the <table> there"],
    // div["x",table[thead[tr[td[span[]]]]]]
    ['</thead> in a cell in a <thead>', () => html`<div><table><thead><tr><td><span></thead></span></td></tr></thead></table></div>`, "<span> is closed by </thead>; HTML's parser would close the <span>, the <td>, the <tr> and the <thead> there"],
    // div["x",table[tbody[tr[td[svg[g[]]]]]]]
    ['</tr> in SVG in a cell', () => html`<div><table><tr><td><svg><g></tr></g></svg></td></tr></table></div>`, "<g> is closed by </tr>; HTML's parser would close the <g>, the <svg>, the <td> and the <tr> there"],
    // div[table[caption[span[]]],"x"]
    ['</table> in a caption', () => html`<div><table><caption><span></table></span></caption></table></div>`, "<span> is closed by </table>; HTML's parser would close the <span>, the <caption> and the <table> there"],
    // div[table[tbody[tr[td[span["x"]]]]]]: no <thead> in table scope
    ['</thead> in a cell in a <tbody>', () => html`<div><table><tr><td><span></thead></span></td></tr></table></div>`, "<span> is closed by </thead>; HTML's parser would ignore the </thead>"],
    // div[table[caption[span["x"]]]]
    ['</tr> in a caption', () => html`<div><table><caption><span></tr></span></caption></table></div>`, "<span> is closed by </tr>; HTML's parser would ignore the </tr>"],
    // div[table[tbody[tr[td[template[span["x"]]]]]]]
    ['</tr> in a <template> in a cell', () => html`<div><table><tr><td><template><span></tr></span></template></td></tr></table></div>`, "<span> is closed by </tr>; HTML's parser would ignore the </tr>"],
    // div[table[tbody[tr[td[table[caption[span["x"]]]]]]]]
    ['</tr> in a caption in a cell', () => html`<div><table><tr><td><table><caption><span></tr></span></caption></table></td></tr></table></div>`, "<span> is closed by </tr>; HTML's parser would ignore the </tr>"],
  ])('%s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // A </td>, </th> or </caption> closes its element and every element in
  // it, special ones too, if no other cell or caption, table or template
  // comes first. What Chromium's parser gives instead is in each case's
  // comment, the same in 158 and 115.
  // prettier-ignore
  test.each([
    // The review's case. div["x",table[tbody[tr[td[div[]]]]]]
    ['</td> over a <div>', () => html`<div><table><tr><td><div></td>x</div></td></tr></table></div>`, "<div> is closed by </td>; HTML's parser would close the <div> and the <td> there"],
    // div["x",table[tbody[tr[td[ul[li[]]]]]]]
    ['</td> over a <li>', () => html`<div><table><tr><td><ul><li></td>x</li></ul></td></tr></table></div>`, "<li> is closed by </td>; HTML's parser would close the <li>, the <ul> and the <td> there"],
    // div["x",table[tbody[tr[td[button[]]]]]]
    ['</td> over a <button>', () => html`<div><table><tr><td><button></td>x</button></td></tr></table></div>`, "<button> is closed by </td>; HTML's parser would close the <button> and the <td> there"],
    // div["x",p[],table[tbody[tr[td[p[]]]]]]
    ['</td> over a <p>', () => html`<div><table><tr><td><p></td>x</p></td></tr></table></div>`, "<p> is closed by </td>; HTML's parser would close the <p> and the <td> there"],
    // div["x",table[tbody[tr[th[div[]]]]]]
    ['</th> over a <div>', () => html`<div><table><tr><th><div></th>x</div></th></tr></table></div>`, "<div> is closed by </th>; HTML's parser would close the <div> and the <th> there"],
    // div["x",table[caption[div[]]]]
    ['</caption> over a <div>', () => html`<div><table><caption><div></caption>x</div></caption></table></div>`, "<div> is closed by </caption>; HTML's parser would close the <div> and the <caption> there"],
    // div["x",table[tbody[tr[td[select[option[]]]]]]]
    ['</td> over a <select>', () => html`<div><table><tr><td><select><option></td>x</option></select></td></tr></table></div>`, "<option> is closed by </td>; HTML's parser would close the <option>, the <select> and the <td> there"],
    // div[table[tbody[tr[th[div["x"]]]]]]
    ['</td> in a <th>', () => html`<div><table><tr><th><div></td>x</div></th></tr></table></div>`, "<div> is closed by </td>; HTML's parser would ignore the </td>"],
    // div[table[tbody[tr[td[table[caption[div["x"]]]]]]]]
    ['</td> in a caption in a cell', () => html`<div><table><tr><td><table><caption><div></td>x</div></caption></table></td></tr></table></div>`, "<div> is closed by </td>; HTML's parser would ignore the </td>"],
    // div[table[tbody[tr[td[table[tbody[tr[th[div["x"]]]]]]]]]]
    ['</td> in a <th> in a cell', () => html`<div><table><tr><td><table><tr><th><div></td>x</div></th></tr></table></td></tr></table></div>`, "<div> is closed by </td>; HTML's parser would ignore the </td>"],
  ])('%s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  // Outside a <template>, a </form> takes the <form> off the open elements
  // and leaves the elements in it open. What Chromium's parser gives instead
  // is in each case's comment, the same in 158 and 115.
  // prettier-ignore
  test.each([
    // The review's case. div[form[span["x"]]]
    ['</form> over a <span>', () => html`<div><form><span></form></span></form></div>`, "<span> is closed by </form>; HTML's parser would take the <form> off its open elements and leave the <span> open in it, so what follows goes in the <span>"],
    // div[form[div[span["x"]]]]
    ['</form> over two elements', () => html`<div><form><div><span></form></span></div></form></div>`, "<span> is closed by </form>; HTML's parser would take the <form> off its open elements and leave the <div> and the <span> open in it, so what follows goes in the <span>"],
    // div[form[span[p[],"x"]]]
    ['</form> over a <p> in a <span>', () => html`<div><form><span><p></form></p></span></form></div>`, "<p> is closed by </form>; HTML's parser would close the <p>, then take the <form> off its open elements and leave the <span> open in it, so what follows goes in the <span>"],
    // div[form[p[]],"x"]
    ['</form> over a <p>', () => html`<div><form><p></form></p></form></div>`, "<p> is closed by </form>; HTML's parser would close the <p> and the <form> there"],
    // div[form[table[tbody[tr[td[span["x"]]]]]]]: no <form> in scope
    ['</form> in a cell', () => html`<div><form><table><tr><td><span></form></span></td></tr></table></form></div>`, "<span> is closed by </form>; HTML's parser would ignore the </form>"],
    // div[template[form[span[]],"x"]]: in a <template>, it closes them
    ['</form> in a <template>', () => html`<div><template><form><span></form></span></form></template></div>`, "<span> is closed by </form>; HTML's parser would close the <span> and the <form> there"],
  ])('%s', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test('</br> in an <annotation-xml> with an HTML encoding is read as a <br>, as elsewhere in HTML', () => {
    // Chromium: div[math[annotation-xml[br[],"x"]]]
    // prettier-ignore
    expect(() => html`<div><math><annotation-xml encoding="text/html"></br></annotation-xml></math></div>`).toThrow("</br>; a <br> has no end tag");
  });
});

describe('html SVG names at a template root', () => {
  test('get the case HTML gives them in an <svg>', () => {
    // An invented name keeps no capitals, as it isn't in SVG's case table.
    // Chromium (158 and 115), in an <svg>: svg:fefoo, svg:animatefoo,
    // svg:feDropShadow, svg:animateMotion.
    // prettier-ignore
    expect(nsTree(html`<feFoo></feFoo>`)).toBe('svg:fefoo[]');
    // prettier-ignore
    expect(nsTree(html`<animateFoo></animateFoo>`)).toBe('svg:animatefoo[]');
    // prettier-ignore
    expect(nsTree(html`<feDropShadow></feDropShadow>`)).toBe('svg:feDropShadow[]');
    // prettier-ignore
    expect(nsTree(html`<animateMotion />`)).toBe('svg:animateMotion[]');
  });

  test("an end tag's message says what HTML does with an invented name", () => {
    // The issue's case. Chromium, in an <svg>: svg[fefoo[g[]],"x"]
    // prettier-ignore
    expect(() => html`<feFoo><g></feFoo></g></feFoo>`).toThrow("<g> is closed by </feFoo>; HTML's parser would close the <g> and the <feFoo> there");
  });

  // A root SVG name in any case is the element Chromium's parser (158 and
  // 115) makes of it in an <svg>: each tree is what a <template>'s innerHTML
  // gives the same markup after an <svg>. A name that is HTML's and SVG's
  // stays HTML at the root where its lower-case form does (<A>, <Style>); a
  // root <title> or <image> is SVG, so <Title> and <Image> are too. An
  // invented name is SVG only written as feFoo or animateFoo.
  // prettier-ignore
  test.each([
    // The issue's case.
    ['<FeGaussianBlur>', () => html`<FeGaussianBlur stdDeviation="2"></FeGaussianBlur>`, 'svg:feGaussianBlur[]'],
    ['<fegaussianblur>', () => html`<fegaussianblur></fegaussianblur>`, 'svg:feGaussianBlur[]'],
    ['<CLIPPATH>', () => html`<CLIPPATH></CLIPPATH>`, 'svg:clipPath[]'],
    ['<foreignobject>', () => html`<foreignobject></foreignobject>`, 'svg:foreignObject[]'],
    ['<altglyph>', () => html`<altglyph></altglyph>`, 'svg:altGlyph[]'],
    ['<ANIMATEMOTION />', () => html`<ANIMATEMOTION />`, 'svg:animateMotion[]'],
    ['<Animate>', () => html`<Animate></Animate>`, 'svg:animate[]'],
    ['<G> with a <Rect /> in it', () => html`<G><Rect /></G>`, 'svg:g[svg:rect[]]'],
    ['<Title>', () => html`<Title>x</Title>`, 'svg:title["x"]'],
    ['<Image>', () => html`<Image></Image>`, 'svg:image[]'],
    ['<A>', () => html`<A></A>`, 'a[]'],
    ['<Style>', () => html`<Style></Style>`, 'style[]'],
    ['<FEFOO>', () => html`<FEFOO></FEFOO>`, 'fefoo[]'],
    ['<feature>', () => html`<feature></feature>`, 'feature[]'],
  ])('%s at the root is named as HTML names it in an <svg>', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  test('a root SVG name in another case gets SVG attribute names', () => {
    // Chromium, in an <svg>: svg:feGaussianBlur{stdDeviation="2"}
    // prettier-ignore
    const el = html`<FeGaussianBlur stddeviation="2"></FeGaussianBlur>`;
    expect(el.attributes[0]?.name).toBe('stdDeviation');
  });

  test('an SVG name in another case inside an HTML element is HTML', () => {
    // Chromium: div[rect[],title["x"]]
    // prettier-ignore
    expect(nsTree(html`<div><Rect></Rect><Title>x</Title></div>`)).toBe('div[rect[],title["x"]]');
    // prettier-ignore
    expect(() => html`<div><Rect /></div>`).toThrow("<Rect /> is not closed; HTML's parser ignores the / in it, as <Rect> isn't a void element, so write <Rect></Rect>, or put it in an <svg>, where it is SVG");
    // prettier-ignore
    expect(() => html`<div><Image></Image></div>`).toThrow("<Image> in <div>; HTML's parser makes an <img> of it outside an <svg>, so write <img>");
  });
});

describe('html lowercases only A to Z in a tag name', () => {
  // HTML's tokenizer lowercases A to Z in a tag name and nothing else, so a
  // Kelvin sign (U+212A) or an Ä stays. Each tree is what Chromium's parser
  // (158 and 115) gives the same markup in a <template>'s innerHTML.
  const kelvin = '\u212a';
  test.each([
    // Chromium: div[linK["x"]]
    [`<div><lin${kelvin}>x</lin${kelvin}></div>`, `div[lin${kelvin}["x"]]`],
    // Chromium: div[tracK["x"]]
    [`<div><trac${kelvin}>x</trac${kelvin}></div>`, `div[trac${kelvin}["x"]]`],
    // Chromium: svg[masK["x"]]
    [
      `<svg><mas${kelvin}>x</mas${kelvin}></svg>`,
      `svg:svg[svg:mas${kelvin}["x"]]`,
    ],
    // Chromium: svg[rÄ[]]
    ['<svg><rÄ></rÄ></svg>', 'svg:svg[svg:rÄ[]]'],
    // Chromium: math[mÄ[]]
    ['<math><mÄ></mÄ></math>', 'math:math[math:mÄ[]]'],
  ])('%s', (markup, expected) => {
    const strings = Object.assign([markup], { raw: [markup] });
    expect(nsTree(html(strings))).toBe(expected);
  });

  test('a name with a Kelvin sign is not a void element, nor is a stray end tag with it', () => {
    const kelvin = '\u212a';
    // A </linK> where no linK is open is no void element's end tag, which
    // HTML would ignore, but another element's. Chromium: div["x"]
    const markup = `<div>x</lin${kelvin}></div>`;
    expect(() => html(Object.assign([markup], { raw: [markup] }))).toThrow(
      `<div> is closed by </lin${kelvin}>; HTML's parser would ignore the </lin${kelvin}>`
    );
    // A <linK /> is no void element, so its / is ignored.
    const selfClosed = `<div><lin${kelvin} /></div>`;
    expect(() =>
      html(Object.assign([selfClosed], { raw: [selfClosed] }))
    ).toThrow(`<lin${kelvin} /> is not closed`);
  });
});

describe('html NUL characters', () => {
  // Each tree is what Chromium's parser gives the same markup in a
  // <template>'s innerHTML (158 and 115): HTML drops a NUL in text, and
  // makes it a U+FFFD in raw text, SVG or MathML text, attributes and
  // comments. A value is not markup, and keeps its NUL.
  // prettier-ignore
  test.each([
    ['text', () => html`<div>a\0b</div>`, 'div["ab"]'],
    ['text of only a NUL', () => html`<div>\0</div>`, 'div[]'],
    ['text in a <foreignObject>', () => html`<svg><foreignObject>a\0b</foreignObject></svg>`, 'svg:svg[svg:foreignObject["ab"]]'],
    ['text in an <mi>', () => html`<math><mi>a\0b</mi></math>`, 'math:math[math:mi["ab"]]'],
    ['text in a table', () => html`<table>\0<tr></tr></table>`, 'table[tbody[tr[]]]'],
    ['text in a <template>', () => html`<div><template>a\0b</template></div>`, 'div[template["ab"]]'],
    ['a NUL before a <pre>\'s line break', () => html`<pre>\0\nx</pre>`, 'pre["x"]'],
    ['text in SVG', () => html`<svg><text>a\0b</text></svg>`, 'svg:svg[svg:text["a\ufffdb"]]'],
    ['a <textarea>', () => html`<div><textarea>a\0b</textarea></div>`, 'div[textarea["a\ufffdb"]]'],
    ['an <xmp>', () => html`<div><xmp>a\0b</xmp></div>`, 'div[xmp["a\ufffdb"]]'],
    ['a comment', () => html`<div><!--a\0b--></div>`, 'div[#comment("a\ufffdb")]'],
    ['a value', () => html`<div>a${'\0'}b</div>`, 'div["a","\\u0000","b"]'],
  ])('%s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  // A NUL ends a character reference, as HTML's tokenizer reads one before
  // it drops the NUL. Chromium (158 and 115) gives each div's text.
  test.each([
    ['&am\0p;', '&amp;'],
    ['&#6\x005;', '\x065;'],
    ['&\0amp;', '&amp;'],
    ['&not\0in;', '¬in;'],
  ])('a NUL in %s does not join a character reference', (s, expected) => {
    const strings = [`<div>${s}</div>`] as unknown as TemplateStringsArray;
    expect(html(strings).textContent).toBe(expected);
  });

  test("a name an older browser's setAttribute() refuses is set as HTML's parser makes it", () => {
    // Chromium 115's setAttribute() refuses a name that isn't an XML name,
    // which its parser makes: <div a\0b @x ✓> has a�b, @x and ✓ in 158 and
    // 115. happy-dom accepts them, so this refuses them as 115 does, but on
    // the <i> html parses to take the attribute from, as happy-dom's parser
    // sets attributes with setAttribute(). happy-dom's parser drops ✓ and
    // splits a�b, so only @x is set here; a name the parse doesn't give
    // back throws.
    const setAttribute = Element.prototype.setAttribute;
    const spy = vi
      .spyOn(Element.prototype, 'setAttribute')
      .mockImplementation(function (
        this: Element,
        name: string,
        value: string
      ) {
        if (this.localName !== 'i' && !/^[A-Za-z_][\w.:-]*$/.test(name)) {
          throw new DOMException('not a valid name', 'InvalidCharacterError');
        }
        setAttribute.call(this, name, value);
      });
    try {
      // prettier-ignore
      const div = html`<div @X=${'1'} @y class="c"></div>`;
      expect([...div.attributes].map((a) => [a.name, a.value])).toEqual([
        ['@x', '1'],
        ['@y', ''],
        ['class', 'c'],
      ]);
      // prettier-ignore
      const g = html`<svg><g @x="2"></g></svg>`.firstChild as Element;
      expect(g.getAttribute('@x')).toBe('2');
      // prettier-ignore
      expect(() => html`<div ✓></div>`).toThrow("html: the attribute ✓= in <div>; HTML's parser makes it, but this browser's setAttribute() refuses the name");
      // HTML's whitespace is ASCII, so a U+00A0 or U+2028 in a name takes
      // the same path, not a raw DOMException (happy-dom's parser may split
      // the name, which then throws html's own error).
      for (const name of ['a\u00a0b', 'a\u2028b']) {
        const strings = [
          `<div ${name}="v"></div>`,
        ] as unknown as TemplateStringsArray;
        try {
          expect(html(strings).getAttribute(name)).toBe('v');
        } catch (error) {
          expect(error).not.toBeInstanceOf(DOMException);
          expect((error as Error).message).toContain(
            `html: the attribute ${name}=`
          );
        }
      }
    } finally {
      spy.mockRestore();
    }
  });

  // A NUL in a tag name is a U+FFFD, as HTML's tokenizer replaces it. Each
  // tree is what Chromium's parser (158 and 115) gives the same markup in a
  // <template>'s innerHTML.
  // prettier-ignore
  test.each([
    // The issue's case.
    ['a root element', () => html`<di\0v></di\0v>`, 'di\ufffdv[]'],
    ['an element in a <div>', () => html`<div><sp\0an>x</sp\0an></div>`, 'div[sp\ufffdan["x"]]'],
    ['a name in capitals', () => html`<div><DI\0V></di\0v></div>`, 'div[di\ufffdv[]]'],
    ['an element after the name', () => html`<div><b\0>x</b\0></div>`, 'div[b\ufffd["x"]]'],
    ['an SVG element', () => html`<svg><re\0ct></re\0ct></svg>`, 'svg:svg[svg:re\ufffdct[]]'],
    ['a MathML element', () => html`<math><m\0i></m\0i></math>`, 'math:math[math:m\ufffdi[]]'],
    ['a custom element name', () => html`<div><x-\0></x-\0></div>`, 'div[x-\ufffd[]]'],
  ])('a NUL in a tag name is a U+FFFD: %s', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  // What Chromium's parser gives instead is in each case's comment, the same
  // in 158 and 115.
  // prettier-ignore
  test.each([
    // div[sp�an["x"]]: </span> isn't its end tag
    ['an end tag without the NUL', () => html`<div><sp\0an>x</span></div>`, "<sp\ufffdan> is closed by </span>; HTML's parser would ignore the </span>"],
    // div[i["x"]]: </i�> is ignored
    ['a NUL in an end tag only', () => html`<div><i>x</i\0></div>`, "<i> is closed by </i\ufffd>; HTML's parser would ignore the </i\ufffd>"],
    // div[br�[]]: not a void element
    ['<br\0>', () => html`<div><br\0></div>`, "<br\ufffd> is closed by </div>; HTML's parser would close the <br\ufffd> and the <div> there"],
    // div[#comment("�b")]
    ['</\0b>', () => html`<div></\0b></div>`, `</\ufffdb> is not supported; HTML's parser makes it a comment with the text "\ufffdb"`],
  ])('a NUL in a tag name: %s throws', (_, build, message) => {
    expect(build).toThrow(message);
  });

  test("an element name an older browser's createElement() refuses is made as HTML's parser makes it", () => {
    // Chromium 115's createElement() and createElementNS() refuse a name
    // that isn't an XML name, which its parser makes: <di\0v> is a di�v and
    // <a<b> an a<b in 158 and 115. happy-dom accepts them, so this refuses
    // them as 115 does, but in the parse of the <template> html takes the
    // element from.
    const owner = (object: object, key: string): object => {
      let proto = object;
      while (!Object.prototype.hasOwnProperty.call(proto, key)) {
        proto = Object.getPrototypeOf(proto) as object;
      }
      return proto;
    };
    const documentProto = owner(document, 'createElement') as Document;
    const templateProto = owner(
      document.createElement('template'),
      'innerHTML'
    ) as HTMLTemplateElement;
    const createElement = documentProto.createElement;
    const createElementNS = documentProto.createElementNS;
    const setInnerHTML = Object.getOwnPropertyDescriptor(
      templateProto,
      'innerHTML'
    )!.set!;
    let parsing = false;
    const refuse = (name: string) => {
      if (!parsing && !/^[A-Za-z_][\w.:-]*$/.test(name)) {
        throw new DOMException('not a valid name', 'InvalidCharacterError');
      }
    };
    const spies = [
      vi.spyOn(templateProto, 'innerHTML', 'set').mockImplementation(function (
        this: Element,
        markup: string
      ) {
        parsing = true;
        try {
          setInnerHTML.call(this, markup);
        } finally {
          parsing = false;
        }
      }),
      vi.spyOn(documentProto, 'createElement').mockImplementation(function (
        this: Document,
        name: string,
        options?: ElementCreationOptions
      ) {
        refuse(name);
        return createElement.call(this, name, options);
      }),
      vi.spyOn(documentProto, 'createElementNS').mockImplementation(function (
        this: Document,
        ns: string | null,
        name: string
      ) {
        refuse(name);
        return createElementNS.call(this, ns, name);
      } as typeof createElementNS),
    ];
    // The spies refuse such a name outside a parse.
    expect(() => document.createElement('a<b')).toThrow(DOMException);
    try {
      // prettier-ignore
      expect(nsTree(html`<div><di\0v class="c">x</di\0v><a<b></a<b></div>`)).toBe('div[di\ufffdv["x"],a<b[]]');
      // prettier-ignore
      expect(html`<div><di\0v class="c"></di\0v></div>`.firstElementChild!.getAttribute('class')).toBe('c');
      // prettier-ignore
      expect(nsTree(html`<svg><re\0ct></re\0ct></svg>`)).toBe('svg:svg[svg:re\ufffdct[]]');
      // happy-dom's parser makes no MathML element, so the fallback throws
      // html's own error for one, where Chromium 115 gives math[m�i].
      // prettier-ignore
      expect(() => html`<math><m\0i></m\0i></math>`).toThrow("html: the element <m\ufffdi>; HTML's parser makes it, but this browser's createElement() refuses the name");
      // prettier-ignore
      expect(html`<div><di\0v is="x-y"></di\0v></div>`.firstElementChild!.getAttribute('is')).toBe('x-y');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test('an SVG or MathML name with a : is a local name with no prefix, as HTML makes it', () => {
    // HTML's parser makes the whole name the local name, with no prefix:
    // in Chromium (158 and 115), <svg><a:b> has the local name "a:b". Its
    // createElementNS() splits the name into the prefix "a" and the local
    // name "b" (158), or refuses it (115, and xml:foo in both), so html
    // takes the element from a parse. happy-dom's parser splits the name
    // too, so html throws its own error here.
    // prettier-ignore
    expect(() => html`<svg><a:b>x</a:b></svg>`).toThrow('html: the element <a:b>; HTML\'s parser makes it with the local name "a:b" and no prefix, but this browser makes another element of the name');
    // With a parse that gives what Chromium's does, html takes the element
    // from it.
    const owner = (object: object, key: string): object => {
      let proto = object;
      while (!Object.prototype.hasOwnProperty.call(proto, key)) {
        proto = Object.getPrototypeOf(proto) as object;
      }
      return proto;
    };
    const templateProto = owner(
      document.createElement('template'),
      'innerHTML'
    ) as HTMLTemplateElement;
    const setInnerHTML = Object.getOwnPropertyDescriptor(
      templateProto,
      'innerHTML'
    )!.set!;
    const spy = vi
      .spyOn(templateProto, 'innerHTML', 'set')
      .mockImplementation(function (this: HTMLTemplateElement, markup) {
        setInnerHTML.call(this, markup);
        const match = /^<(svg|math)><([^>]*)>$/.exec(markup);
        const child = this.content.firstChild?.firstChild;
        if (match && child) {
          const ns = match[1] === 'svg' ? SVG : MATHML;
          for (const [key, value] of [
            ['namespaceURI', ns],
            ['localName', match[2]],
            ['prefix', null],
          ] as const) {
            Object.defineProperty(child, key, { value });
          }
        }
      });
    try {
      // prettier-ignore
      const cases: [Element, string][] = [
        [html`<svg><a:b>x</a:b></svg>`, 'svg:a:b'],
        [html`<svg><a\0:b>x</a\0:b></svg>`, 'svg:a\ufffd:b'],
        [html`<svg><xml:foo>x</xml:foo></svg>`, 'svg:xml:foo'],
        [html`<math><a:b>x</a:b></math>`, 'math:a:b'],
        [html`<math><a\0:b>x</a\0:b></math>`, 'math:a\ufffd:b'],
      ];
      for (const [built, name] of cases) {
        const el = built.firstElementChild!;
        expect(el.prefix).toBe(null);
        expect(nsTree(el)).toBe(`${name}["x"]`);
      }
    } finally {
      spy.mockRestore();
    }
  });

  test('a NUL in an attribute is a U+FFFD, in its name too', () => {
    // prettier-ignore
    const el = html`<div a="1\0" b='2\0' c=3\0 d=4\0${'x'} e\0f></div>`;
    expect([...el.attributes].map((a) => [a.name, a.value])).toEqual([
      ['a', '1\ufffd'],
      ['b', '2\ufffd'],
      ['c', '3\ufffd'],
      ['d', '4\ufffdx'],
      ['e\ufffdf', ''],
    ]);
    // A value keeps its NUL.
    // prettier-ignore
    expect(html`<div a=${'\0'}></div>`.getAttribute('a')).toBe('\0');
  });
});

describe('html < that starts no tag', () => {
  // HTML reads a < that no ASCII letter, /, ! or ? follows as text. Each
  // tree is what Chromium's parser (158 and 115) gives the same markup in a
  // <template>'s innerHTML.
  // prettier-ignore
  test.each([
    // The issue's case.
    ['<Äb>', () => html`<div><Äb>x</div>`, 'div["<Äb>x"]'],
    ['<1>', () => html`<div><1>x</div>`, 'div["<1>x"]'],
    ['< x>', () => html`<div>< x>y</div>`, 'div["< x>y"]'],
    ['<->', () => html`<div><->x</div>`, 'div["<->x"]'],
    ['<>', () => html`<div><>x</div>`, 'div["<>x"]'],
    ['a <= b', () => html`<div>a <= b</div>`, 'div["a <= b"]'],
    ['1 < 2', () => html`<div>1 < 2</div>`, 'div["1 < 2"]'],
    ['a < right before an end tag', () => html`<div>a<</div>`, 'div["a<"]'],
    ['a < before a tag', () => html`<div><<b>x</b></div>`, 'div["<",b["x"]]'],
    ['text on both sides', () => html`<div>a<1>b<i>c</i></div>`, 'div["a<1>b",i["c"]]'],
    ['a < in a <pre>', () => html`<pre><1>\nx</pre>`, 'pre["<1>\\nx"]'],
    ['a < in SVG', () => html`<svg><1></svg>`, 'svg:svg["<1>"]'],
    ['a < in an <mi>', () => html`<math><mi><1></mi></math>`, 'math:math[math:mi["<1>"]]'],
    // A NUL right after the < is a U+FFFD; a NUL anywhere else in text is
    // dropped.
    ['a NUL after the <', () => html`<div>a<\0b>x</div>`, 'div["a<�b>x"]'],
    ['two NULs after the <', () => html`<div><\0\0x</div>`, 'div["<�x"]'],
    ['a NUL after < and a space', () => html`<div>< \0x</div>`, 'div["< x"]'],
  ])('%s is text', (_, build, expected) => {
    expect(nsTree(build())).toBe(expected);
  });

  test('a < before a value is text, and the value a node of its own', () => {
    // Chromium gives div["< b"] and div["a<1b"] for the markup with the
    // value written in; a value is a node, as in a${v}b.
    expect(nsTree(html`<div>< ${'b'}</div>`)).toBe('div["< ","b"]');
    expect(nsTree(html`<div>a<1${'b'}</div>`)).toBe('div["a<1","b"]');
  });

  test('a < at the end of the markup is text', () => {
    // Chromium: div["a<"], and div[],"<"
    // prettier-ignore
    expect(() => html`<div>a<`).toThrow('<div> is not closed');
    // prettier-ignore
    expect(() => html`<div></div><`).toThrow('the template must have one root element');
    // prettier-ignore
    expect(() => html`<div>a</`).toThrow('<div> is not closed');
  });

  test('a < right before a value throws, as in lit, and says to write &lt;', () => {
    // prettier-ignore
    expect(() => html`<div>a<${'b'}</div>`).toThrow('a tag or component from a value (<${…}>) is not supported; for a < before a value as text, write &lt;');
  });

  test('text a < starts in a table throws, as HTML moves it out', () => {
    // Chromium: "<1>",table[]
    // prettier-ignore
    expect(() => html`<table><1></table>`).toThrow(`text "<1>" in <table>; HTML's parser would move it out of the table`);
  });
});
