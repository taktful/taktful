import {
  expect,
  markup,
  parse,
  same,
  test,
  throws,
  tpl,
  type Template,
} from './support.ts';

// html builds what HTML's parser builds, in Chromium 158 and in Chrome 115
// (vMix's Chromium), or throws a message that says what HTML does. Each
// case here builds a template with html in the browser and parses the same
// markup, with the values written in, in a <template> there, and the two
// trees must be the same. A tree written in a case is the one both
// browsers give; it guards against html and the parse agreeing on
// something else. A case that throws checks the message, and the tree the
// message says the browser makes.

type Within = '' | 'svg' | 'math';

/** Cases that build what the browser's parser builds, by name. */
function sameAsParsed(cases: [string, Template, string, Within?][]) {
  for (const [name, template, expected, within] of cases) {
    test(name, async ({ harness }) => {
      expect(await same(harness, template, within)).toBe(expected);
    });
  }
}

/**
 * Cases that throw, by name: the message has `message` in it, and the
 * browser's parser makes `tree` of the markup, as the message says, in
 * Chromium 158 and 115 alike.
 */
function throwsAsParsed(cases: [string, Template, string, string][]) {
  for (const [name, template, message, tree] of cases) {
    test(name, async ({ harness }) => {
      await throws(harness, template, message);
      expect(await parse(harness, markup(template))).toBe(tree);
    });
  }
}

test.describe('item 88: a colon name in SVG or MathML', () => {
  // HTML's parser makes the whole name the local name, with no prefix;
  // createElementNS() splits it, or refuses it with a U+FFFD in 115, so
  // html takes the element from a <template> parse. The tree writes a prefix as
  // prefix|name, so svg:a:b is the local name "a:b" and no prefix.
  // prettier-ignore
  sameAsParsed([
    ['<svg><a:b>', tpl`<svg><a:b>x</a:b></svg>`, 'svg:svg[svg:a:b["x"]]'],
    ['<svg><a\\0:b>', tpl`<svg><a\0:b>x</a\0:b></svg>`, 'svg:svg[svg:a\ufffd:b["x"]]'],
    ['<svg><xml:foo>', tpl`<svg><xml:foo>x</xml:foo></svg>`, 'svg:svg[svg:xml:foo["x"]]'],
    ['<math><a:b>', tpl`<math><a:b>x</a:b></math>`, 'math:math[math:a:b["x"]]'],
    ['<math><a\\0:b>', tpl`<math><a\0:b>x</a\0:b></math>`, 'math:math[math:a\ufffd:b["x"]]'],
    ['<svg><a:b> with a colon attribute', tpl`<svg><a:b c:d="1">x</a:b></svg>`, 'svg:svg[svg:a:b{c:d="1"}["x"]]'],
    ['<svg><a:b> in a <div>', tpl`<div><svg><a:b></a:b><g></g></svg></div>`, 'div[svg:svg[svg:a:b[],svg:g[]]]'],
    ['<svg><a:b> with a value in it', tpl`<svg><a:b>${'x'}</a:b></svg>`, 'svg:svg[svg:a:b["x"]]'],
    ['an HTML <a:b>', tpl`<div><a:b>x</a:b></div>`, 'div[a:b["x"]]'],
  ]);
});

test.describe('item 86: a root SVG name in any case is named as HTML names it in an <svg>', () => {
  // Compared with the same markup parsed in an <svg>.
  // prettier-ignore
  sameAsParsed([
    ['<FeGaussianBlur>', tpl`<FeGaussianBlur stdDeviation="2"></FeGaussianBlur>`, 'svg:feGaussianBlur{stdDeviation="2"}[]', 'svg'],
    ['<FeGaussianBlur stddeviation>', tpl`<FeGaussianBlur stddeviation="2"></FeGaussianBlur>`, 'svg:feGaussianBlur{stdDeviation="2"}[]', 'svg'],
    ['<fegaussianblur>', tpl`<fegaussianblur></fegaussianblur>`, 'svg:feGaussianBlur[]', 'svg'],
    ['<CLIPPATH>', tpl`<CLIPPATH></CLIPPATH>`, 'svg:clipPath[]', 'svg'],
    ['<foreignobject>', tpl`<foreignobject></foreignobject>`, 'svg:foreignObject[]', 'svg'],
    ['<altglyph>', tpl`<altglyph></altglyph>`, 'svg:altGlyph[]', 'svg'],
    ['<ANIMATEMOTION />', tpl`<ANIMATEMOTION />`, 'svg:animateMotion[]', 'svg'],
    ['<Animate>', tpl`<Animate></Animate>`, 'svg:animate[]', 'svg'],
    ['<G> with a <Rect />', tpl`<G><Rect /></G>`, 'svg:g[svg:rect[]]', 'svg'],
    ['<Title>', tpl`<Title>x</Title>`, 'svg:title["x"]', 'svg'],
    ['<Image>', tpl`<Image></Image>`, 'svg:image[]', 'svg'],
    ['<g> with whitespace around it', tpl`
      <g>${'x'}</g>
    `, 'svg:g["x"]', 'svg'],
  ]);

  // A name that is HTML's and SVG's stays HTML at the root where its
  // lower-case form does, and an invented name is SVG only written as
  // feFoo or animateFoo: compared with the markup parsed as HTML.
  // prettier-ignore
  sameAsParsed([
    ['<A>', tpl`<A></A>`, 'a[]'],
    ['<Style>', tpl`<Style></Style>`, 'style[]'],
    ['<FEFOO>', tpl`<FEFOO></FEFOO>`, 'fefoo[]'],
    ['<feature>', tpl`<feature></feature>`, 'feature[]'],
    ['an SVG name in another case in a <div>', tpl`<div><Rect></Rect><Title>x</Title></div>`, 'div[rect[],title["x"]]'],
  ]);
});

test.describe('item 86: only A to Z are lowercased in a tag name', () => {
  // A Kelvin sign (U+212A) or an Ä stays as written.
  // prettier-ignore
  sameAsParsed([
    ['<lin\u212a> with a Kelvin sign', tpl`<div><lin\u212a>x</lin\u212a></div>`, 'div[lin\u212a["x"]]'],
    ['<lin\u212a> with a Kelvin sign at the root', tpl`<lin\u212a>x</lin\u212a>`, 'lin\u212a["x"]'],
    ['<trac\u212a> with a Kelvin sign', tpl`<div><trac\u212a>x</trac\u212a></div>`, 'div[trac\u212a["x"]]'],
    ['<mas\u212a> with a Kelvin sign in an <svg>', tpl`<svg><mas\u212a>x</mas\u212a></svg>`, 'svg:svg[svg:mas\u212a["x"]]'],
    ['<rÄ> in an <svg>', tpl`<svg><rÄ></rÄ></svg>`, 'svg:svg[svg:rÄ[]]'],
    ['<mÄ> in a <math>', tpl`<math><mÄ></mÄ></math>`, 'math:math[math:mÄ[]]'],
  ]);

  // prettier-ignore
  throwsAsParsed([
    ['a stray </lin\u212a> is no void element\'s end tag', tpl`<div>x</lin\u212a></div>`, "<div> is closed by </lin\u212a>; HTML's parser would ignore the </lin\u212a>", 'div["x"]'],
  ]);
});

test.describe('item 87: a < that no letter follows is text', () => {
  // prettier-ignore
  sameAsParsed([
    ['<Äb>', tpl`<div><Äb>x</div>`, 'div["<Äb>x"]'],
    ['<1>', tpl`<div><1>x</div>`, 'div["<1>x"]'],
    ['< x>', tpl`<div>< x>y</div>`, 'div["< x>y"]'],
    ['<->', tpl`<div><->x</div>`, 'div["<->x"]'],
    ['<>', tpl`<div><>x</div>`, 'div["<>x"]'],
    ['a <= b', tpl`<div>a <= b</div>`, 'div["a <= b"]'],
    ['1 < 2', tpl`<div>1 < 2</div>`, 'div["1 < 2"]'],
    ['a < right before an end tag', tpl`<div>a<</div>`, 'div["a<"]'],
    ['a < before a tag', tpl`<div><<b>x</b></div>`, 'div["<",b["x"]]'],
    ['text on both sides', tpl`<div>a<1>b<i>c</i></div>`, 'div["a<1>b",i["c"]]'],
    ['a < in a <pre>', tpl`<pre><1>\nx</pre>`, 'pre["<1>\\nx"]'],
    ['a < in SVG', tpl`<svg><1></svg>`, 'svg:svg["<1>"]'],
    ['a < in an <mi>', tpl`<math><mi><1></mi></math>`, 'math:math[math:mi["<1>"]]'],
    ['a NUL after the <', tpl`<div>a<\0b>x</div>`, 'div["a<\ufffdb>x"]'],
    ['two NULs after the <', tpl`<div><\0\0x</div>`, 'div["<\ufffdx"]'],
    ['a NUL after < and a space', tpl`<div>< \0x</div>`, 'div["< x"]'],
    ['a < before a value', tpl`<div>< ${'b'}</div>`, 'div["< b"]'],
    ['a < and a digit before a value', tpl`<div>a<1${'b'}</div>`, 'div["a<1b"]'],
  ]);

  // prettier-ignore
  throwsAsParsed([
    ['text a < starts in a table', tpl`<table><1></table>`, `text "<1>" in <table>; HTML's parser would move it out of the table`, '"<1>",table[]'],
  ]);
});

test.describe('item 88: a NUL in a tag name is a U+FFFD', () => {
  // prettier-ignore
  sameAsParsed([
    ['a root element', tpl`<di\0v></di\0v>`, 'di\ufffdv[]'],
    ['an element in a <div>', tpl`<div><sp\0an>x</sp\0an></div>`, 'div[sp\ufffdan["x"]]'],
    ['a name in capitals', tpl`<div><DI\0V></di\0v></div>`, 'div[di\ufffdv[]]'],
    ['a NUL after the name', tpl`<div><b\0>x</b\0></div>`, 'div[b\ufffd["x"]]'],
    ['an SVG element', tpl`<svg><re\0ct></re\0ct></svg>`, 'svg:svg[svg:re\ufffdct[]]'],
    ['a MathML element', tpl`<math><m\0i></m\0i></math>`, 'math:math[math:m\ufffdi[]]'],
    ['a custom element name', tpl`<div><x-\0></x-\0></div>`, 'div[x-\ufffd[]]'],
  ]);

  // prettier-ignore
  throwsAsParsed([
    ['an end tag without the NUL', tpl`<div><sp\0an>x</span></div>`, "<sp\ufffdan> is closed by </span>; HTML's parser would ignore the </span>", 'div[sp\ufffdan["x"]]'],
    ['a NUL in an end tag only', tpl`<div><i>x</i\0></div>`, "<i> is closed by </i\ufffd>; HTML's parser would ignore the </i\ufffd>", 'div[i["x"]]'],
    ['<br\\0> is no void element', tpl`<div><br\0></div>`, "<br\ufffd> is closed by </div>; HTML's parser would close the <br\ufffd> and the <div> there", 'div[br\ufffd[]]'],
    ['</\\0b>', tpl`<div></\0b></div>`, `</\ufffdb> is not supported; HTML's parser makes it a comment with the text "\ufffdb"`, 'div[#comment("\ufffdb")]'],
  ]);
});

test.describe('names the DOM refuses, made as HTML makes them', () => {
  // Chrome 115's createElement() and setAttribute() refuse a name that
  // isn't an XML name, which its parser makes; html then takes the element
  // or attribute from a <template> parse (items 88 and before).
  // prettier-ignore
  sameAsParsed([
    ['element names with a U+FFFD and a <', tpl`<div><di\0v class="c">x</di\0v><a<b></a<b></div>`, 'div[di\ufffdv{class="c"}["x"],a<b[]]'],
    ['an element name with a U+FFFD and is=', tpl`<div><di\0v is="x-y"></di\0v></div>`, 'div[di\ufffdv{is="x-y"}[]]'],
    ['attribute names with an @', tpl`<div @X=${'1'} @y class="c"></div>`, 'div{@x="1" @y="" class="c"}[]'],
    ['an attribute name with an @ in SVG', tpl`<svg><g @x="2"></g></svg>`, 'svg:svg[svg:g{@x="2"}[]]'],
    ['an attribute name ✓', tpl`<div ✓></div>`, 'div{✓=""}[]'],
    ['an attribute name with a U+00A0', tpl`<div a\u00a0b="v"></div>`, 'div{a\u00a0b="v"}[]'],
    ['an attribute name with a U+2028', tpl`<div a\u2028b="v"></div>`, 'div{a\u2028b="v"}[]'],
    ['NULs in attributes', tpl`<div a="1\0" b='2\0' c=3\0 d=4\0${'x'} e\0f></div>`, 'div{a="1\ufffd" b="2\ufffd" c="3\ufffd" d="4\ufffdx" e\ufffdf=""}[]'],
  ]);

  // What the DOM's methods make of such names: the element or attribute's
  // name, prefix|local name, or "refused".
  test("Chrome 115's DOM refuses them, newer Chromium's makes them", async ({
    harness,
    major,
  }) => {
    const made = await harness.evaluate(() => {
      const SVG = 'http://www.w3.org/2000/svg';
      const name = (make: () => Element | Attr | null | undefined) => {
        try {
          const node = make()!;
          return node.prefix === null
            ? node.localName
            : `${node.prefix}|${node.localName}`;
        } catch {
          return 'refused';
        }
      };
      const attribute = (n: string) => () => {
        const div = document.createElement('div');
        div.setAttribute(n, '');
        return div.attributes[0];
      };
      return {
        'createElement(di\ufffdv)': name(() =>
          document.createElement('di\ufffdv')
        ),
        'createElement(a<b)': name(() => document.createElement('a<b')),
        'createElementNS(svg, a:b)': name(() =>
          document.createElementNS(SVG, 'a:b')
        ),
        'createElementNS(svg, a\ufffd:b)': name(() =>
          document.createElementNS(SVG, 'a\ufffd:b')
        ),
        'setAttribute(@x)': name(attribute('@x')),
        'setAttribute(\u2713)': name(attribute('\u2713')),
        'setAttribute(a\ufffdb)': name(attribute('a\ufffdb')),
      };
    });
    expect(made).toEqual(
      major === 115
        ? {
            'createElement(di\ufffdv)': 'refused',
            'createElement(a<b)': 'refused',
            'createElementNS(svg, a:b)': 'a|b',
            'createElementNS(svg, a\ufffd:b)': 'refused',
            'setAttribute(@x)': 'refused',
            'setAttribute(\u2713)': 'refused',
            'setAttribute(a\ufffdb)': 'refused',
          }
        : {
            'createElement(di\ufffdv)': 'di\ufffdv',
            'createElement(a<b)': 'a<b',
            'createElementNS(svg, a:b)': 'a|b',
            'createElementNS(svg, a\ufffd:b)': 'a\ufffd|b',
            'setAttribute(@x)': '@x',
            'setAttribute(\u2713)': '\u2713',
            'setAttribute(a\ufffdb)': 'a\ufffdb',
          }
    );
  });
});

/**
 * A case where Chromium 115 and newer Chromium, as 158, build different
 * trees and html throws a message that says what each makes: the markup,
 * with its values written in as they are; what the message says Chromium
 * 115 makes of it and the tree 115 makes; and what the message says newer
 * Chromium, as 158, makes and the tree 158 makes.
 */
interface PerBrowser {
  name: string;
  template: Template;
  says115: string;
  in115: string;
  says158: string;
  in158: string;
}

/**
 * The parts of a tree that the strings a message quotes for a browser
 * stand for: a comment it names, the text read on after one, and the text
 * a CDATA section is made. What it says of 115 comes before what it says
 * of newer Chromium.
 */
function quoted(message: string, major: number): string[] {
  const split = message.indexOf('newer Chromium, as 158, ');
  expect(split, 'the message names newer Chromium').toBeGreaterThan(0);
  const string = String.raw`("(?:[^"\\]|\\.)*")`;
  const parts: string[] = [];
  const all = (pattern: string, half: string, as: (q: string) => string) => {
    for (const [, q] of half.matchAll(new RegExp(pattern, 'g'))) {
      parts.push(as(q!));
    }
  };
  // A JSON string without its closing quote: the start of a text or a
  // comment's text.
  const start = (q: string) => q.slice(0, -1);
  if (major === 115) {
    const half = message.slice(0, split);
    all(`makes a comment ${string} there`, half, (q) => `#comment(${q})`);
    all(
      `makes a comment there from ${string}`,
      half,
      (q) => `#comment(${start(q)}`
    );
    all(`reads on after its >, from ${string}`, half, start);
    all(
      `makes it a comment with the text ${string}`,
      half,
      (q) => `#comment(${q})`
    );
  } else {
    const half = message.slice(split);
    all(`(?:section text|its text), ${string}`, half, (q) => q);
  }
  return parts;
}

/**
 * Cases checked per browser, by name: each browser for what the message
 * says it makes, the tree it makes, and the strings the message quotes for
 * it.
 */
function perBrowser(cases: PerBrowser[]) {
  for (const c of cases) {
    test(c.name, async ({ harness, major }) => {
      const [says, tree] =
        major === 115 ? [c.says115, c.in115] : [c.says158, c.in158];
      const message = await throws(harness, c.template, says);
      const parsed = await parse(harness, markup(c.template, true));
      expect(parsed).toBe(tree);
      for (const part of quoted(message, major)) expect(parsed).toContain(part);
    });
  }
}

test.describe('items 89 and 91: a CDATA section where text is read as HTML', () => {
  // Chromium 115 makes the section a comment, up to the first >, and newer
  // Chromium, as 158, its text. Each browser is checked for what the
  // message says it makes.
  // prettier-ignore
  perBrowser([
    {
      name: 'in a <foreignObject>',
      template: tpl`<svg><foreignObject><![CDATA[x]]></foreignObject></svg>`,
      says115: 'Chromium 115, which vMix uses, makes it a comment there',
      in115: 'svg:svg[svg:foreignObject[#comment("[CDATA[x]]")]]',
      says158: 'newer Chromium, as 158, its text',
      in158: 'svg:svg[svg:foreignObject["x"]]',
    },
    {
      name: 'in an HTML <annotation-xml>',
      template: tpl`<math><annotation-xml encoding="Text/HTML"><![CDATA[a>b]]></annotation-xml></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, from "b]]>"',
      in115: 'math:math[math:annotation-xml{encoding="Text/HTML"}[#comment("[CDATA[a"),"b]]>"]]',
      says158: 'newer Chromium, as 158, makes the section text, "a>b"',
      in158: 'math:math[math:annotation-xml{encoding="Text/HTML"}["a>b"]]',
    },
    {
      name: 'with a > in it in an <mi>',
      template: tpl`<math><mi><![CDATA[a>b]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, from "b]]>"',
      in115: 'math:math[math:mi[#comment("[CDATA[a"),"b]]>"]]',
      says158: 'newer Chromium, as 158, makes the section text, "a>b"',
      in158: 'math:math[math:mi["a>b"]]',
    },
    {
      name: 'with no ]]> in a <foreignObject>',
      template: tpl`<svg><foreignObject><![CDATA[x]]</svg>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[x]]</svg" there and reads on after its >',
      in115: 'svg:svg[svg:foreignObject[#comment("[CDATA[x]]</svg")]]',
      says158: 'newer Chromium, as 158, makes everything after it to the end of the markup its text, "x]]</svg>"',
      in158: 'svg:svg[svg:foreignObject["x]]</svg>"]]',
    },
    {
      name: 'with no ]]> at the end in an <mi>',
      template: tpl`<math><mi><![CDATA[x`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[x" there,',
      in115: 'math:math[math:mi[#comment("[CDATA[x")]]',
      says158: 'newer Chromium, as 158, makes everything after it to the end of the markup its text, "x"',
      in158: 'math:math[math:mi["x"]]',
    },
    // Item 89: a value in the section, "b" unless named.
    {
      name: 'a value in it in an HTML <annotation-xml>',
      template: tpl`<math><annotation-xml encoding="text/html"><![CDATA[a${'b'}]]></annotation-xml></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:annotation-xml{encoding="text/html"}[#comment("[CDATA[ab]]")]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:annotation-xml{encoding="text/html"}["ab"]]',
    },
    {
      name: 'a > before the value (item 89\'s case)',
      template: tpl`<math><mi><![CDATA[a>${'b'}]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a"),"b]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["a>b"]]',
    },
    {
      name: 'no > before the value',
      template: tpl`<math><mi><![CDATA[a${'b'}]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ab]]")]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["ab"]]',
    },
    {
      name: 'a > after the value',
      template: tpl`<math><mi><![CDATA[a${'b'}>c]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ab"),"c]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text',
      in158: 'math:math[math:mi["ab>c"]]',
    },
    {
      name: 'a > before the value in a <foreignObject>',
      template: tpl`<svg><foreignObject><![CDATA[a>${'b'}]]></foreignObject></svg>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment',
      in115: 'svg:svg[svg:foreignObject[#comment("[CDATA[a"),"b]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text',
      in158: 'svg:svg[svg:foreignObject["a>b"]]',
    },
    {
      name: 'a > before the value and no ]]>',
      template: tpl`<math><mi><![CDATA[a>${'b'}</mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a"),"b"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["a>b</mi></math>"]]',
    },
    {
      name: 'no > before the value and no ]]>',
      template: tpl`<math><mi><![CDATA[a${'b'}</mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ab</mi")]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text',
      in158: 'math:math[math:mi["ab</mi></math>"]]',
    },
    // A ]]> only across values, "b" and "".
    {
      name: 'a ]]> across a value, a > before the first',
      template: tpl`<math><mi><![CDATA[a>${'b'}]]${''}></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a"),"b]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["a>b"]]',
    },
    {
      name: 'a ]]> across a value, no > before it',
      template: tpl`<math><mi><![CDATA[a${'b'}]]${''}></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ab]]")]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text',
      in158: 'math:math[math:mi["ab"]]',
    },
    {
      name: 'a ]]> across the value',
      template: tpl`<math><mi><![CDATA[a]]${''}></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a]]" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a]]")]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text',
      in158: 'math:math[math:mi["a"]]',
    },
    // Item 91: a ]]> across a value before a later part's own, "b", "" and
    // "c"; then "b", "x" and "c", where the section runs to the later part's.
    {
      name: 'a ]]> across a value before its own (item 91\'s case)',
      template: tpl`<math><mi><![CDATA[a>${'b'}]]${''}></mi><mi>${'c'}]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a"),"b]]>"],math:mi["c]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["a>b"],math:mi["c]]>"]]',
    },
    {
      name: 'no ]]> across the values, so its own ends it',
      template: tpl`<math><mi><![CDATA[a>${'b'}]]${'x'}></mi><mi>${'c'}]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment "[CDATA[a" there and reads on after its >, so the value lands outside the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a"),"b]]x>"],math:mi["c]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text',
      in158: 'math:math[math:mi["a>b]]x></mi><mi>c"]]',
    },
    {
      name: 'its own ]]> before one across a value',
      template: tpl`<math><mi><![CDATA[a${'b'}]]></mi><mi>]]${''}></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ab]]")],math:mi["]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text',
      in158: 'math:math[math:mi["ab"],math:mi["]]>"]]',
    },
    // A value that completes a ]]> ("]>") or has one ("x]]>y") ends the
    // section before a later part's own.
    {
      name: 'a value that completes a ]]> before an element and its own',
      template: tpl`<math><mi><![CDATA[a]${']>'}<b>x</b>]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a]" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a]]"),b["x"],"]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["a",b["x"],"]]>"]]',
    },
    {
      name: 'a value that completes a ]]> before its own',
      template: tpl`<math><mi><![CDATA[a]${']>'}b]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a]" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[a]]"),"b]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text',
      in158: 'math:math[math:mi["ab]]>"]]',
    },
    {
      name: 'a value with a ]]> before its own',
      template: tpl`<math><mi><![CDATA[a${'x]]>y'}b]]></mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ax]]"),"yb]]>"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]>, one a value makes or else its own, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["axyb]]>"]]',
    },
    {
      name: 'a value with a ]]> and no ]]> in a part',
      template: tpl`<math><mi><![CDATA[a${'x]]>y'}</mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ax]]"),"y"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text, with the value, up to any ]]> it makes, in it',
      in158: 'math:math[math:mi["axy"]]',
    },
    {
      name: 'a value with a > and no ]]>',
      template: tpl`<math><mi><![CDATA[a${'x>y'}</mi></math>`,
      says115: 'Chromium 115, which vMix uses, makes a comment there from "[CDATA[a" to the next >, so the value, up to any > in it, lands in the comment',
      in115: 'math:math[math:mi[#comment("[CDATA[ax"),"y"]]',
      says158: 'newer Chromium, as 158, makes the section, up to the next ]]> a value makes, or else to the end of the markup, text',
      in158: 'math:math[math:mi["ax>y</mi></math>"]]',
    },
  ]);

  // Where HTML's parser makes a CDATA section in SVG or MathML its text,
  // or a comment in HTML, in 158 and 115 alike.
  // prettier-ignore
  throwsAsParsed([
    ['in SVG', tpl`<svg><![CDATA[a>b]]></svg>`, "<![CDATA[a>b]]> in <svg> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text, as written", 'svg:svg["a>b"]'],
    ['in MathML', tpl`<math><![CDATA[x]]></math>`, "<![CDATA[x]]> in <math> is not supported; HTML's parser makes a CDATA section in SVG or MathML its text", 'math:math["x"]'],
    ['in a plain <annotation-xml>', tpl`<math><annotation-xml><![CDATA[a>b]]></annotation-xml></math>`, "HTML's parser makes a CDATA section in SVG or MathML its text, as written", 'math:math[math:annotation-xml["a>b"]]'],
    ['in an <annotation-xml> of another encoding', tpl`<math><annotation-xml encoding="foo"><![CDATA[a>b]]></annotation-xml></math>`, "HTML's parser makes a CDATA section in SVG or MathML its text, as written", 'math:math[math:annotation-xml{encoding="foo"}["a>b"]]'],
    ['with no ]]> in SVG', tpl`<svg><![CDATA[x]]</svg>`, `the CDATA section has no ]]>, so HTML's parser makes everything after it to the end of the markup its text, "x]]</svg>"`, 'svg:svg["x]]</svg>"]'],
    ['in HTML', tpl`<div><![CDATA[x]]></div>`, `<![CDATA[x]]> is not supported; HTML's parser makes it a comment with the text "[CDATA[x]]"`, 'div[#comment("[CDATA[x]]")]'],
    ['with a > in HTML', tpl`<div><![CDATA[a>b]]></div>`, `<![CDATA[a> is not supported; HTML's parser makes it a comment with the text "[CDATA[a"`, 'div[#comment("[CDATA[a"),"b]]>"]'],
  ]);
});

test.describe('a <select>: Chromium 115 and newer Chromium, as 158, build it differently', () => {
  // Chromium 115 takes a <select>'s content by HTML's "in select" rules;
  // newer Chromium, with its customizable <select>, keeps more of it.
  // prettier-ignore
  perBrowser([
    {
      name: 'a <div> in a <select>',
      template: tpl`<div><select><div>x</div></select></div>`,
      says115: '<div> in <select>; Chromium 115, which vMix uses, drops every element in a <select> but an <option>, an <optgroup>, a <script> or a <template>',
      in115: 'div[select["x"]]',
      says158: '(newer Chromium, as 158, keeps it)',
      in158: 'div[select[div["x"]]]',
    },
    {
      name: 'a <textarea> in a <select>',
      template: tpl`<div><select><textarea></textarea></select></div>`,
      says115: "<textarea> in an open <select>; HTML's parser would close the <select> before the <textarea>",
      in115: 'div[select[],textarea[]]',
      says158: '(newer Chromium, as 158, keeps it in the <select>)',
      in158: 'div[select[textarea[]]]',
    },
    {
      name: 'a <keygen> in a <select>',
      template: tpl`<div><select><keygen></select></div>`,
      says115: "<keygen> in an open <select>; HTML's parser would close the <select> before the <keygen>",
      in115: 'div[select[],keygen[]]',
      says158: '(newer Chromium, as 158, keeps it in the <select>)',
      in158: 'div[select[keygen[]]]',
    },
    {
      name: 'a </p> in a <select>',
      template: tpl`<div><select></p></select></div>`,
      says115: '<select> is closed by </p>; Chromium 115, which vMix uses, would ignore the </p> in a <select>',
      in115: 'div[select[]]',
      says158: 'newer Chromium, as 158, add an empty <p> in the <select>',
      in158: 'div[select[p[]]]',
    },
    {
      name: 'a </p> in an <option>',
      template: tpl`<div><select><option>a</p></option></select></div>`,
      says115: '<option> is closed by </p>; Chromium 115, which vMix uses, would ignore the </p> in a <select>',
      in115: 'div[select[option["a"]]]',
      says158: 'newer Chromium, as 158, add an empty <p> in the <option>',
      in158: 'div[select[option["a",p[]]]]',
    },
    {
      name: 'a </br> in a <select>',
      template: tpl`<div><select></br></select></div>`,
      says115: '</br> in <select>; a <br> has no end tag, and Chromium 115, which vMix uses, ignores a </br> in a <select>',
      in115: 'div[select[]]',
      says158: 'where newer Chromium, as 158, reads it as a <br>',
      in158: 'div[select[br[]]]',
    },
  ]);

  // The tags Chromium 115 keeps in a <select>, which newer Chromium keeps
  // too.
  // prettier-ignore
  sameAsParsed([
    ['a <template> in a <select>', tpl`<div><select><template><b>x</b></template></select></div>`, 'div[select[template[b["x"]]]]'],
  ]);
});

test.describe('a <? that HTML reads as a bogus comment', () => {
  // Newer Chromium, as 158, makes a processing instruction of one whose
  // target isn't xml or xml-stylesheet; Chromium 115 a comment.
  // prettier-ignore
  perBrowser([
    {
      name: '<?foo bar?>',
      template: tpl`<div><?foo bar?></div>`,
      says115: '<?foo bar?> is not supported; Chromium 115, which vMix uses, makes it a comment with the text "?foo bar?"',
      in115: 'div[#comment("?foo bar?")]',
      says158: 'newer Chromium, as 158, a processing instruction, so write a comment as <!-- … -->',
      in158: 'div[#pi(foo,"bar")]',
    },
  ]);

  // An xml or xml-stylesheet one is a comment in both.
  // prettier-ignore
  throwsAsParsed([
    ['<?xml …?>', tpl`<div><?xml version="1.0"?></div>`, `<?xml version="1.0"?> is not supported; HTML's parser makes it a comment with the text "?xml version=\\"1.0\\"?"`, 'div[#comment("?xml version=\\"1.0\\"?")]'],
    ['<?xml-stylesheet …?>', tpl`<div><?xml-stylesheet href="a"?></div>`, `<?xml-stylesheet href="a"?> is not supported; HTML's parser makes it a comment with the text "?xml-stylesheet href=\\"a\\"?"`, 'div[#comment("?xml-stylesheet href=\\"a\\"?")]'],
  ]);
});

test.describe('where Chromium parts from the spec in 158 and 115 alike', () => {
  // prettier-ignore
  throwsAsParsed([
    // In a <template>, the spec's parser drops a <form> in a table; Chromium
    // keeps it.
    ['a <form> in a table in a <template>', tpl`<template><table><form></form></table></template>`, "<form> can't be a child of <table>; in a <template>, HTML's parser drops a <form> in a table, where Chromium keeps it, so html refuses it", 'template[table[form[]]]'],
    ['a <form> in a <tr> in a <template>', tpl`<template><table><tr><form></form></tr></table></template>`, "<form> can't be a child of <tr>; in a <template>, HTML's parser drops a <form> in a table, where Chromium keeps it, so html refuses it", 'template[table[tbody[tr[form[]]]]]'],
    ['a <form> in a <template> of table rows', tpl`<template><tr><td></td></tr><form></form></template>`, "<form> in a <template> whose content starts with a <tr>; HTML's parser reads that content as a table's rows, and would drop it, where Chromium keeps it, so html refuses it", 'template[tr[td[]],form[]]'],
    // Chromium matches an end tag's name exactly, in SVG's case under an
    // SVG element and in lower case elsewhere, where the spec's parser
    // matches open foreign elements in any case.
    ['a </foreignObject> under a <math>', tpl`<div><svg><foreignObject><math></foreignObject>x</math></foreignObject></svg></div>`, "<math> is closed by </foreignObject>; HTML's parser would ignore the </foreignObject>", 'div[svg:svg[svg:foreignObject[math:math["x"]]]]'],
    ['a </clipPath> under an <svg>', tpl`<div><clippath><svg></clipPath>x</svg></clippath></div>`, "<svg> is closed by </clipPath>; HTML's parser would ignore the </clipPath>", 'div[clippath[svg:svg["x"]]]'],
  ]);
});

test.describe('ordinary templates', () => {
  // prettier-ignore
  sameAsParsed([
    // Whitespace between tags is text, and around the root none.
    ['whitespace between tags', tpl`<div>
      <p>a</p>
      <p>b</p>
    </div>`, 'div["\\n      ",p["a"],"\\n      ",p["b"],"\\n    "]'],
    ['whitespace around the root', tpl`
      <ul> <li>a</li> <li>${'b'}</li> </ul>
    `, 'ul[" ",li["a"]," ",li["b"]," "]'],
    ['a <pre> and a <textarea> drop a first line break', tpl`<div><pre>\n\nx</pre><textarea>\ny</textarea></div>`, 'div[pre["\\nx"],textarea["y"]]'],
    // Text and values.
    ['text with values', tpl`<p>Hello, ${'world'}! ${3} ${'<b>&amp;'}</p>`, 'p["Hello, world! 3 <b>&amp;"]'],
    ['character references', tpl`<p>&lt;&amp;&gt; &nbsp;&copy &notin; &#128512; &#x41;&#0;</p>`, 'p["<&> \u00a0© ∉ 😀 A\ufffd"]'],
    ['a comment', tpl`<div><!-- a --><!---->${'x'}</div>`, 'div[#comment(" a "),#comment(""),"x"]'],
    ['raw text in <style>', tpl`<div><style>a > b { color: red }</style></div>`, 'div[style["a > b { color: red }"]]'],
    ['escapable raw text in <textarea> and <title>', tpl`<div><textarea>a &amp; <b></textarea><title>x &lt; y</title></div>`, 'div[textarea["a & <b>"],title["x < y"]]'],
    // Attributes.
    ['attributes, quoted, bare and boolean, with values', tpl`<div class="a b" id=x data-single='one' hidden title=${'t u'} data-quoted="${'q'}"></div>`, 'div{class="a b" id="x" data-single="one" hidden="" title="t u" data-quoted="q"}[]'],
    ['an attribute value of text and values', tpl`<div class="box ${'wide'} ${'dark'}"></div>`, 'div{class="box wide dark"}[]'],
    ['attribute names in capitals', tpl`<div DATA-X="1" Title="t"></div>`, 'div{data-x="1" title="t"}[]'],
    ['character references in attributes', tpl`<a href="?a=1&amp;b=2&copy=3" title="&copy;&#x41;&lt;"></a>`, 'a{href="?a=1&b=2&copy=3" title="©A<"}[]'],
    ['a reference a value follows in an attribute', tpl`<p title="&copy${'v'}" lang="&copy x"></p>`, 'p{title="&copyv" lang="© x"}[]'],
    ['an attribute value with quotes and a >', tpl`<div title='a "b" > c' data-x="it's"></div>`, 'div{title="a \\"b\\" > c" data-x="it\'s"}[]'],
    // Tables.
    ['a <tr> in a <table> gets a <tbody>', tpl`<table><tr><td>a</td></tr></table>`, 'table[tbody[tr[td["a"]]]]'],
    ['a table with whitespace', tpl`<table>
      <tr>
        <td>${'a'}</td>
      </tr>
    </table>`, 'table["\\n      ",tbody[tr["\\n        ",td["a"],"\\n      "],"\\n    "]]'],
    ['a table with its parts', tpl`<table><caption>c</caption><colgroup><col><col span="2"></colgroup><thead><tr><th>h</th></tr></thead><tbody><tr><td>1</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>`, 'table[caption["c"],colgroup[col[],col{span="2"}[]],thead[tr[th["h"]]],tbody[tr[td["1"]]],tfoot[tr[td["f"]]]]'],
    ['a hidden <input> in a table', tpl`<table><input type="hidden"><tr><td></td></tr></table>`, 'table[input{type="hidden"}[],tbody[tr[td[]]]]'],
    ['a <tr> at the root', tpl`<tr><td>x</td></tr>`, 'tr[td["x"]]'],
    // Void elements, <template>, <select>, custom elements.
    ['void elements', tpl`<div><br>a<img src="x.png">b<hr><input></input><br/></div>`, 'div[br[],"a",img{src="x.png"}[],"b",hr[],input[],br[]]'],
    ['a <template> in a <div>', tpl`<div><template><p>a</p><b>${'b'}</b></template></div>`, 'div[template[p["a"],b["b"]]]'],
    ['a <template> of table rows', tpl`<template><tr><td>x</td></tr></template>`, 'template[tr[td["x"]]]'],
    ['a <select>', tpl`<select><option>a</option><optgroup label="g"><option selected>b</option></optgroup></select>`, 'select[option["a"],optgroup{label="g"}[option{selected=""}["b"]]]'],
    ['custom elements', tpl`<x-foo a="1"><x-bar>${'y'}</x-bar></x-foo>`, 'x-foo{a="1"}[x-bar["y"]]'],
    ['nested lists', tpl`<ul><li>a<ol><li>b</li></ol></li><li><dl><dt>t</dt><dd>d</dd></dl></li></ul>`, 'ul[li["a",ol[li["b"]]],li[dl[dt["t"],dd["d"]]]]'],
    // SVG and MathML.
    ['SVG with a gradient and text', tpl`<svg viewbox="0 0 100 100"><defs><lineargradient id="g"><stop offset="0"/></lineargradient></defs><circle cx="50" r="40" fill="url(#g)"/><text x="1">${'label'}</text></svg>`, 'svg:svg{viewBox="0 0 100 100"}[svg:defs[svg:linearGradient{id="g"}[svg:stop{offset="0"}[]]],svg:circle{cx="50" r="40" fill="url(#g)"}[],svg:text{x="1"}["label"]]'],
    ['an SVG filter', tpl`<svg><filter id="f"><feGaussianBlur stdDeviation="2"/><feOffset dx="1"/></filter></svg>`, 'svg:svg[svg:filter{id="f"}[svg:feGaussianBlur{stdDeviation="2"}[],svg:feOffset{dx="1"}[]]]'],
    ['xlink and xml attributes in SVG', tpl`<svg><use xlink:href="#a" xml:lang="en"/></svg>`, 'svg:svg[svg:use{xlink|xlink:href="#a" xml|xml:lang="en"}[]]'],
    ['HTML in a <foreignObject>', tpl`<svg><foreignObject width="10"><div class="x">${'y'}</div></foreignObject></svg>`, 'svg:svg[svg:foreignObject{width="10"}[div{class="x"}["y"]]]'],
    ['an <svg> in HTML in an <svg>', tpl`<div><svg><g></g></svg><p>x</p></div>`, 'div[svg:svg[svg:g[]],p["x"]]'],
    ['MathML', tpl`<math><mi>x</mi><mo>=</mo><mn>${1}</mn></math>`, 'math:math[math:mi["x"],math:mo["="],math:mn["1"]]'],
    ['MathML with definitionURL', tpl`<math><mi definitionurl="u">x</mi></math>`, 'math:math[math:mi{definitionURL="u"}["x"]]'],
    ['HTML in an HTML <annotation-xml>', tpl`<math><annotation-xml encoding="text/html"><div>x</div></annotation-xml></math>`, 'math:math[math:annotation-xml{encoding="text/html"}[div["x"]]]'],
  ]);
});
