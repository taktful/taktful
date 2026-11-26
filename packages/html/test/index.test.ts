import { describe, expect, test } from 'vitest';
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

  test('whitespace with a line break at either end of a text is dropped, other whitespace kept', () => {
    // prettier-ignore
    const el = html`
      <p>
        <b>one</b> <i>two</i>
        three ${'four'}
        five
      </p>
    `;
    expect(el.innerHTML).toBe('<b>one</b> <i>two</i>three fourfive');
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
    ['mixed quoted', () => html`<div class="a ${'b'}"></div>`, 'class= mixes text and a value'],
    ['mixed after', () => html`<div class="${'a'} b"></div>`, 'class= mixes'],
    ['mixed bare', () => html`<div class=a${'b'}></div>`, 'class= mixes'],
    ['two values', () => html`<div class=${'a'}${'b'}></div>`, 'class= mixes'],
    ['value in tag', () => html`<div ${'x'}></div>`, 'whole attribute value'],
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
});
