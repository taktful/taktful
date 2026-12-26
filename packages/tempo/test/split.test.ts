import { afterEach, describe, expect, test, vi } from 'vitest';
import { eachSegment, lines, split } from '../src/split.ts';
import { createProgram, fromTo } from '../src/index.ts';
import { TempoError } from '../src/errors.ts';
import { cpuMs } from './support/cpu-clock.ts';

describe('split (§8.4)', () => {
  test('characters by grapheme, whitespace kept as text', () => {
    const el = document.createElement('p');
    el.textContent = 'Hi 👍🏽!';
    const spans = split(el);
    expect(spans.map((s) => s.textContent)).toEqual(['H', 'i', '👍🏽', '!']);
    expect(el.textContent).toBe('Hi 👍🏽!');
    expect(spans[0]!.className).toBe('char');
  });

  test('words', () => {
    const el = document.createElement('p');
    el.textContent = 'one two  three';
    const spans = split(el, { by: 'words' });
    expect(spans.map((s) => s.textContent)).toEqual(['one', 'two', 'three']);
    expect(el.textContent).toBe('one two  three');
  });

  test('idempotent: the same text returns the same spans', () => {
    const el = document.createElement('p');
    el.textContent = 'abc';
    const first = split(el);
    expect(split(el)).toBe(first);
    el.textContent = 'xyz';
    const second = split(el);
    expect(second).not.toBe(first);
    expect(second.map((s) => s.textContent)).toEqual(['x', 'y', 'z']);
  });

  test('foreign element children are an error', () => {
    const el = document.createElement('p');
    el.innerHTML = 'a<b>b</b>';
    expect(() => split(el)).toThrow(/element children/);
  });

  test('spans animate with a stagger', () => {
    const el = document.createElement('p');
    el.textContent = 'ab';
    document.body.append(el);
    const spans = split(el);
    const p = createProgram();
    p.place(
      fromTo(
        spans,
        { opacity: 0 },
        { opacity: 1, duration: 100, stagger: 100, ease: 'linear' }
      ),
      { at: 0 }
    );
    p.write(150);
    expect(spans.map((s) => s.style.opacity)).toEqual(['1', '0.5']);
    el.remove();
  });

  test('a pure render that sets the same text gets the recorded spans back', () => {
    const el = document.createElement('p');
    document.body.append(el);
    const render = (name: string) => {
      el.textContent = name;
      return split(el);
    };
    const spans = render('ab c');
    const p = createProgram();
    p.place(
      fromTo(
        spans,
        { opacity: 0 },
        { opacity: 1, duration: 100, ease: 'linear' }
      ),
      { at: 0 }
    );
    p.write(50);
    const wrappers = spans.map((s) => s.parentNode);
    const again = render('ab c');
    expect(again).toBe(spans);
    // Each word's spans in a word wrapper, the same one as before.
    expect(again.map((s) => s.parentNode)).toEqual(wrappers);
    expect(wrappers.every((w) => w!.parentNode === el)).toBe(true);
    expect(el.textContent).toBe('ab c');
    expect(el.childNodes).toHaveLength(3);
    p.write(75);
    expect(spans.map((s) => s.style.opacity)).toEqual(['0.75', '0.75', '0.75']);
    el.remove();
  });

  test('foreign element children are an error with mask: true too', () => {
    const el = document.createElement('p');
    el.innerHTML = 'a <b>b</b>';
    expect(() => split(el, { by: 'words', mask: true })).toThrow(
      /element children/
    );
    const masked = document.createElement('p');
    masked.textContent = 'a b';
    split(masked, { by: 'words', mask: true });
    masked.append(document.createElement('i'));
    expect(() => split(masked, { by: 'words', mask: true })).toThrow(
      /element children/
    );
  });
});

describe('unmasked spans are inline-block (§8.4)', () => {
  test('inline-block inline, by words not wrapping, not !important', () => {
    for (const by of ['words', 'chars'] as const) {
      const el = document.createElement('p');
      el.textContent = 'Åse gikk';
      const spans = split(el, { by });
      for (const span of spans) {
        // So x, y and rotate move it with no stylesheet.
        expect(span.getAttribute('style'), by).toBe(
          by === 'words'
            ? 'display: inline-block; white-space: nowrap;'
            : 'display: inline-block;'
        );
        expect(span.style.getPropertyPriority('display')).toBe('');
      }
      // By words a lone word is a child of the element; by characters
      // each word's spans are in a span that does not wrap.
      const parents = new Set(spans.map((s) => s.parentElement));
      if (by === 'words') expect([...parents]).toEqual([el]);
      else {
        expect(parents.size).toBe(2);
        for (const p of parents) {
          expect(p!.parentElement).toBe(el);
          expect(p!.className).toBe('');
          expect(p!.getAttribute('style')).toBe('white-space: nowrap;');
        }
      }
    }
  });

  test('by words, a span before a zero-width space is in a span that does not wrap', () => {
    const el = document.createElement('p');
    el.textContent = 'nrk.no/\u200Bsport';
    const spans = split(el, { by: 'words' });
    expect(spans.map((s) => s.textContent)).toEqual(['nrk.no/', 'sport']);
    expect(el.childNodes).toHaveLength(3);
    const wrap = el.firstChild as HTMLElement;
    expect(wrap.style.whiteSpace).toBe('nowrap');
    expect(wrap.firstChild).toBe(spans[0]);
    expect(el.childNodes[1]!.textContent).toBe('\u200B');
    expect(spans[1]!.parentNode).toBe(el);
  });

  test('a re-render puts back a word wrapper a render emptied', () => {
    const el = document.createElement('p');
    el.textContent = 'ab cd';
    const spans = split(el);
    const wrap = spans[0]!.parentElement!;
    wrap.textContent = wrap.textContent;
    expect(spans[0]!.isConnected).toBe(false);
    expect(split(el)).toBe(spans);
    expect(spans[0]!.parentElement).toBe(wrap);
    expect(wrap.parentNode).toBe(el);
    expect(el.textContent).toBe('ab cd');
  });
});

describe('unmasked bidi and cursive text keeps inline spans (§8.4)', () => {
  /** Whether every span is a bare child of the element, with no style. */
  const bare = (el: HTMLElement, spans: HTMLElement[]) =>
    spans.every((s) => s.parentNode === el && !s.hasAttribute('style'));

  test('a right-to-left character, an Arabic number or a cursive script, in any mode unmasked', () => {
    const texts = [
      'שלום עולם',
      'Hello שלום world',
      'שלום (123) עולם',
      'مرحبا بالعالم',
      // Syriac, N'Ko, Thaana, Adlam (SMP), Mongolian and Phags-pa.
      'ܫܠܡܐ ܥܠܡܐ',
      'ߒߞߏ ߞߊ',
      'ދިވެހި',
      '𞤀𞤣𞤤𞤢𞤥',
      'ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ',
      'ꡂꡡꡙ',
      // A right-to-left mark in Latin text.
      'abc\u200F def',
      // Arabic numbers (Bidi_Class AN) in Latin text, which a neutral
      // between two of them reorders (Fable): Arabic-Indic digits, an
      // Arabic number sign, Hanifi Rohingya digits and a Rumi numeral.
      '\u0663 - \u0662',
      'aaaa \u0663\u0664 \u0665\u0666 bb',
      'Score \u0663 \u0662',
      'aaaa 12-\u0663\u0664 bb',
      'a\u0600 b',
      'a \u{10D30}\u{10D31} b',
      'a \u{10E60} b',
      // A no-break group stays text between bare spans, as before.
      'שלום\u00A0עולם x',
    ];
    for (const text of texts) {
      for (const by of ['words', 'chars'] as const) {
        const el = document.createElement('p');
        el.textContent = text;
        const spans = split(el, { by });
        expect(bare(el, spans), `${by} ${text}`).toBe(true);
        expect(el.textContent).toBe(text);
        expect(spans.map((s) => s.textContent).join('')).toBe(
          text.replace(/\s/gu, '')
        );
      }
    }
  });

  test('Latin text in an element whose direction is rtl', () => {
    // Computed, from a style; out of the document, from a dir attribute.
    const styled = document.createElement('p');
    styled.style.direction = 'rtl';
    document.body.append(styled);
    const holder = document.createElement('div');
    holder.setAttribute('dir', 'RTL');
    const detached = document.createElement('p');
    holder.append(detached);
    for (const el of [styled, detached]) {
      for (const by of ['words', 'chars'] as const) {
        el.textContent = 'abc def';
        expect(bare(el, split(el, { by })), by).toBe(true);
      }
    }
    styled.remove();
    // Left to right, the spans are inline-block in their wrappers, also
    // with the characters of the right-to-left blocks that reorder nothing
    // by themselves (Sol): Persian digits (EN), a mark (NSM), the Arabic
    // comma (CS), the Arabic per-mille and percent signs (ET), and
    // symbols and ornate parentheses (ON).
    for (const text of [
      'abc def',
      'a\u06F1\u06F2 b',
      '\u06F3-\u06F2',
      'a\u05B0b',
      'hello\u060C world',
      'a\u0609 b',
      'a\u066A b',
      '\u06DE x',
      'a\uFD3Eb\uFD3F',
    ]) {
      const ltr = document.createElement('p');
      ltr.setAttribute('dir', 'ltr');
      ltr.textContent = text;
      const spans = split(ltr);
      expect(spans[0]!.style.display, text).toBe('inline-block');
      expect(spans[0]!.parentNode, text).not.toBe(ltr);
    }
  });

  test('out of the document, the nearest valid dir attribute, through a shadow root', () => {
    const at = (html: string) => {
      const root = document.createElement('div');
      root.innerHTML = html;
      return root.querySelector<HTMLElement>('#t')!;
    };
    const cases: [string, boolean][] = [
      ['<p id="t" dir="rtl">abc def</p>', true],
      ['<div dir="RTL"><section><p id="t">abc def</p></section></div>', true],
      // An invalid dir is skipped, as HTML inherits past it (Fable).
      [
        '<div dir="rtl"><section dir=""><p id="t">abc def</p></section></div>',
        true,
      ],
      [
        '<div dir="rtl"><section dir="foo"><p id="t">abc def</p></section></div>',
        true,
      ],
      [
        '<div dir="rtl"><section dir="ltr"><p id="t">abc def</p></section></div>',
        false,
      ],
      // auto, rtl when its element's text has a right-to-left character
      // anywhere: inline spans keep the order either way (Sol, Fable). The
      // browser would skip the bdi, the style, and a non-letter strong
      // character comes first.
      ['<div dir="auto">\u05E9 <p id="t">abc def</p></div>', true],
      [
        '<div dir="auto"><bdi>skip</bdi>\u05E9<p id="t">abc def</p></div>',
        true,
      ],
      [
        '<div dir="auto"><style>.a{}</style>\u05E9 <p id="t">abc def</p></div>',
        true,
      ],
      ['<div dir="auto">\u02B9\u05E9 <p id="t">abc def</p></div>', true],
      ['<div dir="auto">\u061F <p id="t">abc def</p></div>', true],
      [
        '<div dir="rtl"><div dir="auto">x <p id="t">abc def</p></div></div>',
        false,
      ],
      ['<p id="t">abc def</p>', false],
    ];
    for (const [html, rtl] of cases) {
      for (const by of ['words', 'chars'] as const) {
        const el = at(html);
        expect(bare(el, split(el, { by })), `${by} ${html}`).toBe(rtl);
      }
    }
    // Inside a shadow root, the host's dir (Fable).
    for (const by of ['words', 'chars'] as const) {
      const host = document.createElement('div');
      host.setAttribute('dir', 'rtl');
      const el = document.createElement('p');
      host.attachShadow({ mode: 'open' }).append(el);
      el.textContent = 'abc def';
      expect(bare(el, split(el, { by })), by).toBe(true);
    }
  });

  test('by characters, a span that would end after a virama before a letter', () => {
    // Fable: a span edge after a virama stops shaping, so a conjunct the
    // grapheme segmenter does not hold together falls apart. By characters
    // such text keeps inline spans; by words only a word's edges count, and
    // these words end in no virama.
    const conjuncts = [
      // Kannada, Tamil, Sinhala (virama and zero-width joiner), Gurmukhi.
      '\u0C95\u0CA8\u0CCD\u0CA8\u0CA1 \u0C95\u0CCD\u0CB7\u0CAE\u0CBF\u0CB8\u0CBF',
      '\u0BB8\u0BCD\u0BB0\u0BC0 \u0BAA\u0B95\u0BCD\u0BB7\u0BBF',
      '\u0DC1\u0DCA\u200D\u0DBB\u0DD3 \u0DBD\u0D82\u0D9A\u0DCF',
      '\u0A2A\u0A4D\u0A30',
    ];
    for (const text of conjuncts) {
      const chars = document.createElement('p');
      chars.textContent = text;
      expect(bare(chars, split(chars)), text).toBe(true);
      const words = document.createElement('p');
      words.textContent = text;
      expect(split(words, { by: 'words' })[0]!.style.display, text).toBe(
        'inline-block'
      );
    }
    // A conjunct in one grapheme (Devanagari, Bengali, Telugu), and a
    // virama at a word's end, before a space, leave inline-block spans.
    for (const text of [
      '\u0915\u094D\u0937\u092E\u093E',
      '\u0995\u09CD\u09B7',
      '\u0C15\u0C4D\u0C37',
      '\u0C95\u0CCD abc',
    ]) {
      const el = document.createElement('p');
      el.textContent = text;
      const spans = split(el);
      expect(spans[0]!.style.display, text).toBe('inline-block');
    }
    // Fable: a virama before a full stop, a comma, a symbol or a
    // zero-width space, or at the end, joins nothing, so it leaves
    // inline-block spans; a zero-width non-joiner, which the segmenter
    // keeps in the virama's grapheme, too, as before.
    for (const text of [
      '\u0C95\u0CCD.',
      '\u0C95\u0CCD\u200B',
      '\u0C95\u0CCD,x',
      '\u0BB8\u0BCD!',
      '\u0C95\u0CCD+',
      '\u0C95\u0CCD\u20B9',
      '\u0C95\u0CCD\u200B\u0CB7',
      '\u0C95\u0CCD\u200C\u0CB7',
      '\u0C95\u0CCD',
      // Nor before an ASCII digit, a Latin letter or a word joiner, which
      // start no conjunct: ಕ್1, ಕ್x and ಕ್ U+2060 ಷ are as wide cut as
      // unsplit in Noto Sans Kannada, 158 and 115.
      '\u0C95\u0CCD1',
      '\u0C95\u0CCDx',
      '\u0C95\u0CCD\u00E9',
      '\u0C95\u0CCD\u2060\u0CB7',
      // Nor Myanmar's asat, a killer: မယ်က is as wide cut as unsplit.
      '\u1019\u101A\u103A\u1000',
      // Nor the Thai and Lao phinthu, killers too (Fable): ปญฺญา 90px,
      // สมฺมาสมฺพุทฺธสฺส 203px and ພຸທ຺ທໍ 76px, cut after each or unsplit.
      '\u0E1B\u0E0D\u0E3A\u0E0D\u0E32',
      '\u0E2A\u0E21\u0E3A\u0E21\u0E32\u0E2A\u0E21\u0E3A\u0E1E\u0E38\u0E17\u0E3A\u0E18\u0E2A\u0E3A\u0E2A',
      '\u0E9E\u0EB8\u0E97\u0EBA\u0E97\u0ECD',
    ]) {
      const el = document.createElement('p');
      el.textContent = text;
      const spans = split(el);
      expect(spans[0]!.style.display, JSON.stringify(text)).toBe(
        'inline-block'
      );
      expect(el.textContent).toBe(text);
    }
    // But a reph on a dotted circle, Myanmar's virama (a kinzi on
    // punctuation, a stack across a zero-width space), and a virama and a
    // zero-width joiner before a symbol keep inline spans (Fable, Sol).
    for (const text of [
      '\u0930\u094D\u25CC',
      '\u0CB0\u0CCD\u25CC',
      '\u1004\u103A\u1039\u25CC',
      '\u1021\u1004\u103A\u1039\u104B',
      '\u1021\u1004\u103A\u1039-',
      '\u1012\u1039\u200B\u1013',
      '\u1000\u1039\u200B\u1000',
      '\u0DC1\u0DCA\u200D\u2611',
      '\u0DC1\u0DCA\u200D.',
      // Myanmar's virama and a virama and a joiner, before a digit or a
      // Latin letter too, and Myanmar's across U+FEFF, which \s takes for
      // white space (ဒ္ U+FEFF ဓ 20px unsplit, 42px cut; Fable).
      '\u1000\u10391',
      '\u1000\u1039x',
      '\u0DC1\u0DCA\u200Dx',
      '\u1012\u1039\uFEFF\u1013',
    ]) {
      const el = document.createElement('p');
      el.textContent = text;
      expect(bare(el, split(el)), JSON.stringify(text)).toBe(true);
    }
    // Whatever the segmenter holds together, no inline-block span ends in
    // a virama before a letter.
    const virama =
      /[\u0BCD\u0CCD\u0DCA\u0A4D\u094D\u09CD\u0C4D\u17D2\u1039]\u200D?$/u;
    for (const text of [
      ...conjuncts,
      '\u1797\u17B6\u179F\u17B6\u1781\u17D2\u1798\u17C2\u179A',
      '\u1017\u102F\u1012\u1039\u1013',
    ]) {
      const el = document.createElement('p');
      el.textContent = text;
      const spans = split(el);
      if (spans[0]!.style.display !== 'inline-block') continue;
      for (const span of spans) {
        const last = span.nextSibling === null;
        expect(!last && virama.test(span.textContent!), text).toBe(false);
      }
    }
  });

  test('a word cut inside a grapheme, or after a virama before a letter, keeps inline spans', () => {
    // Fable: the word segmenter cuts Myanmar အင်္ဂ after the kinzi, inside
    // a grapheme to the grapheme segmenter of Chromium 158 and Node, so by
    // words, and by characters, whose graphemes are each word's, it got
    // inline-block spans (55px to 74px at 32px in Noto Sans Myanmar).
    const text = '\u1021\u1004\u103A\u1039\u1002';
    const g = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const edges = new Set(Array.from(g.segment(text), (s) => s.index));
    for (const by of ['words', 'chars'] as const) {
      const el = document.createElement('p');
      el.textContent = text;
      const spans = split(el, { by });
      if (bare(el, spans)) continue;
      // Or, with another segmenter, no span edge inside a grapheme.
      let o = 0;
      for (const s of spans) {
        expect(edges.has(o), by).toBe(true);
        o += s.textContent!.length;
      }
    }
    // By words, a word that ends in Myanmar's virama before a zero-width
    // space, across which the stack forms (72px cut, 36px unsplit).
    const zwsp = document.createElement('p');
    zwsp.textContent = '\u1000\u1039\u200B\u1000';
    expect(bare(zwsp, split(zwsp, { by: 'words' }))).toBe(true);
    // A word that starts with a mark after a zero-width space, which the
    // grapheme segmenter splits off: shaped alone, on a dotted circle.
    // And a word that ends in a virama and a mark the grapheme segmenter
    // holds with the letter after (rule GB9c), as Node's word segmenter
    // cuts the misspelt ဍွ္ုင.
    for (const t of ['\u0915\u200B\u093E', '\u100D\u103D\u1039\u102F\u1004']) {
      const el = document.createElement('p');
      el.textContent = t;
      expect(bare(el, split(el, { by: 'words' })), JSON.stringify(t)).toBe(
        true
      );
    }
    // But words that end in a virama before a space, Myanmar words that
    // end in the asat, which joins nothing (ကျွန်တော်သွားမယ် 253px either
    // way), and Pali in Thai script, whose words end in the phinthu, a
    // killer too (509px either way; Fable), keep inline-block spans.
    for (const t of [
      '\u0C95\u0CA8\u0CCD \u0C95\u0CCD\u0CB7',
      '\u0BB5\u0BA3\u0B95\u0BCD\u0B95\u0BAE\u0BCD \u0B89\u0BB2\u0B95\u0BAE\u0BCD',
      '\u1000\u103B\u103D\u1014\u103A\u1010\u1031\u102C\u103A\u101E\u103D\u102C\u1038\u1019\u101A\u103A',
      '\u0E19\u0E42\u0E21 \u0E15\u0E2A\u0E3A\u0E2A \u0E20\u0E04\u0E27\u0E42\u0E15 \u0E2D\u0E23\u0E2B\u0E42\u0E15 \u0E2A\u0E21\u0E3A\u0E21\u0E32\u0E2A\u0E21\u0E3A\u0E1E\u0E38\u0E17\u0E3A\u0E18\u0E2A\u0E3A\u0E2A',
      '\u0E9E\u0EB8\u0E97\u0EBA\u0E97\u0ECD \u0E84\u0E88\u0EBA\u0E89\u0EB2\u0EA1\u0EB4',
    ]) {
      const el = document.createElement('p');
      el.textContent = t;
      expect(split(el, { by: 'words' })[0]!.style.display, t).toBe(
        'inline-block'
      );
    }
  });

  test('a mark after white space leaves inline-block spans, after a no-break space inline ones', () => {
    // Fable: a mark after white space is one grapheme with it, so the word
    // after the space starts inside a grapheme; unsplit, the mark shows on
    // a dotted circle too, as wide as cut (मात्रा ा और ि 171px).
    const spaced = [
      '\u092E\u093E\u0924\u094D\u0930\u093E \u093E \u0914\u0930 \u093F',
      'the acute \u0301 accent',
      '\u1021\u101E\u1010\u103A \u103A',
      '\u0E44\u0E21\u0E49\u0E40\u0E2D\u0E01 \u0E48',
    ];
    // A mark after a no-break space sits on it unsplit, and is 16px wider
    // cut (मात्रा U+00A0 ा 69px, 85px cut).
    const nbsp = [
      '\u092E\u093E\u0924\u094D\u0930\u093E\u00A0\u093E',
      'acute\u00A0\u0301',
    ];
    for (const by of ['chars', 'words'] as const) {
      for (const text of spaced) {
        const el = document.createElement('p');
        el.textContent = text;
        expect(split(el, { by })[0]!.style.display, `${by} ${text}`).toBe(
          'inline-block'
        );
        expect(el.textContent).toBe(text);
      }
      for (const text of nbsp) {
        const el = document.createElement('p');
        el.textContent = text;
        expect(bare(el, split(el, { by })), `${by} ${text}`).toBe(true);
      }
    }
    // Without Intl.Segmenter the mark is its own: by words the same.
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    try {
      const el = document.createElement('p');
      el.textContent = spaced[0]!;
      expect(split(el, { by: 'words' })[0]!.style.display).toBe('inline-block');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('inline spans hold a Myanmar stack across a soft hyphen in a span that does not wrap', () => {
    // Fable: with a span edge beside the soft hyphen Chromium sizes and
    // breaks the line as if the stack did not form (ဒ္ U+00AD ဓ 30px at
    // max-content in 158, not 20; two lines in 115); in a nowrap span it
    // is one line at 20px in both.
    const text =
      '\u1017\u102F\u1012\u1039\u00AD\u1013 \u1018\u102C\u00AD\u101E\u102C';
    const el = document.createElement('p');
    el.textContent = text;
    const spans = split(el);
    expect(spans.map((s) => s.textContent)).toEqual([
      '\u1017\u102F',
      '\u1012\u1039',
      '\u00AD',
      '\u1013',
      '\u1018',
      '\u102C',
      '\u00AD',
      '\u101E',
      '\u102C',
    ]);
    expect(spans.every((s) => !s.hasAttribute('style'))).toBe(true);
    expect(el.textContent).toBe(text);
    // One wrapper, around the stack only; the soft hyphen after ဘာ, no
    // virama before it, stays between bare spans.
    const wraps = Array.from(el.children).filter((c) => !c.className);
    expect(wraps.map((w) => w.textContent)).toEqual([
      '\u1012\u1039\u00AD\u1013',
    ]);
    const wrap = wraps[0] as HTMLElement;
    expect(wrap.style.whiteSpace).toBe('nowrap');
    expect(Array.from(wrap.children)).toEqual(spans.slice(1, 4));
    expect(spans.filter((s) => s.parentNode === el)).toHaveLength(6);
    // A repeat split keeps the spans, and puts the wrapper back if a render
    // replaced the element's children.
    expect(split(el)).toBe(spans);
    el.replaceChildren(text);
    expect(split(el)).toBe(spans);
    expect(spans[1]!.parentNode).toBe(wrap);
    expect(wrap.parentNode).toBe(el);
    // White space after the soft hyphen stays out of any wrapper, so a
    // space keeps its break and a preserved newline isn't collapsed (Sol,
    // Opus); U+FEFF, which the stack joins across, is still wrapped.
    for (const tail of [' \u1000', '\n\u1000', '\t\u1000', '\u00A0\u1000']) {
      const ws = document.createElement('p');
      ws.textContent = '\u1012\u1039\u00AD' + tail;
      split(ws);
      expect(
        Array.from(ws.children).filter((c) => !c.className),
        JSON.stringify(tail)
      ).toEqual([]);
    }
    const feff = document.createElement('p');
    feff.textContent = '\u1012\u1039\u00AD\uFEFF\u1013';
    split(feff);
    expect(Array.from(feff.children).filter((c) => !c.className)).toHaveLength(
      1
    );
    // Stacks that run into each other share one wrapper.
    const run = document.createElement('p');
    run.textContent = '\u1012\u1039\u00AD\u1013\u1039\u00AD\u1013 \u1000';
    split(run);
    expect(
      Array.from(run.children)
        .filter((c) => !c.className)
        .map((w) => w.textContent)
    ).toEqual(['\u1012\u1039\u00AD\u1013\u1039\u00AD\u1013']);
    // By words the stack is inside one word: no wrapper (inline for the
    // stack across a zero-width space).
    const words = document.createElement('p');
    words.textContent =
      '\u1000\u1039\u200B\u1000 \u1017\u102F\u1012\u1039\u00AD\u1013';
    expect(bare(words, split(words, { by: 'words' }))).toBe(true);
  });

  test('by characters, a span that would start with a mark keeps inline spans', () => {
    // Fable: the segmenter splits Myanmar's vowel sign aa (U+102C) and
    // visarga (U+1038) off the letter they follow, so alone in a span they
    // are shaped alone, on a dotted circle (sports 215px to 331px).
    for (const text of [
      '\u1021\u102C\u1038\u1000\u1005\u102C\u1038',
      '\u1018\u1031\u102C\u101C\u102F\u1036\u1038',
      '\u101B\u102C\u101E\u102E\u1025\u1010\u102F',
      '\u1005\u102C',
    ]) {
      const el = document.createElement('p');
      el.textContent = text;
      const spans = split(el);
      if (spans[0]!.style.display !== 'inline-block') continue;
      for (const span of spans.slice(1)) {
        expect(/^\p{M}/u.test(span.textContent!), text).toBe(false);
      }
    }
    // A mark the segmenter keeps with its letter leaves inline-block spans
    // (an accented Latin letter, Devanagari).
    for (const text of [
      'caf\u0065\u0301 x',
      '\u0928\u092E\u0938\u094D\u0924\u0947',
    ]) {
      const el = document.createElement('p');
      el.textContent = text;
      expect(split(el)[0]!.style.display, text).toBe('inline-block');
    }
  });

  test('without Intl.Segmenter, any virama inside a word keeps inline spans', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    try {
      const el = document.createElement('p');
      el.textContent = '\u0915\u094D\u0937\u092E\u093E';
      expect(bare(el, split(el))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('masked, right-to-left text still gets masks and wrappers', () => {
    const el = document.createElement('p');
    el.textContent = 'שלום עולם';
    const spans = split(el, { mask: true });
    expect(spans[0]!.style.display).toBe('inline-block');
    expect(spans[0]!.parentElement!.className).toBe('mask');
    expect(spans[0]!.parentElement!.parentElement!.style.whiteSpace).toBe(
      'nowrap'
    );
  });

  test('a direction that changes makes new spans; the same one keeps them', () => {
    const el = document.createElement('p');
    el.textContent = 'abc def';
    document.body.append(el);
    const block = split(el);
    expect(split(el)).toBe(block);
    el.style.direction = 'rtl';
    const inline = split(el);
    expect(inline).not.toBe(block);
    expect(bare(el, inline)).toBe(true);
    expect(split(el)).toBe(inline);
    el.style.direction = 'ltr';
    expect(split(el)[0]!.style.display).toBe('inline-block');
    el.remove();
  });

  test('a repeat split keeps what the text says and skips its grapheme pass', () => {
    // Fable: the text's triggers ran on every call, before the same-text
    // check (16,000 Devanagari characters, 56 ms a repeat split in 115).
    // Counted by the grapheme segmenters made: one for the text pass, and
    // one per word when spans are made.
    let made = 0;
    const Real = Intl.Segmenter;
    class Counting extends Real {
      constructor(
        locales?: Intl.LocalesArgument,
        options?: Intl.SegmenterOptions
      ) {
        super(locales as string | undefined, options);
        if (options?.granularity === 'grapheme') made++;
      }
    }
    vi.stubGlobal(
      'Intl',
      Object.assign(Object.create(Intl) as typeof Intl, { Segmenter: Counting })
    );
    try {
      const el = document.createElement('p');
      document.body.append(el);
      const count = (f: () => void) => {
        const before = made;
        f();
        return made - before;
      };
      // Devanagari (inline-block) and a Kannada conjunct (inline spans).
      for (const text of ['नमस्ते क्षमा', 'ಕನ್ನಡ ಕ್ಷಮಿ']) {
        el.textContent = text;
        let first: HTMLElement[] = [];
        expect(count(() => (first = split(el)))).toBeGreaterThan(0);
        // The first split's display is the text's own (Fable).
        expect(bare(el, first), text).toBe(text.startsWith('\u0C95'));
        expect(
          count(() => expect(split(el)).toBe(first)),
          text
        ).toBe(0);
        // Put back after a render replaced the spans: no pass either.
        el.replaceChildren(text);
        expect(
          count(() => expect(split(el)).toBe(first)),
          text
        ).toBe(0);
      }
      // The element's direction is still read each call: rtl makes new
      // inline spans of the same text, with no text pass (one segmenter
      // per word, for the spans).
      // A text with marks, so a text pass would make a third segmenter
      // (Fable); the two are the spans' own, one per word.
      el.textContent = '\u0928\u092E\u0938\u094D\u0924\u0947 abc';
      const block = split(el);
      el.style.direction = 'rtl';
      let inline: HTMLElement[] = [];
      expect(count(() => (inline = split(el)))).toBe(2);
      expect(inline).not.toBe(block);
      expect(bare(el, inline)).toBe(true);
      el.style.direction = '';
      expect(split(el)[0]!.style.display).toBe('inline-block');
      // Another text, or by words then characters again, or masked then
      // unmasked, tests the text again.
      const devanagari = 'क्षमा';
      el.textContent = devanagari;
      expect(count(() => split(el))).toBe(2);
      split(el, { by: 'words' });
      expect(count(() => split(el))).toBe(2);
      split(el, { mask: true });
      expect(count(() => split(el))).toBe(2);
      el.remove();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('split with mask: true (§8.4)', () => {
  test('each span is wrapped in a mask with inline styles', () => {
    const el = document.createElement('p');
    el.textContent = 'Åse gikk';
    const spans = split(el, { by: 'words', mask: true });
    expect(spans.map((s) => s.textContent)).toEqual(['Åse', 'gikk']);
    expect(el.textContent).toBe('Åse gikk');
    expect(el.childNodes).toHaveLength(3);
    for (const span of spans) {
      expect(span.className).toBe('word');
      // Inline-block, so translate: 0 100% moves it by its own height.
      expect(span.getAttribute('style')).toBe('display: inline-block;');
      expect(span.style.getPropertyPriority('display')).toBe('');
      const mask = span.parentElement!;
      expect(mask.parentNode).toBe(el);
      expect(mask.tagName).toBe('SPAN');
      expect(mask.className).toBe('mask');
      expect(mask.childNodes).toHaveLength(1);
      // By words the mask does not wrap, so a word wider than the line
      // overflows on one line rather than making the mask taller.
      expect(mask.getAttribute('style')).toBe(
        'display: inline-block; overflow: clip; overflow-clip-margin: 0.25em; white-space: nowrap;'
      );
      // Not !important, so a stylesheet rule with !important overrides it.
      expect(mask.style.getPropertyPriority('overflow-clip-margin')).toBe('');
      expect(mask.style.getPropertyPriority('white-space')).toBe('');
    }
    expect(el.childNodes[1]!.nodeType).toBe(Node.TEXT_NODE);
    // By characters a mask holds one grapheme, and its word wrapper does
    // not wrap instead.
    const chars = document.createElement('p');
    chars.textContent = 'ab';
    const [a] = split(chars, { mask: true });
    expect(a!.parentElement!.style.whiteSpace).toBe('');
    expect((chars.firstChild as HTMLElement).style.whiteSpace).toBe('nowrap');
  });

  test("by characters, each word's masks are in a span that does not wrap", () => {
    const el = document.createElement('p');
    el.textContent = 'ab, c';
    const spans = split(el, { mask: true });
    expect(spans.map((s) => s.textContent)).toEqual(['a', 'b', ',', 'c']);
    expect(el.textContent).toBe('ab, c');
    expect(el.childNodes).toHaveLength(3);
    const [first, space, second] = Array.from(el.childNodes) as HTMLElement[];
    expect(space!.nodeType).toBe(Node.TEXT_NODE);
    for (const wrap of [first!, second!]) {
      expect(wrap.tagName).toBe('SPAN');
      expect(wrap.getAttribute('style')).toBe('white-space: nowrap;');
      expect(wrap.className).toBe('');
    }
    expect(Array.from(first!.children).map((m) => m.textContent)).toEqual([
      'a',
      'b',
      ',',
    ]);
    for (const span of spans) {
      expect(span.parentElement!.className).toBe('mask');
      expect(span.style.display).toBe('inline-block');
    }
    // Without a mask the spans are inline-block too, so each word's spans
    // are in such a span.
    const plain = document.createElement('p');
    plain.textContent = 'ab, c';
    const plainSpans = split(plain);
    expect(plain.childNodes).toHaveLength(3);
    expect(
      Array.from(plain.childNodes, (n) =>
        n.nodeType === 1 ? (n as HTMLElement).getAttribute('style') : 'text'
      )
    ).toEqual(['white-space: nowrap;', 'text', 'white-space: nowrap;']);
    expect(plainSpans.map((s) => s.parentElement!.textContent)).toEqual([
      'ab,',
      'ab,',
      'ab,',
      'c',
    ]);
  });

  test('characters, with maskClassName and maskMargin', () => {
    const el = document.createElement('p');
    el.textContent = 'ab';
    const spans = split(el, {
      mask: true,
      maskClassName: 'clip',
      maskMargin: '0px',
    });
    expect(spans.map((s) => s.className)).toEqual(['char', 'char']);
    const mask = spans[0]!.parentElement!;
    expect(mask.className).toBe('clip');
    expect(mask.style.getPropertyValue('overflow-clip-margin')).toBe('0px');
    expect(mask.style.overflow).toBe('clip');
    expect(mask.style.display).toBe('inline-block');
  });

  test('a re-render with the same text and options keeps masks and spans', () => {
    const el = document.createElement('p');
    document.body.append(el);
    const render = (name: string, margin?: string) => {
      el.textContent = name;
      return split(el, {
        by: 'words',
        mask: true,
        ...(margin === undefined ? {} : { maskMargin: margin }),
      });
    };
    const spans = render('one two');
    const wrappers = spans.map((s) => s.parentElement);
    const p = createProgram();
    p.place(
      fromTo(spans, { y: '100%' }, { y: '0%', duration: 100, ease: 'linear' }),
      { at: 0 }
    );
    p.write(50);
    const again = render('one two');
    expect(again).toBe(spans);
    expect(again.map((s) => s.parentElement)).toEqual(wrappers);
    expect(wrappers.every((w) => w!.parentNode === el)).toBe(true);
    expect(el.textContent).toBe('one two');
    // Called again without a render in between: still the same elements.
    expect(split(el, { by: 'words', mask: true })).toBe(spans);
    p.write(75);
    expect(spans.map((s) => s.style.translate)).toEqual(['0px 25%', '0px 25%']);
    // A different text, or other mask options, makes new ones.
    const other = render('one three');
    expect(other[0]).not.toBe(spans[0]);
    const back = render('one three', '0px');
    expect(back[0]).not.toBe(other[0]);
    expect(
      back[0]!.parentElement!.style.getPropertyValue('overflow-clip-margin')
    ).toBe('0px');
    el.remove();
  });

  test('a render that replaced only the inner spans gets them back', () => {
    for (const by of ['words', 'chars'] as const) {
      const el = document.createElement('p');
      el.textContent = 'ab cd';
      document.body.append(el);
      const spans = split(el, { by, mask: true });
      // Keeps the text and the masks, drops the inner span.
      const m = spans[0]!.parentElement!;
      m.textContent = m.textContent;
      expect(spans[0]!.isConnected).toBe(false);
      const again = split(el, { by, mask: true });
      expect(again).toBe(spans);
      expect(again.every((s) => s.isConnected)).toBe(true);
      expect(spans[0]!.parentElement).toBe(m);
      expect(el.textContent).toBe('ab cd');
      // A word wrapper emptied by a render is filled again too.
      if (by === 'chars') {
        const wrap = m.parentElement!;
        wrap.textContent = wrap.textContent;
        expect(split(el, { by, mask: true })).toBe(spans);
        expect(spans.every((s) => s.isConnected)).toBe(true);
        expect(m.parentElement).toBe(wrap);
      }
      el.remove();
    }
  });

  test('switching mask on or off makes new spans', () => {
    const el = document.createElement('p');
    el.textContent = 'a b';
    const plain = split(el, { by: 'words' });
    const masked = split(el, { by: 'words', mask: true });
    expect(masked[0]).not.toBe(plain[0]);
    expect(masked[0]!.parentElement!.className).toBe('mask');
    const again = split(el, { by: 'words' });
    expect(again[0]).not.toBe(masked[0]);
    expect(again[0]!.parentNode).toBe(el);
  });

  test('bad mask options are errors', () => {
    const el = document.createElement('p');
    el.textContent = 'a b';
    const bad: unknown[] = [
      { mask: 'words' },
      { maskMargin: '0px' },
      { mask: false, maskClassName: 'm' },
      { mask: true, maskMargin: '' },
      { mask: true, maskMargin: 'banana' },
      { mask: true, maskMargin: '1px; color: red' },
      { mask: true, maskMargin: 'content-box 2px' },
      { mask: true, maskMargin: 4 },
      // CSS-wide keywords pass the browser's checks but are no length, and
      // a var() cannot be checked.
      { mask: true, maskMargin: 'initial' },
      { mask: true, maskMargin: 'inherit' },
      { mask: true, maskMargin: 'unset' },
      { mask: true, maskMargin: 'revert' },
      { mask: true, maskMargin: ' Revert-Layer ' },
      { mask: true, maskMargin: 'var(--m)' },
      { mask: true, maskMargin: 'calc(var(--m) + 1px)' },
      { mask: true, maskMargin: 'env(safe-area-inset-top)' },
      // Round 2 (Sol, Astra, Fable): spellings a blocklist missed. Only one
      // non-negative number with a unit is taken.
      { mask: true, maskMargin: '/**/initial' },
      { mask: true, maskMargin: 'initial/**/' },
      { mask: true, maskMargin: 'v\\61r(--m)' },
      { mask: true, maskMargin: 'if(style(--x: 1): 2px; else: 9px)' },
      { mask: true, maskMargin: '--f()' },
      { mask: true, maskMargin: '-0px' },
      { mask: true, maskMargin: '1px/**/' },
      { mask: true, maskClassName: 7 },
      { mask: true, maskClassName: '' },
      { mask: true, maskClassName: '  ' },
      { className: 7 },
      { className: '' },
    ];
    for (const options of bad) {
      let error: unknown;
      try {
        split(el, options as never);
      } catch (e) {
        error = e;
      }
      expect(error, JSON.stringify(options)).toBeInstanceOf(TempoError);
      expect((error as TempoError).code).toBe('state');
      expect(el.textContent).toBe('a b');
      expect(el.children).toHaveLength(0);
    }
  });
});

describe('split options (§8.4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('an engine without overflow-clip-margin is named as such', () => {
    vi.stubGlobal('CSS', {
      supports: (prop: string) => prop !== 'overflow-clip-margin',
    });
    const el = document.createElement('p');
    el.textContent = 'a';
    expect(() => split(el, { mask: true })).toThrow(
      /split: this engine lacks overflow-clip-margin, which mask: true needs/
    );
  });

  test('the errors name the option and its value', () => {
    const el = document.createElement('p');
    el.textContent = 'a';
    expect(() => split(el, { mask: true, maskClassName: 7 as never })).toThrow(
      /split: maskClassName must be a non-empty string of class names, not 7/
    );
    expect(() => split(el, { mask: true, maskMargin: 'var(--m)' })).toThrow(
      /split: maskMargin must be a CSS length, not "var\(--m\)"/
    );
  });
});

describe('words keep their punctuation (§8.4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const texts: [string, string[]][] = [
    ['aaaa bbbb, cc', ['aaaa', 'bbbb,', 'cc']],
    ['(bbbb) cc', ['(bbbb)', 'cc']],
    ['100% sure.', ['100%', 'sure.']],
    ['“quoted” text', ['“quoted”', 'text']],
    ['"hi" there!?', ['"hi"', 'there!?']],
    ['a - b', ['a', '-', 'b']],
    ['don’t stop', ['don’t', 'stop']],
  ];

  const words = (text: string) => {
    const el = document.createElement('p');
    el.textContent = text;
    const spans = split(el, { by: 'words' });
    expect(el.textContent).toBe(text);
    return spans.map((s) => s.textContent);
  };

  test('punctuation joins the word next to it, as runs of non-space do', () => {
    for (const [text, expected] of texts)
      expect(words(text), text).toEqual(expected);
  });

  test('without Intl.Segmenter, the same for space-separated text', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    for (const [text, expected] of texts)
      expect(words(text), text).toEqual(expected);
  });

  test('CJK still splits by word, punctuation with the word before it', () => {
    const got = words('東京都に住んでいます。');
    expect(got.join('')).toBe('東京都に住んでいます。');
    expect(got.length).toBeGreaterThan(1);
    expect(got[got.length - 1]!.endsWith('。')).toBe(true);
    expect(got.some((w) => w === '。')).toBe(false);
  });

  // Round 2 (Opus, Fable): punctuation inside a run without spaces joins
  // the words on both sides, but where Chromium breaks a line there
  // (measured at a width of 1px, which takes every break).
  const inside: [string, string[]][] = [
    ['kl. 19:30 i kveld', ['kl.', '19:30', 'i', 'kveld']],
    ['aaaa 10:30 bb', ['aaaa', '10:30', 'bb']],
    ['see e.g. this', ['see', 'e.g.', 'this']],
    ['and/or 50/50 ja/nei', ['and/or', '50/50', 'ja/nei']],
    ['aaaa bb,cc dd', ['aaaa', 'bb,cc', 'dd']],
    ['aaaa f(x) bb', ['aaaa', 'f(x)', 'bb']],
    ['R&D a=b a+b a_b a|b', ['R&D', 'a=b', 'a+b', 'a_b', 'a|b']],
    ['„Wort“, sagte', ['„Wort“,', 'sagte']],
    ['NRK.no/sport hei!du', ['NRK.no/sport', 'hei!du']],
    ['aaaa a"b"c «a»(b)', ['aaaa', 'a"b"c', '«a»(b)']],
    ['aaaa rock’n’roll x;y', ['aaaa', 'rock’n’roll', 'x;y']],
    ['aaaa «bb»,cc d', ['aaaa', '«bb»,cc', 'd']],
    ['e\u2011post a\u2015b', ['e\u2011post', 'a\u2015b']],
    // A dash after a non-breaking hyphen does not break (Fable).
    ['a\u2011\u2013b a\u2011\u2010b', ['a\u2011\u2013b', 'a\u2011\u2010b']],
    ['-5 og –så', ['-5', 'og', '–så']],
    // Round 3 (Fable): a hyphen-minus before a digit breaks only after an
    // ASCII letter or digit, and a leading one only before an ASCII letter.
    ['8.-10. 17.-19. 50%-70%', ['8.-10.', '17.-19.', '50%-70%']],
    ['Bodø-2 1.-3. 5°-10°', ['Bodø-2', '1.-3.', '5°-10°']],
    ['(a)-1 kr.-5 é-1', ['(a)-1', 'kr.-5', 'é-1']],
    ['inn- og -økonomi -Åse', ['inn-', 'og', '-økonomi', '-Åse']],
    // A space then a format character: the character joins the word after.
    ['x \u200Eab y', ['x', '\u200Eab', 'y']],
    // Round 4 (Fable): a hyphen-minus before a digit that is not ASCII.
    ['12-\u0663\u0664 a-\u0663', ['12-\u0663\u0664', 'a-\u0663']],
    ['1-\u0663 a-\u0969', ['1-\u0663', 'a-\u0969']],
  ];
  // [text, with Intl.Segmenter, without it]
  const breaking: [string, string[], string[]][] = [
    ['Brann-Molde 2-1', ['Brann-', 'Molde', '2-', '1'], ['Brann-Molde', '2-1']],
    ['COVID-19 1a-2b', ['COVID-', '19', '1a-', '2b'], ['COVID-19', '1a-2b']],
    ['a–b 5–0 a‐b', ['a–', 'b', '5–', '0', 'a‐', 'b'], ['a–b', '5–0', 'a‐b']],
    ['Hva?Nei a…b', ['Hva?', 'Nei', 'a…', 'b'], ['Hva?Nei', 'a…b']],
    [
      'a?(b) 10:30-11:00',
      ['a?', '(b)', '10:30-', '11:00'],
      ['a?(b)', '10:30-11:00'],
    ],
    // Two hyphen-minuses break between them too; ? before one.
    ['a--b a?-b', ['a-', '-', 'b', 'a?', '-', 'b'], ['a--b', 'a?-b']],
    ['a-"b" a-(b)', ['a-', '"b"', 'a-', '(b)'], ['a-"b"', 'a-(b)']],
    // An em dash breaks on both sides, but next to a quote.
    ['a—b a—', ['a', '—', 'b', 'a', '—'], ['a—b', 'a—']],
    ['»—a', ['»—', 'a'], ['»—a']],
    // Closing punctuation before an opening bracket.
    [
      '(a)(b) a.(b) [a](b)',
      ['(a)', '(b)', 'a.', '(b)', '[a]', '(b)'],
      ['(a)(b)', 'a.(b)', '[a](b)'],
    ],
    // A leading -, … or ? before a letter, as Chromium breaks there.
    ['-ab …og ?x', ['-', 'ab', '…', 'og', '?', 'x'], ['-ab', '…og', '?x']],
    // Round 3 (Fable): after an ASCII letter or digit, a hyphen-minus
    // breaks before a digit.
    [
      'U-21 a1-2 1,5-2,5',
      ['U-', '21', 'a1-', '2', '1,5-', '2,5'],
      ['U-21', 'a1-2', '1,5-2,5'],
    ],
    // After a hyphen-minus, a second one before a digit does not break.
    ['12--34 12?-34', ['12-', '-34', '12?', '-34'], ['12--34', '12?-34']],
    // No break before an em dash after opening punctuation.
    ['a(—b a„—b', ['a(—', 'b', 'a„—', 'b'], ['a(—b', 'a„—b']],
  ];

  test('inside a run, a word ends where Chromium breaks a line', () => {
    for (const [text, expected] of inside)
      expect(words(text), text).toEqual(expected);
    for (const [text, expected] of breaking)
      expect(words(text), text).toEqual(expected);
    // A word joiner after a dash keeps the word whole.
    expect(words('aaaa a-\u2060b')).toEqual(['aaaa', 'a-\u2060b']);
  });

  for (const fallback of [false, true]) {
    test(`a zero-width space is white space between words${fallback ? ', without Intl.Segmenter' : ''}`, () => {
      // Round 3 (Opus, Fable): it was punctuation that joined its words.
      if (fallback) vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
      expect(words('aaaa a\u200Bb cc')).toEqual(['aaaa', 'a', 'b', 'cc']);
      expect(words('URL nrk.no/\u200Bsport/\u200Bfotball')).toEqual([
        'URL',
        'nrk.no/',
        'sport/',
        'fotball',
      ]);
      const el = document.createElement('p');
      el.textContent = 'a\u200Bb';
      split(el, { mask: true });
      expect(
        Array.from(el.childNodes, (n) => [n.nodeType, n.textContent])
      ).toEqual([
        [1, 'a'],
        [3, '\u200B'],
        [1, 'b'],
      ]);
      // Round 4 (Opus): by words, a mask before a zero-width space is in a
      // span that does not wrap, which Chromium breaks after only.
      const byWords = document.createElement('p');
      byWords.textContent = 'a\u200Bb c';
      split(byWords, { by: 'words', mask: true });
      expect(
        Array.from(byWords.childNodes, (n) =>
          n.nodeType === 3
            ? n.textContent
            : `${(n as HTMLElement).className || (n as HTMLElement).style.whiteSpace}:${n.textContent}`
        )
      ).toEqual(['nowrap:a', '\u200B', 'mask:b', ' ', 'mask:c']);
    });
  }

  // Round 4 (Opus): spaces that do not collapse (UAX #14 class BA) are
  // punctuation inside a run: no break before them, and after them before a
  // word or most punctuation, but not closing punctuation, `!`, `?`, `:`,
  // `/`, quotes, `-` or `–`.
  const T = '\u2009';
  const thin: [string, string[], string[]][] = [
    [
      `kl. 10${T}–${T}12 i dag`,
      ['kl.', `10${T}–${T}`, '12', 'i', 'dag'],
      ['kl.', `10${T}–${T}12`, 'i', 'dag'],
    ],
    // A figure dash after a thin space joins too (Fable, round 5).
    [
      `aaaa 10${T}\u2012${T}12 bb`,
      ['aaaa', `10${T}\u2012${T}`, '12', 'bb'],
      ['aaaa', `10${T}\u2012${T}12`, 'bb'],
    ],
    [
      `Han sa${T}: «nei»`,
      ['Han', `sa${T}:`, '«nei»'],
      ['Han', `sa${T}:`, '«nei»'],
    ],
    [`bbbb${T}! cc`, [`bbbb${T}!`, 'cc'], [`bbbb${T}!`, 'cc']],
    [`12${T}500 kr`, [`12${T}`, '500', 'kr'], [`12${T}500`, 'kr']],
    [`bb${T}% cc`, [`bb${T}`, '%', 'cc'], [`bb${T}%`, 'cc']],
    [`bb${T}(cc) dd`, [`bb${T}`, '(cc)', 'dd'], [`bb${T}(cc)`, 'dd']],
    [`bb${T}${T}cc`, [`bb${T}${T}`, 'cc'], [`bb${T}${T}cc`]],
    // At a run's start the space breaks before the word too, and between
    // spaces it is its own span.
    [`aa ${T}bb`, ['aa', T, 'bb'], ['aa', `${T}bb`]],
    [`aa ${T} bb`, ['aa', T, 'bb'], ['aa', T, 'bb']],
    // The others of the class.
    ...['\u2002', '\u2003', '\u2006', '\u200A', '\u205F', '\u1680'].map(
      (s): [string, string[], string[]] => [
        `bb${s}cc dd${s}: ee`,
        [`bb${s}`, 'cc', `dd${s}:`, 'ee'],
        [`bb${s}cc`, `dd${s}:`, 'ee'],
      ]
    ),
  ];

  for (const fallback of [false, true]) {
    test(`a thin space breaks only after it${fallback ? ', without Intl.Segmenter never inside a run' : ''}`, () => {
      if (fallback) vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
      for (const [text, expected, without] of thin)
        expect(words(text), text).toEqual(fallback ? without : expected);
    });
  }

  test('without Intl.Segmenter, the same words, but never split inside a run', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    for (const [text, expected] of inside)
      expect(words(text), text).toEqual(expected);
    for (const [text, , fallback] of breaking)
      expect(words(text), text).toEqual(fallback);
  });

  test('CJK punctuation leans: opening to the word after, other to the word before', () => {
    const got = words('東京「都」に住む、大阪');
    expect(got.join('')).toBe('東京「都」に住む、大阪');
    expect(got.some((w) => w.includes('「') && !w.startsWith('「'))).toBe(
      false
    );
    expect(got.some((w) => w.includes('」') && !w.endsWith('」'))).toBe(false);
    expect(got.some((w) => w.includes('、') && !w.endsWith('、'))).toBe(false);
  });

  test('by characters, a mask wrapper holds the word with its punctuation', () => {
    const el = document.createElement('p');
    el.textContent = '(ab), c';
    split(el, { mask: true });
    expect(Array.from(el.children).map((w) => w.textContent)).toEqual([
      '(ab),',
      'c',
    ]);
  });
});

describe('a long run without spaces splits in linear time (§8.4)', () => {
  /**
   * The least CPU time a split of `text` by words took in `times` rounds, in
   * ms. A round splits it until 20 ms have passed: the CPU clock advances at
   * the scheduler's ticks, 1 to 4 ms apart on Linux, so one short split can
   * read as no time at all.
   */
  const time = (text: string, times = 3): number => {
    let best = Infinity;
    for (let round = 0; round < times; round++) {
      let splits = 0;
      let ms = 0;
      const t0 = cpuMs();
      while (ms < 20) {
        const el = document.createElement('p');
        el.textContent = text;
        split(el, { by: 'words' });
        splits++;
        ms = cpuMs() - t0;
      }
      best = Math.min(best, ms / splits);
    }
    return best;
  };

  // Runs of one token per character that stay one word (`/` and `,` join
  // the words on both sides), or a few: what is timed is the word split,
  // not the DOM. breaksBefore() sliced the run at each token, so 16,000
  // characters took 0.4 s and ten times as many a hundred times as long.
  const runs: [string, string, number][] = [
    ['a/', 'a/'.repeat(8000), 1],
    ['a,', 'a,'.repeat(8000), 1],
    ['a/ with dashes', ('a/'.repeat(249) + 'a-').repeat(32), 32],
  ];

  test('16,000 characters in under 100 ms', () => {
    time('a/'.repeat(100)); // warm up
    for (const [name, text, n] of runs) {
      expect(text.length).toBe(16000);
      const el = document.createElement('p');
      el.textContent = text;
      expect(split(el, { by: 'words' }), name).toHaveLength(n);
      expect(time(text), name).toBeLessThan(100);
    }
  });

  // The least time of each length, for up to six rounds, until one passes: on
  // a loaded machine a split can take several times its own time, even on the
  // CPU clock. Eight times the text took 6 to 14 times as long, and 180 or
  // more with the run sliced at each token, so the bound is about twice the
  // one and under the 64 of a square.
  test('eight times the text in well under sixty-four times the time', () => {
    time('a/'.repeat(100)); // warm up
    for (const [name, text] of runs) {
      let short = Infinity;
      let long = Infinity;
      for (let round = 0; round < 6 && !(long / short < 30); round++) {
        short = Math.min(short, time(text.slice(0, 4000)));
        long = Math.min(long, time(text.repeat(2), 1));
      }
      expect(long / short, name).toBeLessThan(30);
    }
  }, 300_000);
});

describe('a long run is segmented a window at a time (§8.4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A seeded generator, so a failure repeats. */
  const random = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  // Pieces that segmenters treat by context: punctuation a window may end
  // after, and what the rules join across or look back past (`.`, `,`,
  // `:`, `'`, `"`, `_`, `@`, digits, Hebrew, regional indicators, emoji
  // with joiners, marks and joiners after a cut, viramas, CJK and Thai
  // dictionary runs, CJK punctuation, full-width forms).
  const PIECES = [
    'a',
    'bc',
    'Z',
    '1',
    '23',
    '٣',
    '.',
    ',',
    ':',
    ';',
    "'",
    '"',
    '_',
    '-',
    '@',
    '/',
    '?',
    '&',
    '=',
    '(',
    ')',
    '[',
    '#',
    '%',
    '+',
    '!',
    '~',
    '|',
    '\\',
    '́',
    '‍',
    '‌',
    '⁠',
    '﻿',
    '­',
    'א',
    'בג',
    '״',
    '׳',
    '🇳',
    '🇴',
    '🇳🇴',
    '👍🏽',
    '👨‍👩',
    '\u{1F3F4}',
    'क्ष',
    'ಕ್',
    'ಷ',
    'ஸ்ரீ',
    'က္က',
    'အင်္ဂ',
    'ा',
    'ာ',
    '日本',
    '語',
    'の',
    'カタカナ',
    'ー',
    '한국어',
    '。',
    '、',
    '「',
    '」',
    '！',
    '？',
    '（',
    '）',
    '，',
    '．',
    '：',
    'ภาษาไทย',
    'ไม่',
    'ພາສາ',
    'ខ្មែរ',
  ];
  const fuzz = (seed: number, length: number): string => {
    const next = random(seed);
    let out = '';
    while (out.length < length)
      out += PIECES[Math.floor(next() * PIECES.length)];
    return out;
  };
  const fit = (s: string, n: number) =>
    s.repeat(Math.ceil(n / s.length)).slice(0, n);
  const TEXTS: [string, string][] = [
    [
      'a URL',
      'https://example.com/' + fit('path/to/some-resource?q=v&x=1/', 3000),
    ],
    [
      'CJK',
      fit(
        '日本語の文章は空白なしで書かれます。東京都（とうきょうと）に住む！',
        3000
      ),
    ],
    ['Thai', fit('ภาษาไทยเขียนโดยไม่มีช่องว่างระหว่างคำ', 3000)],
    ['numbers', fit('1,000.50/2:30(a.b)c_d#e', 3000)],
    ['flags', fit('🇳🇴🇸🇪/🇩🇰', 3000)],
    ['marks after a cut', fit('ab/́́c(‍d)', 3000)],
    ['before a prepended number sign', 'x'.repeat(255) + fit('/؀a', 3000)],
    ['marked cuts, a real one every 1,000', fit(fit('/́a', 1000) + '/x', 6000)],
    ['one long grapheme', 'abe' + '́'.repeat(1000) + fit('a/b(c', 3000)],
    ['cuts 4,301 apart', fit('a'.repeat(4300) + '/', 9000)],
    ...Array.from({ length: 40 }, (_, k): [string, string] => [
      `fuzz ${k}`,
      fuzz(k + 1, 600 + k * 50),
    ]),
  ];
  const whole = (seg: Intl.Segmenter, text: string) =>
    Array.from(seg.segment(text), (s) => [s.segment, s.isWordLike]);
  const windowed = (seg: Intl.Segmenter, text: string) => {
    const out: [string, boolean | undefined][] = [];
    eachSegment(seg, text, (g, w) => out.push([g, w]));
    return out;
  };

  test('the segments of the whole text, by words and by graphemes', () => {
    for (const granularity of ['word', 'grapheme'] as const) {
      const seg = new Intl.Segmenter(undefined, { granularity });
      for (const [name, text] of TEXTS) {
        expect(text.length, name).toBeGreaterThan(512);
        expect(windowed(seg, text), `${granularity} ${name}`).toEqual(
          whole(seg, text)
        );
      }
    }
  });

  // Chromium 115's segmenter takes time in proportion to its input at each
  // segment: a URL of 16,000 characters took 127 ms to split by words, of
  // 64,000 1.8 s. This one counts that cost, the input's length at each segment,
  // and splits as the real one.
  const Real = Intl.Segmenter;
  let cost = 0;
  class Costly {
    readonly #seg: Intl.Segmenter;
    constructor(locale?: string, options?: Intl.SegmenterOptions) {
      this.#seg = new Real(locale, options);
    }
    resolvedOptions() {
      return this.#seg.resolvedOptions();
    }
    segment(input: string) {
      const segs = this.#seg.segment(input);
      return {
        *[Symbol.iterator]() {
          for (const s of segs) {
            cost += input.length;
            yield s;
          }
        },
        containing(i: number) {
          cost += input.length;
          return segs.containing(i);
        },
      };
    }
  }

  test("linear in the run's length with a segmenter that costs the whole input per segment", () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: Costly });
    const url = (n: number) =>
      'https://example.com/' + fit('path/to/some-resource?q=v&x=1/', n - 20);
    const cjk = (n: number) =>
      fit('日本語の文章は空白なしで書かれます。東京都に住んでいる。', n);
    for (const [name, text] of [
      ['a URL', url],
      ['CJK', cjk],
    ] as const) {
      for (const by of ['words', 'chars'] as const) {
        const costOf = (n: number) => {
          cost = 0;
          const el = document.createElement('p');
          el.textContent = text(n);
          split(el, { by });
          return cost;
        };
        const once = costOf(2000);
        // Ten times the text: ten times the cost, not a hundred.
        expect(costOf(20000) / once, `${name} by ${by}`).toBeLessThan(15);
      }
    }
  });

  test('a run where no cut ends a segment costs at most what it does whole, and two windows', () => {
    // Each `/` with a mark after it is one segment `/́`, which no window
    // may end after, and one long grapheme has no boundary in it: windows
    // that grew by doubling until they covered the run cost about 1.3
    // times the whole run in this segmenter's measure, and in Chromium
    // 115 (Sol: 64,000 `/́` 475 ms whole, 672 windowed).
    const runs: [string, Intl.SegmenterOptions['granularity'], string][] = [
      ['marked slashes', 'word', '/\u0301'],
      ['marked slashes in words', 'word', 'ab/\u0301c(\u200d'],
      ['one grapheme', 'grapheme', '\u0301'],
    ];
    for (const [name, granularity, piece] of runs) {
      for (const n of [16000, 64000]) {
        const text = (granularity === 'grapheme' ? 'a' : '') + fit(piece, n);
        const seg = new Costly(undefined, { granularity });
        cost = 0;
        const whole = Array.from(seg.segment(text), (s) => s.segment);
        const wholeCost = cost;
        cost = 0;
        const got: string[] = [];
        eachSegment(seg as unknown as Intl.Segmenter, text, (g) => got.push(g));
        expect(got, `${name} ${n}`).toEqual(whole);
        // Two windows of 256 and 512 code units, each at most 512 segments.
        expect(cost, `${name} ${n}`).toBeLessThanOrEqual(
          wholeCost + 512 * 256 + 512 * 512
        );
      }
    }
  });

  /** eachSegment()'s segments of `text` and their cost, and the whole's. */
  const costs = (
    granularity: Intl.SegmenterOptions['granularity'],
    text: string
  ) => {
    const seg = new Costly(undefined, { granularity });
    cost = 0;
    const whole = Array.from(seg.segment(text), (s) => s.segment);
    const wholeCost = cost;
    cost = 0;
    const got: string[] = [];
    eachSegment(seg as unknown as Intl.Segmenter, text, (g) => got.push(g));
    return { got, whole, cost, wholeCost };
  };

  test('by graphemes, short windows go on after one long grapheme', () => {
    // Opus: a grapheme of 1,001 code units, then a long URL. A window that
    // grew once and segmented the rest whole took 1.7 s in Chromium 115
    // (main 2.2 s); doubling until the grapheme ends keeps the windows
    // short after it (0.7 s).
    for (const n of [16000, 64000]) {
      const text =
        'ab' +
        'e' +
        '́'.repeat(1000) +
        'https://example.com/' +
        fit('path/to/some-resource?q=v&x=1/', n - 1023);
      const { got, whole, cost, wholeCost } = costs('grapheme', text);
      expect(got, `${n}`).toEqual(whole);
      expect(cost, `${n}`).toBeLessThan(wholeCost / 20);
    }
  });

  test('by words, a cut a mark follows does not end a grown window', () => {
    // Marked slashes, each `/́` one segment, with a real cut `/x` every
    // 1,000 code units, beyond a doubled window: the grown window goes on
    // to that cut, past the marked ones, so the windows stay short. Ending
    // it after the first `/` would leave the window with no boundary, and
    // the rest of the run would be segmented whole (Opus: 751 ms at 64,000 in Chromium 115,
    // 116 ms passing over them).
    const text = fit(fit('/́a', 1000) + '/x', 64000);
    const { got, whole, cost, wholeCost } = costs('word', text);
    expect(got).toEqual(whole);
    expect(cost).toBeLessThan(wholeCost / 20);
  });

  test('by words, a cut before a prepended number sign ends a grown window', () => {
    // Sol: Node and Chromium 158 break `/؀a` after the `/`, so a grown
    // window may end there (U+0600 is a format character, but not one the
    // segmenters join to what comes before); taking it for one that
    // clings made the whole run be segmented as one.
    const text = 'x'.repeat(255) + fit('/؀a', 64000);
    const { got, whole, cost, wholeCost } = costs('word', text);
    expect(got).toEqual(whole);
    expect(cost).toBeLessThan(wholeCost / 20);
  });

  test('by words, a cut before U+16FF0 or U+16FF1 ends a grown window', () => {
    // Sol, Opus: the Vietnamese reading marks are spacing marks, but every
    // segmenter breaks before them; taken for marks that cling, the run had
    // no cut a window could end at and was segmented whole (192M against
    // 3.26M in 67 windows).
    for (const mark of ['\u{16FF0}', '\u{16FF1}']) {
      const text = fit(`/${mark}a`, 16000);
      const { got, whole, cost, wholeCost } = costs('word', text);
      expect(got).toEqual(whole);
      expect(cost).toBeLessThan(wholeCost / 20);
    }
  });

  test('by words, a new window whose first cut is past its margin grows before it is segmented', () => {
    // Marked cuts `/́`, no boundary, with a real cut `/x` 251 and 401 code
    // units apart, past a window's first 240: segmented first, each new
    // window of 256 would find no boundary and grow to at least 512 (55.8M
    // and 34.8M against 12.2M and 18.5M grown at once). Opus: with a real
    // cut every 300, 135 ms in Chromium 115 against 51.
    for (const k of [83, 133]) {
      const piece = '/́a'.repeat(k) + '/x';
      const text = fit(piece, 64000);
      const { got, whole, cost } = costs('word', text);
      expect(got, `${piece.length}`).toEqual(whole);
      // One window per cut, of the piece and MARGIN code units, a segment
      // a code unit at most.
      const windows = Math.ceil(64000 / piece.length);
      expect(cost, `${piece.length}`).toBeLessThanOrEqual(
        windows * (piece.length + 16) ** 2
      );
    }
  });
});

describe('the text around an inline element is read again only when it changes (§8.4)', () => {
  /** A block with Latin text and inline elements in it, in the document. */
  const block = (n: number) => {
    const p = document.createElement('p');
    p.append('Hello there, ');
    const spans = Array.from({ length: n }, (_, k) => {
      const span = document.createElement('span');
      span.style.display = 'inline';
      span.textContent = `abc def ${k}`;
      p.append(span, ' world ');
      return span;
    });
    document.body.append(p);
    return { p, spans };
  };
  /** Counts the reads of `el.textContent`. */
  const countReads = (el: Element) => {
    let proto: object | null = el;
    let desc: PropertyDescriptor | undefined;
    while (proto && !desc) {
      desc = Object.getOwnPropertyDescriptor(proto, 'textContent');
      proto = Object.getPrototypeOf(proto);
    }
    const reads = { n: 0 };
    Object.defineProperty(el, 'textContent', {
      configurable: true,
      get() {
        reads.n++;
        return desc!.get!.call(this);
      },
      set(v: string) {
        desc!.set!.call(this, v);
      },
    });
    return reads;
  };
  /** Whether a split of `el` keeps inline spans. */
  const inline = (el: Element) =>
    split(el, { by: 'words' })[0]!.style.display !== 'inline-block';

  test('a repeat split, or a split of another element in the block, does not read its text', () => {
    const { p, spans } = block(10);
    const reads = countReads(p);
    expect(inline(spans[0]!)).toBe(false);
    expect(reads.n).toBe(1);
    // Read on every split, a million characters made 100 repeat splits
    // 201 ms in Chromium 158 and 284 ms in 115 (Sol).
    for (let k = 0; k < 100; k++) split(spans[0]!, { by: 'words' });
    // The other elements' first splits change the block's children, not
    // its text, and the repeat splits change nothing.
    for (const span of spans) split(span, { by: 'words' });
    for (const span of spans) split(span, { by: 'words' });
    expect(reads.n).toBe(1);
    p.remove();
  });

  test('a comment changed before each split leaves the text unread, and text data still counts', async () => {
    // A comment is not in textContent: changed before each of 100 cached
    // splits in a million characters, it made them 330 ms in Chromium 115,
    // not 1.5 (Sol).
    const { p, spans } = block(1);
    const el = spans[0]!;
    const comment = document.createComment('x');
    p.append(comment);
    const reads = countReads(p);
    expect(inline(el)).toBe(false);
    for (let k = 0; k < 100; k++) {
      comment.data = `x${k}`;
      split(el, { by: 'words' });
    }
    // After the observer's callback has run.
    comment.data = 'y';
    await new Promise((r) => setTimeout(r, 0));
    expect(inline(el)).toBe(false);
    expect(reads.n).toBe(1);
    (p.firstChild as Text).data = 'שלום ';
    expect(inline(el)).toBe(true);
    expect(reads.n).toBe(2);
    p.remove();
  });

  test('a split that puts back spans whose text changed since counts as a change of the text around', () => {
    const { p, spans } = block(2);
    const [el, other] = spans as [HTMLElement, HTMLElement];
    expect(inline(other)).toBe(false);
    const words = split(el, { by: 'words' });
    expect(words[0]!.style.display).toBe('inline-block');
    // A render puts the same text back, and the first span, out of the page
    // now, is given a Hebrew word. The next split puts its spans back, the
    // Hebrew word with them: it reads the text around before, which is
    // Latin, and its own change must count.
    el.textContent = el.textContent;
    words[0]!.textContent = 'שלום';
    split(el, { by: 'words' });
    expect(p.textContent).toContain('שלום');
    expect(inline(other)).toBe(true);
    p.remove();
  });

  test('a change of the text around flips the next split, at once or after the observer has run', async () => {
    const { p, spans } = block(2);
    const [el, other] = spans as [HTMLElement, HTMLElement];
    expect(inline(el)).toBe(false);
    // A Hebrew word added next to it, and removed.
    const hebrew = document.createTextNode(' שלום');
    el.after(hebrew);
    expect(inline(el)).toBe(true);
    hebrew.remove();
    expect(inline(el)).toBe(false);
    // After the observer's callback has run.
    el.before(hebrew);
    await new Promise((r) => setTimeout(r, 0));
    expect(inline(el)).toBe(true);
    hebrew.remove();
    await new Promise((r) => setTimeout(r, 0));
    expect(inline(el)).toBe(false);
    // Text data changed in place, the same length, and changed back.
    const first = p.firstChild as Text;
    const latin = first.data;
    first.data = 'שלום'.padEnd(latin.length, '!');
    expect(inline(el)).toBe(true);
    first.data = latin;
    expect(inline(el)).toBe(false);
    // Deep in another element of the block.
    const b = document.createElement('b');
    b.append(document.createElement('i'));
    p.append(b);
    expect(inline(el)).toBe(false);
    b.firstChild!.textContent = 'עולם';
    expect(inline(el)).toBe(true);
    b.remove();
    expect(inline(el)).toBe(false);
    // A change made before another element's split still counts: that
    // split drops only its own changes. Mongolian, a cursive script, keeps
    // inline spans by its text alone, so its split does not read the text
    // around it before it fills the element.
    const mongolian = document.createElement('span');
    mongolian.style.display = 'inline';
    mongolian.textContent = 'ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ';
    p.append(mongolian);
    expect(inline(el)).toBe(false);
    el.after(hebrew);
    expect(inline(mongolian)).toBe(true);
    expect(inline(el)).toBe(true);
    hebrew.remove();
    mongolian.textContent = 'ᠮᠣᠩᠭᠣᠯ';
    expect(inline(mongolian)).toBe(true);
    expect(inline(el)).toBe(false);
    expect(inline(other)).toBe(false);
    p.remove();
  });

  test('the text of a shadow root the walk comes up through counts, and its changes', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const span = document.createElement('span');
    span.style.display = 'inline';
    span.textContent = 'abc def';
    root.append('Hello ', span);
    document.body.append(host);
    expect(inline(span)).toBe(false);
    const hebrew = document.createTextNode(' שלום');
    root.append(hebrew);
    expect(inline(span)).toBe(true);
    hebrew.remove();
    expect(inline(span)).toBe(false);
    host.remove();
  });
});

describe('no-break spaces hold a group together (§8.4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const NB = '\u00A0';
  const kids = (el: Element) =>
    Array.from(el.childNodes, (n) =>
      n.nodeType !== 1
        ? `text:${n.textContent}`
        : (n as HTMLElement).className === 'mask'
          ? `mask:${n.textContent}`
          : /^(word|char)$/.test((n as HTMLElement).className)
            ? `span:${n.textContent}`
            : `${(n as HTMLElement).style.whiteSpace === 'nowrap' ? 'nowrap' : 'wrap'}:${n.textContent}`
    );
  const make = (text: string) => {
    const el = document.createElement('p');
    el.textContent = text;
    return el;
  };

  for (const fallback of [false, true]) {
    test(`a group joined by U+00A0, U+2007, U+202F, U+2060 or U+FEFF${fallback ? ', without Intl.Segmenter' : ''}`, () => {
      if (fallback) vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
      const text = `aaa 1${NB}000${NB}kr b`;
      // Each word its own span, unmasked as masked; unmasked, the group's
      // spans are in one span that does not wrap too, as they are
      // inline-block.
      const plain = make(text);
      expect(split(plain, { by: 'words' }).map((s) => s.textContent)).toEqual([
        'aaa',
        '1',
        '000',
        'kr',
        'b',
      ]);
      expect(plain.textContent).toBe(text);
      expect(kids(plain)).toEqual([
        'span:aaa',
        'text: ',
        `nowrap:1${NB}000${NB}kr`,
        'text: ',
        'span:b',
      ]);
      expect(
        Array.from(plain.children[1]!.childNodes, (n) => n.nodeName)
      ).toEqual(['SPAN', '#text', 'SPAN', '#text', 'SPAN']);
      // Unmasked by characters, each word's spans and the group in one.
      const plainChars = make(text);
      split(plainChars);
      expect(kids(plainChars)).toEqual([
        'nowrap:aaa',
        'text: ',
        `nowrap:1${NB}000${NB}kr`,
        'text: ',
        'nowrap:b',
      ]);
      // Masked by words: the group's masks in one span that does not wrap.
      const masked = make(text);
      const spans = split(masked, { by: 'words', mask: true });
      expect(spans.map((s) => s.textContent)).toEqual([
        'aaa',
        '1',
        '000',
        'kr',
        'b',
      ]);
      expect(masked.textContent).toBe(text);
      expect(kids(masked)).toEqual([
        'mask:aaa',
        'text: ',
        `nowrap:1${NB}000${NB}kr`,
        'text: ',
        'mask:b',
      ]);
      const wrap = masked.children[1] as HTMLElement;
      expect(Array.from(wrap.children, (m) => m.className)).toEqual([
        'mask',
        'mask',
        'mask',
      ]);
      // By characters, the wrapper covers the group.
      const chars = make(text);
      split(chars, { mask: true });
      expect(kids(chars)).toEqual([
        'nowrap:aaa',
        'text: ',
        `nowrap:1${NB}000${NB}kr`,
        'text: ',
        'nowrap:b',
      ]);
      // The other joiners, and a no-break space after punctuation.
      for (const [t, group] of [
        [`kl.${NB}19 i`, `kl.${NB}19`],
        [`aa 17.${NB}mai`, `17.${NB}mai`],
        [`H.${NB}M. Kongen`, `H.${NB}M.`],
        [`a${NB}b c`, `a${NB}b`],
        ['a\u2007b c', 'a\u2007b'],
        ['x 1\u202F000', '1\u202F000'],
        ['x a\u2060b', 'a\u2060b'],
        ['x a\uFEFFb', 'a\uFEFFb'],
      ]) {
        for (const mask of [true, false]) {
          const el = make(t!);
          split(el, { by: 'words', mask });
          expect(el.textContent).toBe(t);
          const tops = Array.from(el.children, (c) => c.textContent);
          expect(tops, `${t} ${mask}`).toContain(group);
        }
      }
      // A no-break space at an edge or next to a space joins no other
      // word, but goes with the mask next to it in a span that does not
      // wrap (round 4, Fable), in all four modes.
      const edge = make(`${NB}aa ${NB}bb${NB}`);
      expect(
        split(edge, { by: 'words', mask: true }).map((s) => s.textContent)
      ).toEqual(['aa', 'bb']);
      expect(kids(edge)).toEqual([
        `nowrap:${NB}aa`,
        'text: ',
        `nowrap:${NB}bb${NB}`,
      ]);
      const edgeChars = make(`${NB}aa ${NB}bb${NB}`);
      split(edgeChars, { mask: true });
      expect(kids(edgeChars)).toEqual([
        `nowrap:${NB}aa`,
        'text: ',
        `nowrap:${NB}bb${NB}`,
      ]);
      for (const by of ['words', 'chars'] as const) {
        const edgePlain = make(`${NB}aa ${NB}bb${NB}`);
        split(edgePlain, { by });
        expect(kids(edgePlain), by).toEqual([
          `nowrap:${NB}aa`,
          'text: ',
          `nowrap:${NB}bb${NB}`,
        ]);
      }
      for (const [t, wrapped] of [
        [`Dette er${NB} viktig`, `er${NB}`],
        [`aaaa ${NB}bbb cc`, `${NB}bbb`],
        [`aa${NB} ${NB}bb`, `${NB}bb`],
      ]) {
        for (const by of ['words', 'chars'] as const) {
          for (const mask of [true, false]) {
            const el = make(t!);
            split(el, { by, mask });
            expect(el.textContent).toBe(t);
            expect(kids(el), `${by} ${mask} ${t}`).toContain(
              `nowrap:${wrapped}`
            );
          }
        }
      }
      // Round 3 (all four): no-break spaces in a row are one joiner, as
      // the fallback's run of white space is, in all four modes.
      for (const [t, group] of [
        [`a${NB}${NB}b c`, `a${NB}${NB}b`],
        [`aaaa 1${NB}${NB}000 kr bb`, `1${NB}${NB}000`],
        [`aaa kl.${NB}${NB}19 bb`, `kl.${NB}${NB}19`],
        [`x a\u2007${NB}b`, `a\u2007${NB}b`],
      ]) {
        const byWords = make(t!);
        expect(
          split(byWords, { by: 'words', mask: true }).map((s) => s.textContent),
          t
        ).not.toContain(group);
        expect(kids(byWords), t).toContain(`nowrap:${group}`);
        expect(byWords.textContent).toBe(t);
        const byChars = make(t!);
        split(byChars, { mask: true });
        expect(kids(byChars), t).toContain(`nowrap:${group}`);
        expect(byChars.textContent).toBe(t);
        for (const by of ['words', 'chars'] as const) {
          const plain = make(t!);
          split(plain, { by });
          expect(kids(plain), `${by} ${t}`).toContain(`nowrap:${group}`);
        }
      }
      // A no-break space next to a space is a break, as the space is, and
      // goes with the word before it.
      const mixed = make(`aa${NB} bb`);
      split(mixed, { by: 'words', mask: true });
      expect(kids(mixed)).toEqual([`nowrap:aa${NB}`, 'text: ', 'mask:bb']);
      const mixedPlain = make(`aa${NB} bb`);
      split(mixedPlain, { by: 'words' });
      expect(kids(mixedPlain)).toEqual([`nowrap:aa${NB}`, 'text: ', 'span:bb']);
    });
  }

  test('a re-render puts back a group wrapper a render emptied', () => {
    const el = make(`aa 1${NB}000 kr`);
    const spans = split(el, { by: 'words', mask: true });
    const wrap = el.children[1] as HTMLElement;
    wrap.textContent = wrap.textContent;
    expect(split(el, { by: 'words', mask: true })).toBe(spans);
    expect(spans.every((s) => el.contains(s))).toBe(true);
    expect(el.children[1]).toBe(wrap);
    expect(el.textContent).toBe(`aa 1${NB}000 kr`);
  });
});

describe('lines (§8.4)', () => {
  // happy-dom has no layout: give each element its box.
  function layout(
    el: HTMLElement,
    top: number,
    height: number,
    parent: Element | null
  ): void {
    Object.defineProperty(el, 'offsetTop', { value: top });
    Object.defineProperty(el, 'offsetHeight', { value: height });
    Object.defineProperty(el, 'offsetParent', { value: parent });
  }

  test('a span starts a line at or below the previous one’s middle', () => {
    const el = document.createElement('p');
    el.textContent = 'a b c d e';
    const spans = split(el, { by: 'words' });
    const tops = [0, 9, 20, 30, 49];
    spans.forEach((s, i) => layout(s, tops[i]!, 20, el));
    expect(lines(spans)).toEqual([
      [spans[0], spans[1]],
      [spans[2]],
      [spans[3]],
      [spans[4]],
    ]);
    expect(lines([])).toEqual([]);
  });

  test('masked spans are measured by their masks', () => {
    const el = document.createElement('p');
    el.textContent = 'a b c';
    const spans = split(el, { by: 'words', mask: true });
    spans.forEach((s, i) => {
      layout(s, 1000 * i, 20, el);
      layout(s.parentElement!, i < 2 ? 0 : 24, 20, el);
    });
    expect(lines(spans)).toEqual([[spans[0], spans[1]], [spans[2]]]);
  });

  test('spans with different offset parents, or none, are an error', () => {
    const el = document.createElement('p');
    el.textContent = 'a b';
    const spans = split(el, { by: 'words' });
    layout(spans[0]!, 0, 20, el);
    layout(spans[1]!, 0, 20, document.body);
    expect(() => lines(spans)).toThrow(/share an offset parent/);
    const none = document.createElement('p');
    none.textContent = 'a';
    const lone = split(none, { by: 'words' });
    layout(lone[0]!, 0, 20, null);
    expect(() => lines(lone)).toThrow(
      /no offset parent: it is position: fixed, display: none \(or inside such an element\), or not in the document/
    );
  });

  test("by characters with masks, measured by the masks inside each word's wrapper", () => {
    const el = document.createElement('p');
    el.textContent = 'ab cd';
    const spans = split(el, { mask: true });
    spans.forEach((s, i) => {
      layout(s, 1000 * i, 20, el);
      layout(s.parentElement!, i < 2 ? 0 : 24, 20, el);
    });
    expect(lines(spans)).toEqual([
      [spans[0], spans[1]],
      [spans[2], spans[3]],
    ]);
  });
});
