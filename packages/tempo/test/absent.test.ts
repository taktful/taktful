import { afterEach, describe, expect, test } from 'vitest';
import {
  absent,
  createPlayer,
  createProgram,
  fromTo,
  from,
  repeat,
  set,
  timeline,
  to,
  type Animation,
} from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';
import { exportFrames, live } from './support/live.ts';

// absent (issue 1, item 75): a set's value that removes a declaration or an
// attribute while the set wins, even one the page had.

const lin = { ease: 'linear' } as const;

function el(html = '<div></div>'): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  const e = host.firstElementChild as HTMLElement;
  document.body.append(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

function message(f: () => unknown): string {
  try {
    f();
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

function sheet(css: string): void {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
}

describe('where absent goes', () => {
  test('a set takes it, literal or from a function value', () => {
    const a = el('<div hidden style="opacity: 0.5"></div>');
    const p = createProgram();
    p.place(set(a, { opacity: absent, 'attr:hidden': () => absent }), {
      at: 0,
    });
    p.write(0);
    expect(a.style.opacity).toBe('');
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(p.check()).toEqual([]);
  });

  test('a tween refuses it: to, from, fromTo, keyframes and a function value', () => {
    const a = el('<div style="opacity: 0.5"></div>');
    const refused =
      "<div> opacity: absent is a set's value; a tween's from, to and keyframes need values to interpolate";
    const place = (
      anim: Parameters<ReturnType<typeof createProgram>['place']>[0]
    ) => message(() => createProgram().place(anim, { at: 0 }));
    expect(place(to(a, { opacity: absent }))).toBe(refused);
    expect(place(to(a, { opacity: () => absent }))).toBe(refused);
    expect(place(from(a, { opacity: absent }))).toBe(refused);
    expect(place(fromTo(a, { opacity: absent }, { opacity: 1 }))).toBe(refused);
    expect(place(fromTo(a, { opacity: 0 }, { opacity: absent }))).toBe(refused);
    expect(place(to(a, { opacity: [0, absent] }))).toBe(refused);
    expect(
      place(to(a, { keyframes: [{ opacity: 0 }, { opacity: absent }] }))
    ).toBe(refused);
    // The literal builds: where it may go is decided at bind, as for a
    // function value's.
    expect(() => to(a, { opacity: absent })).not.toThrow();
  });

  test('text and a plain object refuse it', () => {
    const a = el('<div>3</div>');
    expect(
      message(() => createProgram().place(set(a, { text: absent }), { at: 0 }))
    ).toBe(
      '<div> text: absent on text, which is no declaration or attribute to remove'
    );
    const o = { n: 1 };
    expect(
      message(() => createProgram().place(set(o, { n: absent }), { at: 0 }))
    ).toBe(
      "object n: absent on a plain object's property, which is no declaration or attribute to remove"
    );
  });

  test('map, switch and compose: add refuse it', () => {
    const a = el('<div style="opacity: 0.5"></div>');
    expect(
      message(() =>
        set(a, { opacity: { to: absent, map: (v: number) => v } as never })
      )
    ).toBe("set opacity: a value map's to must be a finite number, got absent");
    expect(
      message(() =>
        createProgram().place(
          set(a, { opacity: { to: () => absent, map: (v: number) => v } }),
          { at: 0 }
        )
      )
    ).toBe('<div> opacity: absent with map; a value map gives numbers');
    expect(
      message(() =>
        createProgram().place(
          set(a, { opacity: { to: absent, switch: 0.5 } }),
          { at: 0 }
        )
      )
    ).toBe(
      '<div> opacity: absent with switch; a set shows its value at its time'
    );
    expect(
      message(() =>
        createProgram().place(
          set(a, { opacity: { to: absent, compose: 'add' } }),
          { at: 0 }
        )
      )
    ).toBe(
      "<div> opacity: absent with compose: 'add', which has nothing to add"
    );
    // A default 'add' falls back to 'replace' on it.
    const p = createProgram();
    p.place(
      timeline({ defaults: { compose: 'add' } }).set(a, { opacity: absent }),
      { at: 0 }
    );
    p.write(0);
    expect(a.style.opacity).toBe('');
  });

  test("compose: 'add' above it is a bind error", () => {
    const a = el('<div style="translate: none; opacity: 0.5"></div>');
    const p = createProgram();
    p.place(set(a, { opacity: absent }), { at: 0 });
    const over =
      '<div> opacity: there is no value to add to: an absent set ranks below this track';
    expect(
      message(() =>
        p.place(to(a, { opacity: 0.2, compose: 'add', duration: 100 }), {
          at: 10,
        })
      )
    ).toBe(over);
    expect(
      message(() =>
        p.place(
          timeline({ defaults: { compose: 'add' } }).to(a, {
            opacity: 0.2,
            duration: 100,
          }),
          { at: 10 }
        )
      )
    ).toBe(`${over} (compose: 'add' from the timeline defaults)`);
    // In one placement, either order.
    const b = el('<div style="opacity: 0.5"></div>');
    const same =
      "<div> opacity: absent and a compose: 'add' track on opacity in one placement; the add would have nothing to add to";
    expect(
      message(() =>
        createProgram().place(
          timeline()
            .to(b, { opacity: 0.2, compose: 'add', duration: 100 })
            .set(b, { opacity: absent }),
          { at: 0 }
        )
      )
    ).toBe(same);
    expect(
      message(() =>
        createProgram().place(
          timeline()
            .set(b, { opacity: absent })
            .to(b, { opacity: 0.2, compose: 'add', duration: 100 }),
          { at: 0 }
        )
      )
    ).toBe(
      '<div> opacity: there is no value to add to: an absent set ranks below this track'
    );
    // An add placed before it, which it ranks above, is fine.
    const c = el('<div style="opacity: 0.5"></div>');
    const q = createProgram();
    q.place(to(c, { opacity: 0.2, compose: 'add', duration: 100 }), { at: 0 });
    expect(
      message(() => q.place(set(c, { opacity: absent }), { at: 50 }))
    ).toBe('ok');
  });

  test('attr:style is a bind error, whatever its value', () => {
    const a = el('<div style="opacity: 0.5"></div>');
    const refused =
      '<div> attr:style: the style attribute holds the inline declarations tempo writes and puts back one by one; animate the properties instead';
    for (const v of [absent, 'opacity: 0', () => 'color: red'] as const) {
      expect(
        message(() =>
          createProgram().place(set(a, { 'attr:style': v as never }), {
            at: 0,
          })
        )
      ).toBe(refused);
    }
    expect(
      message(() =>
        createProgram().place(
          fromTo(
            a,
            { 'attr:style': 'opacity: 0' },
            { 'attr:style': 'opacity: 1' }
          ),
          { at: 0 }
        )
      )
    ).toBe(refused);
  });

  test('a property the page does not know is refused', () => {
    const a = el();
    expect(
      message(() =>
        createProgram().place(set(a, { notAProperty: absent }), { at: 0 })
      )
    ).toBe('<div> notAProperty: unknown property');
  });
});

describe('what absent does', () => {
  test('an attribute and an inline !important declaration the page had are removed, and put back on reset and restore', () => {
    const a = el(
      '<div hidden data-n="3" style="opacity: 0.5 !important; color: red"></div>'
    );
    const p = createProgram();
    p.place(
      set(a, { opacity: absent, 'attr:hidden': absent, 'attr:data-n': absent }),
      { at: 0 }
    );
    p.write(0);
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(a.hasAttribute('data-n')).toBe(false);
    expect(a.style.getPropertyValue('opacity')).toBe('');
    expect(a.style.color).toBe('red');
    expect(p.check()).toEqual([]);
    // A reset: the next period's write puts the page's values back.
    p.reset({ at: 100 });
    p.write(100);
    expect(a.hasAttribute('hidden')).toBe(true);
    expect(a.getAttribute('data-n')).toBe('3');
    expect(a.style.getPropertyValue('opacity')).toBe('0.5');
    expect(a.style.getPropertyPriority('opacity')).toBe('important');
    // restore() too.
    const b = el('<div hidden style="opacity: 0.5 !important"></div>');
    const q = createProgram();
    q.place(set(b, { opacity: absent, 'attr:hidden': absent }), { at: 0 });
    q.write(0);
    expect(b.hasAttribute('hidden')).toBe(false);
    q.restore();
    expect(b.hasAttribute('hidden')).toBe(true);
    expect(b.style.getPropertyValue('opacity')).toBe('0.5');
    expect(b.style.getPropertyPriority('opacity')).toBe('important');
  });

  // Issue 1, item 132: absent that empties the inline style removes the
  // style attribute, and restore and reset put back the page's. happy-dom
  // drops an emptied attribute on its own, where Chrome keeps style="", so
  // the removal itself is shown in e2e/absent-alpha.spec.ts.
  test("absent that empties the inline style leaves no style attribute; restore and reset put back the page's", () => {
    // The style attribute, or none, by its declarations in name order.
    const style = (e: HTMLElement) =>
      e.hasAttribute('style')
        ? `"${Array.from(e.style)
            .sort()
            .map((n) => `${n}: ${e.style.getPropertyValue(n)};`)
            .join(' ')}"`
        : 'none';
    // The markup, whether a tween writes before absent, and what shows
    // while absent wins.
    const cases = [
      ['<div style="opacity:.5"></div>', false, 'none'],
      ['<div style="opacity:.5; color: red"></div>', false, '"color: red;"'],
      ['<div></div>', true, 'none'],
      ['<div style=""></div>', true, 'none'],
      // Nothing for absent to remove, the page's style="" stays: e2e only,
      // as happy-dom's removeProperty drops an empty attribute too.
    ] as const;
    for (const how of ['restore', 'reset'] as const) {
      for (const [html, tween, during] of cases) {
        const a = el(html);
        const before = style(a);
        const p = createProgram();
        if (tween)
          p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100 }), {
            at: 0,
          });
        p.place(set(a, { opacity: absent }), { at: 200 });
        p.write(50);
        p.write(200);
        expect([html, tween, style(a)]).toEqual([html, tween, during]);
        expect(p.check()).toEqual([]);
        if (how === 'restore') p.restore();
        else {
          p.reset({ at: 300 });
          p.write(300);
        }
        expect([how, html, tween, style(a)]).toEqual([
          how,
          html,
          tween,
          before,
        ]);
        a.remove();
      }
    }
  });

  test('it masks what ranks below, a higher track writes over it, and release shows what is below', () => {
    sheet('.s { opacity: 0.6; }');
    const a = el('<div class="s" style="opacity: 0.8"></div>');
    const p = createProgram();
    p.place(to(a, { opacity: 0.2, duration: 100, ...lin }), { at: 0 });
    const gone = p.place(set(a, { opacity: absent }), { at: 50 });
    p.place(
      fromTo(
        a,
        { opacity: 0 },
        { opacity: 1, duration: 100, fill: 'none', ...lin }
      ),
      { at: 200 }
    );
    const at = (T: number) => {
      p.write(T);
      expect(p.check()).toEqual([]);
      return a.style.opacity || '-';
    };
    expect(at(25)).toBe('0.65');
    expect(at(60)).toBe('-');
    expect(getComputedStyle(a).opacity).toBe('0.6');
    expect(at(250)).toBe('0.5');
    // fill: 'none': absent again after the tween.
    expect(at(301)).toBe('-');
    p.release(gone, { at: 400 });
    // What ranks below shows again: the to(), held at its end.
    expect(at(400)).toBe('0.2');
    // Seeking back follows time.
    expect(at(60)).toBe('-');
    expect(at(25)).toBe('0.65');
    expect(at(250)).toBe('0.5');
    expect(at(450)).toBe('0.2');
  });

  test('seeking back and forth across it keeps check() empty', () => {
    const a = el('<div hidden style="opacity: 0.5 !important"></div>');
    const p = createProgram();
    p.place(
      timeline()
        .set(a, { 'attr:hidden': absent, opacity: absent }, 100)
        .set(a, { 'attr:hidden': '' }, 300)
        .fromTo(
          a,
          { opacity: 0.9 },
          { opacity: 0.1, duration: 100, fill: 'forwards', ...lin },
          400
        ),
      { at: 0 }
    );
    const shown = () =>
      `${a.hasAttribute('hidden')} ${a.style.getPropertyValue('opacity') || '-'}${a.style.getPropertyPriority('opacity') ? '!' : ''}`;
    const states: string[] = [];
    for (const T of [0, 150, 350, 450, 600, 150, 0, 350, 120, 600, 50]) {
      p.write(T);
      expect(p.check()).toEqual([]);
      states.push(`${T}: ${shown()}`);
    }
    expect(states).toEqual([
      '0: true 0.5!',
      '150: false -',
      '350: true -',
      '450: true 0.5!',
      '600: true 0.1!',
      '150: false -',
      '0: true 0.5!',
      '350: true -',
      '120: false -',
      '600: true 0.1!',
      '50: true 0.5!',
    ]);
  });

  test('a shorthand is absent in every longhand', () => {
    const a = el('<div style="padding: 1px 2px 3px 4px"></div>');
    const p = createProgram();
    p.place(set(a, { padding: absent }), { at: 0 });
    p.write(0);
    for (const side of ['top', 'right', 'bottom', 'left'])
      expect(a.style.getPropertyValue(`padding-${side}`)).toBe('');
    expect(p.check()).toEqual([]);
    p.restore();
    expect(a.style.padding).toBe('1px 2px 3px 4px');
  });

  test('a custom property', () => {
    const a = el('<div style="--c: 4"></div>');
    const p = createProgram();
    p.place(set(a, { '--c': absent }), { at: 0 });
    p.write(0);
    expect(a.style.getPropertyValue('--c')).toBe('');
    expect(p.check()).toEqual([]);
  });

  test('sample() gives it as a discrete value marked absent', () => {
    const a = el('<div style="opacity: 0.5"></div>');
    const p = createProgram();
    p.place(set(a, { opacity: absent }), { at: 0 });
    expect(p.sample(0).get(a)?.get('opacity')).toMatchObject({
      type: 'discrete',
      absent: true,
    });
  });

  test('a value the page sets meanwhile where it had none is flagged, and restore and reset put the page back to nothing', () => {
    const run = () => {
      const a = el();
      const p = createProgram();
      p.place(set(a, { opacity: absent, 'attr:hidden': absent }), { at: 0 });
      p.write(0);
      expect(p.check()).toEqual([]);
      a.style.opacity = '0.5';
      a.setAttribute('hidden', '');
      expect(p.check()).toEqual([
        expect.objectContaining({ channel: 'opacity', expected: null }),
        expect.objectContaining({ channel: 'attr:hidden', expected: null }),
      ]);
      return { a, p };
    };
    const r = run();
    r.p.restore();
    expect(r.a.style.opacity).toBe('');
    expect(r.a.hasAttribute('hidden')).toBe(false);
    const s = run();
    s.p.reset({ at: 100 });
    s.p.write(100);
    expect(s.a.style.opacity).toBe('');
    expect(s.a.hasAttribute('hidden')).toBe(false);
    expect(s.p.check()).toEqual([]);
  });

  test("it survives a rewind, the frame window's put-back, and a detach and reconnect", () => {
    const a = el('<div hidden></div>');
    const p = createProgram();
    p.place(set(a, { 'attr:hidden': absent }), { at: 0 });
    p.write(0);
    const m = p.mark();
    p.place(set(a, { 'attr:hidden': 'x' }), { at: 10 });
    p.write(10);
    expect(a.getAttribute('hidden')).toBe('x');
    // A rewind restores, as restore() does; the next write is absent again.
    p.rewind(m);
    expect(a.getAttribute('hidden')).toBe('');
    p.write(20);
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(p.check()).toEqual([]);
    // Out of the page, the baseline is put back; back in and woken, absent
    // again.
    a.remove();
    p.write(30);
    expect(a.hasAttribute('hidden')).toBe(true);
    document.body.append(a);
    p.invalidate(a);
    p.write(40);
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(p.check()).toEqual([]);
    // The page changing it is a violation while absent wins.
    a.setAttribute('hidden', '');
    expect(p.check()).toEqual([
      expect.objectContaining({ channel: 'attr:hidden', expected: null }),
    ]);
  });

  test('a failed bind and a reset inside the frame window put the painted absence back', () => {
    const a = el('<div hidden style="opacity: 0.5"></div>');
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(set(a, { 'attr:hidden': absent, opacity: absent }));
    clock.advance(50);
    clock.frameOnly();
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(a.style.opacity).toBe('');
    // No value to capture: the bind fails and nothing is kept.
    expect(() => player.play(to(a, { opacity: 1, duration: 100 }))).toThrow(
      /no value to capture/
    );
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(a.style.opacity).toBe('');
    player.play(set(a, { 'attr:hidden': 'x', opacity: 0.2 }));
    expect(a.hasAttribute('hidden')).toBe(false);
    expect(a.style.opacity).toBe('');
    clock.paint();
    clock.advance(60);
    clock.tick();
    expect(a.getAttribute('hidden')).toBe('x');
    expect(a.style.opacity).toBe('0.2');
    player.reset();
    clock.advance(80);
    clock.tick();
    expect(a.getAttribute('hidden')).toBe('');
    expect(a.style.opacity).toBe('0.5');
    player.dispose();
  });
});

describe('transforms', () => {
  test('translate, rotate and scale take it whole; the declaration goes', () => {
    const a = el();
    const p = createProgram();
    p.place(set(a, { x: 10, y: 20, rotate: 30, scale: 2 }), { at: 0 });
    p.place(set(a, { translate: absent, rotate: absent, scale: absent }), {
      at: 100,
    });
    p.write(50);
    expect(a.style.translate).toBe('10px 20px');
    expect(a.style.rotate).toBe('30deg');
    expect(a.style.scale).toMatch(/^2( 2)?$/);
    p.write(100);
    expect(a.style.translate).toBe('');
    expect(a.style.rotate).toBe('');
    expect(a.style.scale).toBe('');
    expect(p.check()).toEqual([]);
    p.write(50);
    expect(a.style.translate).toBe('10px 20px');
  });

  test('a component, an appended component, or a set mixing a declaration and its components is refused', () => {
    const a = el();
    const place = (vars: Record<string, unknown>) =>
      message(() => createProgram().place(set(a, vars), { at: 0 }));
    for (const [prop, group] of [
      ['x', 'translate'],
      ['y', 'translate'],
      ['z', 'translate'],
      ['scaleX', 'scale'],
      ['scaleY', 'scale'],
    ] as const) {
      expect(place({ [prop]: absent })).toBe(
        `<div> ${prop}: absent on ${prop}; absent takes ${group} whole, as ${group}: absent`
      );
    }
    for (const prop of ['rotateX', 'rotateY', 'skewX', 'skewY']) {
      expect(place({ [prop]: absent })).toBe(
        `<div> ${prop}: absent on ${prop}, which tempo appends to transform; absent takes translate, rotate and scale`
      );
    }
    expect(place({ translate: absent, x: 5 })).toBe(
      "<div> translate: absent beside translate's components in one set; translate: absent removes x, y, z"
    );
    expect(place({ scale: () => absent, scaleY: 2 })).toBe(
      "<div> scale: absent beside scale's components in one set; scale: absent removes scaleX, scaleY"
    );
    // translate with any other value is refused as before.
    expect(place({ translate: '5px 5px' })).toBe(
      '<div> translate: use x, y and z instead of translate'
    );
    expect(
      message(() =>
        createProgram().place(to(a, { translate: absent }), { at: 0 })
      )
    ).toBe('<div> translate: use x, y and z instead of translate');
  });

  test('absent on a declaration the page had inline is a bind error, inline none included', () => {
    for (const style of ['translate: 10px 5px', 'translate: none']) {
      const a = el(`<div style="${style}"></div>`);
      const value = style.split(': ')[1];
      expect(
        message(() =>
          createProgram().place(set(a, { translate: absent }), { at: 0 })
        )
      ).toBe(
        `<div> translate: absent on translate, which the page sets inline ("${value}"); tempo cannot read the value under an inline translate, so absent is not supported there`
      );
    }
    // A stylesheet's is fine: absent shows it.
    sheet('.t { translate: 10px 5px; }');
    const b = el('<div class="t"></div>');
    const p = createProgram();
    p.place(set(b, { translate: absent }), { at: 0 });
    p.write(0);
    expect(b.style.translate).toBe('');
    expect(getComputedStyle(b).translate).toBe('10px 5px');
  });

  test('a sibling writing the declaration again writes an absent axis with its value at bind', () => {
    sheet('.t { translate: 10px 5px; }');
    const a = el('<div class="t"></div>');
    const p = createProgram();
    p.place(set(a, { translate: absent }), { at: 0 });
    p.place(fromTo(a, { x: 0 }, { x: 60, duration: 100, ...lin }), { at: 100 });
    p.write(150);
    expect(a.style.translate).toBe('30px 5px');
    expect(p.check()).toEqual([]);
  });
});

describe('capture', () => {
  test('a captured start over absent is refused at bind', () => {
    const a = el('<div hidden style="opacity: 0.5"></div>');
    const p = createProgram();
    p.place(set(a, { opacity: absent, 'attr:hidden': absent }), { at: 0 });
    const missing = (prop: string) =>
      `<div> ${prop}: there is no value to capture; give a from value or set the property on the element`;
    expect(
      message(() => p.place(to(a, { opacity: 1, duration: 100 }), { at: 10 }))
    ).toBe(missing('opacity'));
    expect(
      message(() =>
        p.place(from(a, { 'attr:hidden': 'x', duration: 100 }), { at: 10 })
      )
    ).toBe(missing('attr:hidden'));
    // With a from value it plays.
    expect(
      message(() =>
        p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100 }), {
          at: 10,
        })
      )
    ).toBe('ok');
  });

  // Sol's case: x and y are set; translate: absent removes them; a higher
  // fromTo(x) writes translate again, so y is written with its value at
  // bind, and a still higher to(y) captures that value.
  function group(wrapped: boolean, xFill: 'forwards' | 'none' = 'forwards') {
    const a = el();
    const p = createProgram();
    p.place(set(a, { x: 10, y: 20 }), { at: 0 });
    p.place(set(a, { translate: absent }), { at: 100 });
    const yTo = (at: number) =>
      message(() =>
        p.place(
          wrapped
            ? repeat(to(a, { y: 40, duration: 100, ...lin }), { iterations: 2 })
            : to(a, { y: 40, duration: 100, ...lin }),
          { at }
        )
      );
    const before = yTo(150);
    p.place(
      fromTo(a, { x: 0 }, { x: 60, duration: 100, fill: xFill, ...lin }),
      { at: 210 }
    );
    return { a, p, before, yTo };
  }

  test("a component under a declaration a sibling writes captures what the writer writes for it (Sol's case)", () => {
    for (const wrapped of [false, true]) {
      const { a, p, before, yTo } = group(wrapped);
      expect(before).toBe(
        '<div> y: there is no value to capture; give a from value or set the property on the element'
      );
      p.write(260);
      expect(a.style.translate).toBe('30px 0px');
      expect(yTo(260)).toBe('ok');
      p.write(310);
      expect(a.style.translate).toBe('60px 20px');
      expect(p.check()).toEqual([]);
    }
  });

  test('in one placement, and over a stylesheet translate, the capture is the value at bind the writer writes', () => {
    sheet('.t { translate: 10px 5px; }');
    const a = el('<div class="t"></div>');
    const p = createProgram();
    p.place(
      timeline()
        .set(a, { translate: absent }, 0)
        .fromTo(a, { x: 0 }, { x: 60, duration: 100, ...lin }, 100)
        .to(a, { y: 45, duration: 100, ...lin }, 150),
      { at: 0 }
    );
    p.write(120);
    expect(a.style.translate).toBe('12px 5px');
    p.write(200);
    // y from 5px, its value at bind, halfway to 45px.
    expect(a.style.translate).toBe('60px 25px');
    expect(p.check()).toEqual([]);
  });

  test("it builds while a fill: 'none' sibling plays, and is refused after", () => {
    for (const wrapped of [false, true]) {
      const during = group(wrapped, 'none');
      expect(during.yTo(260)).toBe('ok');
      expect(during.p.check()).toEqual([]);
      const after = group(wrapped, 'none');
      expect(after.yTo(400)).toBe(
        '<div> y: there is no value to capture; give a from value or set the property on the element'
      );
    }
  });

  // Fable's case: absent at 0, a set of 0.5 above it from 10, and a to(0)
  // that captures at 700; the set is released at 300 (or 450), after the
  // to() was placed, so its capture resolves to absent after bind.
  function released(inline: string | null, swap: boolean) {
    sheet('.old { opacity: 0.6; } .new { opacity: 0.9; }');
    const a = el('<div class="old"></div>');
    if (inline) a.setAttribute('style', inline);
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    p.place(set(a, { opacity: absent }), { at: 0 });
    const h = p.place(set(a, { opacity: 0.5 }), { at: 10 });
    p.place(timeline().to(a, { opacity: 0, duration: 100, ...lin }, 500), {
      at: 200,
    });
    if (swap) p.place(set(a, { 'attr:class': 'new' }), { at: 400 });
    const out: string[] = [
      `release: ${message(() => p.release(h, { at: swap ? 450 : 300 }))}`,
    ];
    for (const T of [350, 500, 699, 700, 750, 800]) {
      const m = message(() => p.write(T));
      out.push(
        m === 'ok'
          ? `${T}: ${a.style.opacity || '-'} ${getComputedStyle(a).opacity} ${p.check().length}`
          : `${T}: ${m}`
      );
    }
    return { out, warnings };
  }

  test('a capture that resolves to absent after bind warns and shows its end, never the baseline', () => {
    const warning =
      '<div.old> opacity: there is no value to capture (the value below is absent), so the track shows its end; give a from value';
    const cases = [
      [null, false, '0.6'],
      [null, true, '0.9'],
      ['opacity: 0.8', false, '0.6'],
    ] as const;
    for (const [inline, swap, sheetValue] of cases) {
      const { out, warnings } = released(inline, swap);
      expect(out).toEqual([
        'release: ok',
        swap ? '350: 0.5 0.5 0' : `350: - ${sheetValue} 0`,
        `500: - ${sheetValue} 0`,
        `699: - ${sheetValue} 0`,
        '700: 0 0 0',
        '750: 0 0 0',
        '800: 0 0 0',
      ]);
      expect(warnings).toEqual([warning]);
    }
  });

  test("a from()'s captured end that resolves to absent after bind shows its start", () => {
    const a = el('<div style="opacity: 0.8"></div>');
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    p.place(set(a, { opacity: absent }), { at: 0 });
    const h = p.place(set(a, { opacity: 0.5 }), { at: 10 });
    p.place(timeline().from(a, { opacity: 0.2, duration: 100, ...lin }, 500), {
      at: 200,
    });
    p.release(h, { at: 300 });
    p.write(750);
    expect(a.style.opacity).toBe('0.2');
    expect(warnings).toEqual([
      '<div> opacity: there is no value to capture (the value below is absent), so the track shows its start; give a to value',
    ]);
  });

  // As above, with a relative value: it counts from what the capture takes,
  // 0 where the track has no authored end, and the warning says so.
  function relative(anim: (a: HTMLElement) => Animation) {
    const a = el('<div style="opacity: 0.8"></div>');
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    p.place(set(a, { opacity: absent }), { at: 0 });
    const h = p.place(set(a, { opacity: 0.5 }), { at: 10 });
    p.place(anim(a), { at: 200 });
    p.release(h, { at: 300 });
    const shown = [700, 750, 800].map((T) => {
      p.write(T);
      return a.style.opacity;
    });
    return { shown, warnings };
  }
  const prefix =
    '<div> opacity: there is no value to capture (the value below is absent), so ';

  test('a relative to() counts from 0, and says so', () => {
    expect(
      relative((a) =>
        timeline().to(a, { opacity: '+=0.2', duration: 100, ...lin }, 500)
      )
    ).toEqual({
      shown: ['0', '0.1', '0.2'],
      warnings: [
        `${prefix}the track takes 0 as the captured value, which its relative value counts from; give a from value`,
      ],
    });
  });

  test('a relative from() counts from 0, and asks for a to value', () => {
    expect(
      relative((a) =>
        timeline().from(a, { opacity: '+=0.2', duration: 100, ...lin }, 500)
      )
    ).toEqual({
      shown: ['0.2', '0.1', '0'],
      warnings: [
        `${prefix}the track takes 0 as the captured value, which its relative value counts from; give a to value`,
      ],
    });
  });

  test('a relative start with an authored end counts from the end', () => {
    expect(
      relative((a) =>
        timeline().fromTo(
          a,
          { opacity: '+=0.2' },
          { opacity: 0.4, duration: 100, ...lin },
          500
        )
      )
    ).toEqual({
      shown: ['0.6', '0.5', '0.4'],
      warnings: [
        `${prefix}the track takes its end as the captured value, which its relative value counts from; give a from value`,
      ],
    });
  });

  test("an absent axis is written, and captured, with its value at bind, not the stylesheet's now", () => {
    // The writer and the capture take one default (componentDefault): the
    // value read at bind, which a stylesheet changed later does not move.
    sheet('.t { translate: 10px 5px; }');
    const a = el('<div class="t"></div>');
    const p = createProgram();
    p.place(set(a, { translate: absent }), { at: 0 });
    document.head.querySelector('style')!.textContent =
      '.t { translate: 20px 7px; }';
    p.place(fromTo(a, { x: 0 }, { x: 60, duration: 100, ...lin }), { at: 100 });
    p.place(to(a, { y: 45, duration: 100, ...lin }), { at: 150 });
    p.write(140);
    expect(a.style.translate).toBe('24px 5px');
    p.write(200);
    // y from 5px halfway to 45px.
    expect(a.style.translate).toBe('60px 25px');
    expect(p.check()).toEqual([]);
  });
});

describe('live equals export with absent (§6.4)', () => {
  test('sets of absent over markup values, tweens above them, a release', () => {
    const a = el(
      '<div hidden data-n="2" style="opacity: 0.5 !important"></div>'
    );
    const load = () => {
      a.setAttribute('hidden', '');
      a.setAttribute('data-n', '2');
      a.setAttribute('style', 'opacity: 0.5 !important');
    };
    const run = live(() => [a]);
    const { clock, player } = run;
    clock.advance(16);
    clock.tick();
    const gone = player.play(
      set(a, { 'attr:hidden': absent, opacity: absent, 'attr:data-n': absent })
    );
    clock.advance(40);
    clock.tick();
    player.play(
      fromTo(
        a,
        { opacity: 0, 'attr:data-n': 0 },
        { opacity: 1, 'attr:data-n': 10, duration: 200, fill: 'none', ...lin }
      )
    );
    for (let t = 57; t < 400; t += 13 + (t % 5)) {
      clock.advance(t);
      clock.tick();
    }
    gone.release();
    for (let t = 400; t < 600; t += 17 + (t % 7)) {
      clock.advance(t);
      clock.tick();
    }
    const states = new Set(run.frames.map((f) => f.state));
    expect(states.size).toBeGreaterThan(5);
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected, actual } = exportFrames(run, load, () => [a], order);
      expect(actual).toEqual(expected);
    }
  });
});
