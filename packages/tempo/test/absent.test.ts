import { afterEach, describe, expect, test } from 'vitest';
import {
  absent,
  at as cut,
  back,
  createPlayer,
  createProgram,
  elastic,
  fromTo,
  from,
  loop,
  par,
  repeat,
  reverse,
  set,
  speed,
  timeline,
  to,
  warp,
  type Animation,
} from '../src/index.ts';
import { stackTimes } from '../src/bind.ts';
import { morph } from '../src/path.ts';
import { nextUp } from '../src/clock.ts';
import { finishStack, stack, type EvalContext } from '../src/evaluate.ts';
import type { Placement } from '../src/model.ts';
import { FakeClock } from './support/fake-clock.ts';
import { exportFrames, live } from './support/live.ts';
import { cpuMs } from './support/cpu-clock.ts';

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
    // In one placement: an add that starts after the absent set, or with
    // it and declared after it, ranks above it.
    const b = el('<div style="opacity: 0.5"></div>');
    expect(
      message(() =>
        createProgram().place(
          timeline()
            .set(b, { opacity: absent })
            .to(b, { opacity: 0.2, compose: 'add', duration: 100 }),
          { at: 0 }
        )
      )
    ).toBe(over);
    expect(
      message(() =>
        createProgram().place(
          timeline()
            .set(b, { opacity: absent }, 0)
            .to(b, { opacity: 0.2, compose: 'add', duration: 100 }, 0),
          { at: 0 }
        )
      )
    ).toBe(over);
    // An add placed before it, which it ranks above, is fine.
    const c = el('<div style="opacity: 0.5"></div>');
    const q = createProgram();
    q.place(to(c, { opacity: 0.2, compose: 'add', duration: 100 }), { at: 0 });
    expect(
      message(() => q.place(set(c, { opacity: absent }), { at: 50 }))
    ).toBe('ok');
  });

  describe("compose: 'add' over it is decided by rank and time (issue 1, item 133)", () => {
    const over =
      '<div> opacity: there is no value to add to: an absent set ranks below this track';
    const add = (a: Element, o: object = {}) =>
      to(a, { opacity: 0.2, compose: 'add', duration: 100, ...lin, ...o });
    const at = (p: ReturnType<typeof createProgram>, a: Element, T: number) => {
      p.write(T);
      expect(p.check()).toEqual([]);
      return (a as HTMLElement).style.opacity || '-';
    };

    test('an absent set released before the add is placed', () => {
      const a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      const gone = p.place(set(a, { opacity: absent }), { at: 0 });
      p.release(gone, { at: 50 });
      expect(message(() => p.place(add(a), { at: 100 }))).toBe('ok');
      expect(at(p, a, 20)).toBe('-');
      expect(at(p, a, 60)).toBe('0.5');
      expect(at(p, a, 150)).toBe('0.6');
    });

    test('an earlier placement whose absent set is over by then, or frozen before it', () => {
      // Set to a value again before the add is placed.
      let a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      p.place(
        timeline().set(a, { opacity: absent }).set(a, { opacity: 0.3 }, 10),
        { at: 0 }
      );
      expect(message(() => p.place(add(a), { at: 50 }))).toBe('ok');
      expect(at(p, a, 5)).toBe('-');
      expect(at(p, a, 100)).toBe('0.4');
      // Not yet: refused.
      a = el('<div style="opacity: 0.5"></div>');
      const q = createProgram();
      q.place(
        timeline().set(a, { opacity: absent }).set(a, { opacity: 0.3 }, 100),
        { at: 0 }
      );
      expect(message(() => q.place(add(a), { at: 50 }))).toBe(over);
      // A cancel before the absent set freezes the placement without it; a
      // finish shows its end, the absent set.
      const later = () =>
        timeline().set(a, { opacity: 0.3 }).set(a, { opacity: absent }, 100);
      a = el('<div style="opacity: 0.5"></div>');
      const c = createProgram();
      c.place(later(), { at: 0 });
      expect(message(() => c.place(add(a), { at: 50 }))).toBe(over);
      a = el('<div style="opacity: 0.5"></div>');
      const r = createProgram();
      r.cancel(r.place(later(), { at: 0 }), { at: 40 });
      expect(message(() => r.place(add(a), { at: 50 }))).toBe('ok');
      expect(at(r, a, 20)).toBe('0.3');
      expect(at(r, a, 100)).toBe('0.4');
      expect(at(r, a, 200)).toBe('0.5');
      a = el('<div style="opacity: 0.5"></div>');
      const f = createProgram();
      f.finish(f.place(later(), { at: 0 }), { at: 40 });
      expect(message(() => f.place(add(a), { at: 50 }))).toBe(over);
    });

    test('an add and an absent set in one placement, the add never over it', () => {
      // The set starts after the add, or inside it: it ranks above.
      let a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      expect(
        message(() =>
          p.place(timeline().add(add(a)).set(a, { opacity: absent }), {
            at: 0,
          })
        )
      ).toBe('ok');
      expect(at(p, a, 50)).toBe('0.6');
      expect(at(p, a, 150)).toBe('-');
      a = el('<div style="opacity: 0.5"></div>');
      const q = createProgram();
      q.place(timeline().add(add(a), 0).set(a, { opacity: absent }, 50), {
        at: 0,
      });
      expect(at(q, a, 25)).toBe('0.55');
      expect(at(q, a, 60)).toBe('-');
      // With it, declared before it.
      a = el('<div style="opacity: 0.5"></div>');
      const r = createProgram();
      r.place(timeline().add(add(a), 0).set(a, { opacity: absent }, 0), {
        at: 0,
      });
      expect(at(r, a, 50)).toBe('-');
    });

    test("a value the add's own placement sets below it covers an earlier absent set", () => {
      const a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          p.place(timeline().set(a, { opacity: 0.4 }).add(add(a), 0), {
            at: 10,
          })
        )
      ).toBe('ok');
      expect(at(p, a, 5)).toBe('-');
      expect(at(p, a, 60)).toBe('0.5');
      // A placement between can be released, so it does not cover it.
      const b = el('<div style="opacity: 0.5"></div>');
      const q = createProgram();
      q.place(set(b, { opacity: absent }), { at: 0 });
      q.place(set(b, { opacity: 0.4 }), { at: 5 });
      expect(message(() => q.place(add(b), { at: 10 }))).toBe(
        `${over}; a release of the animation that covers it would uncover it`
      );
    });

    test('inside a loop it is not decided, and refused', () => {
      const a = el('<div style="opacity: 0.5"></div>');
      expect(
        message(() =>
          createProgram().place(
            loop(timeline().add(add(a)).set(a, { opacity: absent })),
            { at: 0 }
          )
        )
      ).toBe(
        '<div> opacity: an absent set may rank below this track; tempo decides that at bind from the times the tracks start and end, and a loop has no last one'
      );
    });

    // An ease that gives no finite number in a narrow window leaves its track
    // out there (§5.3.5), between any times bind lists: such a track, or one
    // with a value map, does not count as covering inside its interval.
    const hole = (q: number) => (q > 0.36 && q < 0.38 ? NaN : q);
    test('a cover that an ease or a value map can leave out does not count', () => {
      const cover = (a: Element) =>
        fromTo(
          a,
          { opacity: 0.3 },
          { opacity: 0.4, duration: 100, ease: hole }
        );
      // In the add's own placement.
      let a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          p.place(timeline().add(cover(a), 0).add(add(a), 0), { at: 10 })
        )
      ).toBe(over);
      // In the earlier placement, with the absent set.
      a = el('<div style="opacity: 0.5"></div>');
      const q = createProgram();
      q.place(timeline().set(a, { opacity: absent }, 0).add(cover(a), 0), {
        at: 0,
      });
      expect(message(() => q.place(add(a), { at: 10 }))).toBe(over);
      // Placed with it: a cancel of the earlier placement inside the window
      // would hold the cover out for good, so it is refused whatever comes
      // later.
      a = el('<div style="opacity: 0.5"></div>');
      const c = createProgram();
      c.place(timeline().set(a, { opacity: absent }, 0).add(cover(a), 0), {
        at: 0,
      });
      expect(message(() => c.place(add(a), { at: 0 }))).toBe(over);
      // A value map that fails in a narrow window.
      a = el('<div style="opacity: 0.5"></div>');
      const m = createProgram();
      m.place(set(a, { opacity: absent }), { at: 0 });
      const mapped = to(a, {
        opacity: {
          from: 0,
          to: 1,
          map: (v: number) => (v > 0.36 && v < 0.38 ? NaN : 0.3 + v / 10),
        },
        duration: 100,
        ...lin,
      });
      expect(
        message(() =>
          m.place(timeline().add(mapped, 0).add(add(a), 0), { at: 10 })
        )
      ).toBe(over);
      // The same cover with the library's ease counts.
      a = el('<div style="opacity: 0.5"></div>');
      const k = createProgram();
      k.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          k.place(
            timeline()
              .add(
                fromTo(
                  a,
                  { opacity: 0.3 },
                  { opacity: 0.4, duration: 100, ...lin }
                ),
                0
              )
              .add(add(a), 0),
            { at: 10 }
          )
        )
      ).toBe('ok');
      expect(at(k, a, 57)).toBe('0.441');
    });

    test('an add below a value its own placement sets is not composed, so it is fine there', () => {
      // Before 20 the add fills backwards below the started set.
      let a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          p.place(
            timeline()
              .set(a, { opacity: 0.4 }, 0)
              .add(
                to(a, { opacity: 0.05, compose: 'add', duration: 40, ...lin }),
                20
              ),
            { at: 10 }
          )
        )
      ).toBe('ok');
      expect(at(p, a, 5)).toBe('-');
      expect(at(p, a, 20)).toBe('0.4');
      expect(at(p, a, 50)).toBe('0.425');
      // A train of pulses from 20.
      a = el('<div style="opacity: 0.5"></div>');
      const q = createProgram();
      q.place(set(a, { opacity: absent }), { at: 0 });
      let train = timeline().set(a, { opacity: 0.4 }, 0);
      for (let i = 1; i <= 5; i++) {
        train = train.add(
          to(a, { opacity: 0.05, compose: 'add', duration: 10, ...lin }),
          20 * i
        );
      }
      expect(message(() => q.place(train, { at: 10 }))).toBe('ok');
      // A set that may be left out does not hide it: here a tween whose ease
      // has a window.
      a = el('<div style="opacity: 0.5"></div>');
      const r = createProgram();
      r.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          r.place(
            timeline()
              .add(
                fromTo(
                  a,
                  { opacity: 0.3 },
                  { opacity: 0.4, duration: 100, ease: hole }
                ),
                0
              )
              .add(
                to(a, { opacity: 0.05, compose: 'add', duration: 40, ...lin }),
                20
              ),
            { at: 10 }
          )
        )
      ).toBe(over);
    });

    // A time where the stack changes, mapped out to the root's time, can
    // land an ulp or more from the root double where stack()'s own
    // arithmetic, mapping it back in, reaches it: there a state can hold
    // at one double alone.
    test("a state that holds at one double only, found through stack()'s own arithmetic", () => {
      // An earlier placement: an absent set with fill: 'none' inside
      // speed(), present only where (T − 10)·3 === 16, at
      // T = 15.333333333333334; 16 / 3 + 10 gives 15.333333333333332. A
      // cancel there would hold it for good.
      let a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      const A = p.place(
        timeline()
          .set(a, { opacity: 0.3 }, 0)
          .add(
            speed(
              timeline().add(set(a, { opacity: absent, fill: 'none' }), 16),
              3
            ),
            10
          ),
        { at: 0 }
      );
      expect(message(() => p.place(add(a), { at: 5 }))).toBe(over);
      expect(message(() => p.cancel(A, { at: 15.333333333333334 }))).toBe('ok');
      expect(message(() => p.place(add(a), { at: 16 }))).toBe(over);
      // The add's own placement: a zero-length add with fill: 'none',
      // present only at that double.
      a = el('<div style="opacity: 0.5"></div>');
      const q = createProgram();
      q.place(set(a, { opacity: absent }), { at: 0 });
      const once = () =>
        timeline().add(
          speed(
            timeline().add(
              to(a, {
                opacity: 0.05,
                compose: 'add',
                duration: 0,
                fill: 'none',
              }),
              16
            ),
            3
          ),
          10
        );
      expect(message(() => q.place(once(), { at: 0 }))).toBe(over);
      // reverse() and a start cut: a zero-length cover with fill: 'none'
      // and an absent set below the add, where the boundary maps out to
      // 0.49999999999999994 and the stack without the cover is at 0.5.
      const reversed = (e: Element) =>
        reverse(
          timeline()
            .add(
              fromTo(
                e,
                { opacity: 0.3 },
                { opacity: 0.4, duration: 0, fill: 'none', ...lin }
              ),
              0.3
            )
            .add(cut(-3, set(e, { opacity: absent })), 0.3)
            .add(
              to(e, { opacity: 0.1, compose: 'add', duration: 0.7, ...lin }),
              0.1
            )
        );
      a = el('<div style="opacity: 0.5"></div>');
      expect(message(() => createProgram().place(reversed(a), { at: 0 }))).toBe(
        over
      );
    });

    test('inside a warp it is not decided, and refused', () => {
      const a = el('<div style="opacity: 0.5"></div>');
      expect(
        message(() =>
          createProgram().place(
            warp(
              timeline().add(add(a)).set(a, { opacity: absent }),
              200,
              'inOutQuad'
            ),
            { at: 0 }
          )
        )
      ).toBe(
        '<div> opacity: an absent set may rank below this track; tempo decides that at bind from the times the tracks start and end, and inside a warp() they are not exact'
      );
    });

    // A morph is left out where its eased progress passes ±1e150 (§5.12):
    // back() and elastic() stay finite with any overshoot or amplitude, but
    // pass that past 1e147, so a morph under them doesn't count as staying.
    test('a morph whose ease can pass ±1e150 does not count as covering', () => {
      for (const ease of [back(1e200, 'in'), elastic(1e200, 0.3, 'out')]) {
        const cover = (a: Element) =>
          fromTo(
            a,
            { 'attr:d': 'M0 0L10 0' },
            { 'attr:d': { to: 'M0 0L20 0', morph: morph() }, duration: 1, ease }
          );
        const addD = (a: Element, duration = 1) =>
          to(a, { 'attr:d': 0.1, compose: 'add', duration, ...lin });
        const overD =
          '<div> attr:d: there is no value to add to: an absent set ranks below this track';
        // In the add's own placement.
        let a = el('<div d="0"></div>');
        expect(
          message(() =>
            createProgram().place(
              timeline()
                .set(a, { 'attr:d': absent }, 0)
                .add(cover(a), 0)
                .add(addD(a), 0),
              { at: 0 }
            )
          )
        ).toBe(overD);
        // In an earlier placement; a cancel at 0.5 would hold it out.
        a = el('<div d="0"></div>');
        const p = createProgram();
        p.place(timeline().set(a, { 'attr:d': absent }, 0).add(cover(a), 0), {
          at: 0,
        });
        expect(message(() => p.place(addD(a), { at: 0 }))).toBe(overD);
        expect(message(() => p.place(addD(a, 10), { at: 0 }))).toBe(overD);
      }
      // The same morph under back() or elastic() with ordinary values covers.
      for (const ease of [back(), elastic()]) {
        const a = el('<div d="0"></div>');
        expect(
          message(() =>
            createProgram().place(
              timeline()
                .set(a, { 'attr:d': absent }, 0)
                .add(
                  fromTo(
                    a,
                    { 'attr:d': 'M0 0L10 0' },
                    {
                      'attr:d': { to: 'M0 0L20 0', morph: morph() },
                      duration: 1,
                      ease,
                    }
                  ),
                  0
                )
                .add(
                  to(a, { 'attr:d': 0.1, compose: 'add', duration: 1, ...lin }),
                  0
                ),
              { at: 0 }
            )
          )
        ).toBe('ok');
      }
    });

    test('an earlier placement that cannot be listed says why', () => {
      const a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      p.place(
        timeline()
          .set(a, { opacity: absent }, 0)
          .set(a, { opacity: 0.3 }, 10)
          .add(
            warp(
              fromTo(
                a,
                { opacity: 0.3 },
                { opacity: 0.6, duration: 50, ...lin }
              ),
              100,
              'inOutCubic'
            ),
            20
          ),
        { at: 0 }
      );
      expect(message(() => p.place(add(a), { at: 5000 }))).toBe(
        '<div> opacity: an absent set in an earlier animation may rank below this track; tempo decides that at bind from the times its tracks start and end, and inside a warp() they are not exact'
      );
    });

    // One count of the work for the whole placement: every channel and every
    // earlier placement it lists share it, and wrappers and the items a seq
    // or par copies up count (WORK_MAX). Each refusal but the million
    // copies' needs 1.3 to 1.7 times the limit, so a check left out, steps
    // not counted or a higher limit let it bind, or refuse it for another
    // reason; the million copies need far more, so a search that goes on
    // past the limit takes longer than timed() allows, 2 s of CPU time. A
    // refusal does the limit's work, 0.1 to 0.9 s, so each is a test of its
    // own.
    describe('the work of one placement is bounded, and a refusal names the limit', () => {
      const tooMuch =
        'looking at them would take more than the 5000000 steps tempo spends on one placement';
      const own = `<div> opacity: an absent set may rank below this track; tempo decides that at bind from the times the tracks start and end, and ${tooMuch}`;
      const earlier = `<div> opacity: an absent set in an earlier animation may rank below this track; tempo decides that at bind from the times its tracks start and end, and ${tooMuch}`;
      const timed = (f: () => unknown) => {
        const from = cpuMs();
        const m = message(f);
        expect(cpuMs() - from).toBeLessThan(2000);
        return m;
      };
      const ticker = (a: Element, iterations: number) =>
        timeline()
          .set(a, { opacity: absent }, 0)
          .add(
            repeat(
              timeline()
                .set(a, { opacity: 0.3 }, 0)
                .set(a, { opacity: 0.6 }, 5),
              { iterations }
            ),
            10
          );

      // About 6.6 million steps, 4.1 million if the items each stack holds
      // went uncounted. The absent set at 1100 and the add over it come
      // after every other time listed, past the limit, so a times loop that
      // checked the work only after it ends would refuse the add as over
      // the absent set instead.
      test("700 sets at distinct times in the add's own placement", () => {
        const a = el('<div style="opacity: 0.5"></div>');
        let t = timeline()
          .set(a, { opacity: absent }, 0)
          .set(a, { opacity: 0.4 }, 1);
        for (let i = 0; i < 700; i++)
          t = t.set(a, { opacity: 0.4 }, 10 + i * 1.5);
        t = t
          .add(to(a, { opacity: 0.05, compose: 'add', duration: 25 }), 2)
          .set(a, { opacity: absent }, 1100)
          .add(to(a, { opacity: 0.05, compose: 'add', duration: 25 }), 1110);
        expect(timed(() => createProgram().place(t, { at: 0 }))).toBe(own);
      });

      // The same sets in an earlier placement: listing their times takes
      // about 0.1 million steps, and the stacks at those times about 6.4
      // million, so only the check in that loop refuses it. The absent set
      // at 1100 is listed last, past the limit, so a loop that checked the
      // work only after it ends would find the absent set shown, and the
      // refusal would read otherwise.
      test('700 sets at distinct times in an earlier placement, under the limit to list, over it to stack', () => {
        const a = el('<div style="opacity: 0.5"></div>');
        let t = timeline()
          .set(a, { opacity: absent }, 0)
          .set(a, { opacity: 0.4 }, 1);
        for (let i = 0; i < 700; i++)
          t = t.set(a, { opacity: 0.4 }, 10 + i * 1.5);
        t = t.set(a, { opacity: absent }, 1100);
        const p = createProgram();
        p.place(t, { at: 0 });
        expect(timed(() => p.place(add(a), { at: 5 }))).toBe(earlier);
      });

      test('a million copies of a ticker in an earlier placement', () => {
        const a = el('<div style="opacity: 0.5"></div>');
        const p = createProgram();
        p.place(ticker(a, 1e6), { at: 0 });
        expect(timed(() => p.place(add(a), { at: 9e6 }))).toBe(earlier);
      });

      // Each about 0.35 million steps, together about 7 million.
      test('20 earlier placements of 400 copies of a ticker, each under the limit alone, together over it', () => {
        const a = el('<div style="opacity: 0.5"></div>');
        const p = createProgram();
        for (let m = 0; m < 20; m++) p.place(ticker(a, 400), { at: 0 });
        expect(timed(() => p.place(add(a), { at: 5000 }))).toBe(earlier);
      });

      // About 8.5 million steps, 1.1 million if the items copied up went
      // uncounted.
      test("150 adds in a par nested 150 deep, each par copying its child's stack up", () => {
        const a = el('<div style="opacity: 0.5"></div>');
        const p = createProgram();
        p.place(set(a, { opacity: absent }), { at: 0 });
        let nested: Animation = set(a, { opacity: 0.4 });
        for (let i = 0; i < 150; i++)
          nested = par(
            nested,
            cut(
              i * 10,
              to(a, { opacity: 0.05, compose: 'add', duration: 25, ...lin })
            )
          );
        nested = par(nested, cut(1600, set(a, { opacity: absent })));
        expect(timed(() => p.place(nested, { at: 10 }))).toBe(own);
      });

      test('100 adds each under 40 speed() wrappers still bind', () => {
        const a = el('<div style="opacity: 0.5"></div>');
        const p = createProgram();
        p.place(set(a, { opacity: absent }), { at: 0 });
        let deep = timeline().set(a, { opacity: 0.4 }, 0);
        for (let i = 0; i < 100; i++) {
          let x: Animation = to(a, {
            opacity: 0.05,
            compose: 'add',
            duration: 25,
            ...lin,
          });
          for (let j = 0; j < 40; j++) x = speed(x, j % 2 ? 2 : 0.5);
          deep = deep.add(x, 10 * i);
        }
        expect(timed(() => p.place(deep, { at: 10 }))).toBe('ok');
      });
    });

    // An add left out at a listed time (its ease gives no finite number, or
    // its value map fails) is there at the times near it: listing keeps it.
    test('an add left out at a listed time is still checked near it', () => {
      const holeyEase = (q: number) => (q > 0.39 && q < 0.41 ? NaN : q);
      const holeyMap = (v: number) => (v > 0.039 && v < 0.041 ? NaN : v);
      for (const vars of [
        { opacity: 0.1, ease: holeyEase },
        { opacity: { from: 0, to: 0.1, map: holeyMap }, ...lin },
        { opacity: 0.1, ...lin },
      ]) {
        const a = el('<div style="opacity: 0.5"></div>');
        // Covered over 0-50 and from 70: the add is over absent at 50-70,
        // and at 50 (progress 0.4) its ease or map gives no number.
        const t = timeline()
          .set(a, { opacity: absent }, 0)
          .add(
            fromTo(
              a,
              { opacity: 0.2 },
              { opacity: 0.3, duration: 50, fill: 'none', ...lin }
            ),
            0
          )
          .add(
            fromTo(
              a,
              { opacity: 0.2 },
              { opacity: 0.3, duration: 200, fill: 'none', ...lin }
            ),
            70
          )
          .add(
            to(a, {
              ...vars,
              compose: 'add',
              duration: 100,
              fill: 'none',
            } as never),
            10
          );
        expect(message(() => createProgram().place(t, { at: 0 }))).toBe(over);
      }
    });

    // Each placement covers its absent set with 3750 sets in a par under
    // 800 speed() wrappers, and is held at 5: none shows the absent set.
    // Each wrapper hands the par's 3751 items up, so listing the held stack
    // takes about 3 million steps: one placement is under the limit, the
    // second takes the work over it, and only the check after the second's
    // held stack refuses. A refusal does the limit's work, so each kind is
    // a test of its own, timed against 2 s of CPU time.
    describe('cancelled and finished earlier placements count towards the work', () => {
      const tooMuch =
        'looking at them would take more than the 5000000 steps tempo spends on one placement';
      for (const kind of ['cancel', 'finish'] as const)
        test(`two placements held by ${kind}(), each under the limit alone, together over it`, () => {
          const a = el('<div style="opacity: 0.5"></div>');
          const cover = set(a, { opacity: 0.4 });
          let t: Animation = par(
            set(a, { opacity: absent }),
            ...Array<Animation>(3750).fill(cover)
          );
          for (let j = 0; j < 800; j++) t = speed(t, j % 2 ? 2 : 0.5);
          const p = createProgram();
          const placed = [p.place(t, { at: 0 }), p.place(t, { at: 0 })];
          for (const P of placed) p[kind](P, { at: 5 });
          const from = cpuMs();
          expect(message(() => p.place(add(a), { at: 10 }))).toBe(
            `<div> opacity: an absent set in an earlier animation may rank below this track; tempo decides that at bind from the times its tracks start and end, and ${tooMuch}`
          );
          expect(cpuMs() - from).toBeLessThan(2000);
        });
    });

    test('the work counts what a finished endless seq or par copies up', () => {
      const a = el('<div style="opacity: 0.5"></div>');
      let tree: Animation = par(
        set(a, { opacity: absent }),
        loop(
          fromTo(a, { opacity: 0.4 }, { opacity: 0.4, duration: 10, ...lin })
        )
      );
      for (let i = 0; i < 1200; i++)
        tree = par(tree, cut(1, set(a, { opacity: 0.4 })));
      const p = createProgram();
      p.place(tree, { at: 0 });
      const P = p.core.entries.at(-1) as Placement;
      const work = { n: 0 };
      const items = finishStack(P.root, 5, [...P.chans][0]!, {
        sentinel: null,
        capture: () => {
          throw new Error('no capture is read');
        },
        prune: true,
        listing: true,
        work,
      });
      expect(items.length).toBe(1202);
      // Each of the 1200 endless pars holds the items of those inside it.
      expect(work.n).toBeGreaterThanOrEqual(1200 * 3 + (1200 * 1199) / 2);
    });

    // What the properties page says to do about each reason.
    test('the remedies the properties page gives work', () => {
      const ticking = (a: Element) =>
        loop(
          timeline().set(a, { opacity: 0.3 }, 0).set(a, { opacity: 0.6 }, 5)
        );
      // A loop() writing the channel, in the add's animation: refused.
      let a = el('<div style="opacity: 0.5"></div>');
      let p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          p.place(timeline().add(ticking(a), 0).add(add(a), 0), { at: 10 })
        )
      ).toMatch(/a loop has no last one$/);
      // The loop() moved to an animation of its own, and the add in one
      // over a set that covers the absent set: fine. Without the set the
      // loop covers it, but can be released.
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      p.place(ticking(a), { at: 5 });
      expect(message(() => p.place(add(a), { at: 10 }))).toBe(
        `${over}; a release of the animation that covers it would uncover it`
      );
      expect(
        message(() =>
          p.place(timeline().set(a, { opacity: 0.4 }, 0).add(add(a), 0), {
            at: 10,
          })
        )
      ).toBe('ok');
      // A count of copies with repeat() instead: fine.
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          p.place(
            timeline()
              .add(
                repeat(
                  timeline()
                    .set(a, { opacity: 0.3 }, 0)
                    .set(a, { opacity: 0.6 }, 5),
                  { iterations: 20 }
                ),
                0
              )
              .add(add(a), 0),
            { at: 10 }
          )
        )
      ).toBe('ok');
      // An earlier animation with the absent set and a loop(): the add in an
      // animation of its own over a set that covers the absent set is fine,
      // and without that set refused.
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      p.place(timeline().set(a, { opacity: absent }, 0).add(ticking(a), 10), {
        at: 0,
      });
      expect(message(() => p.place(add(a), { at: 20 }))).toMatch(
        /a loop has no last one$/
      );
      expect(
        message(() =>
          p.place(timeline().set(a, { opacity: 0.4 }, 0).add(add(a), 0), {
            at: 20,
          })
        )
      ).toBe('ok');
      // A warp() writing the channel: the same tweens with eases of their
      // own instead are fine.
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(
        message(() =>
          p.place(
            timeline()
              .add(
                warp(
                  fromTo(
                    a,
                    { opacity: 0.3 },
                    { opacity: 0.6, duration: 50, ...lin }
                  ),
                  100,
                  'inOutCubic'
                ),
                0
              )
              .add(add(a), 0),
            { at: 10 }
          )
        )
      ).toMatch(/inside a warp\(\) they are not exact$/);
      expect(
        message(() =>
          p.place(
            timeline()
              .add(
                fromTo(
                  a,
                  { opacity: 0.3 },
                  { opacity: 0.6, duration: 100, ease: 'inOutCubic' }
                ),
                0
              )
              .add(add(a), 0),
            { at: 10 }
          )
        )
      ).toBe('ok');
      // An earlier animation with the absent set and a warp(): the add over
      // a set in an animation of its own is fine.
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      p.place(
        timeline()
          .set(a, { opacity: absent }, 0)
          .add(
            warp(
              fromTo(
                a,
                { opacity: 0.3 },
                { opacity: 0.6, duration: 50, ...lin }
              ),
              100,
              'inOutCubic'
            ),
            10
          ),
        { at: 0 }
      );
      expect(message(() => p.place(add(a), { at: 20 }))).toMatch(
        /inside a warp\(\) they are not exact$/
      );
      expect(
        message(() =>
          p.place(timeline().set(a, { opacity: 0.4 }, 0).add(add(a), 0), {
            at: 20,
          })
        )
      ).toBe('ok');
      // An earlier animation past 10,000 times: released when done, fine.
      const many = (a: Element, from: number, n: number) => {
        let t = timeline()
          .set(a, { opacity: absent }, 0)
          .set(a, { opacity: 0.4 }, 1);
        for (let i = 0; i < n; i++)
          t = t.set(a, { opacity: 0.4 }, from + i * 1.5);
        return t;
      };
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      const big = p.place(many(a, 10, 6000), { at: 0 });
      expect(message(() => p.place(add(a), { at: 5 }))).toMatch(
        /there are more than 10000 of them$/
      );
      p.release(big, { at: 6 });
      expect(message(() => p.place(add(a), { at: 6 }))).toBe('ok');
      // Past the work limit through earlier animations: released when done,
      // fine.
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      const earlier = [];
      for (let m = 0; m < 20; m++)
        earlier.push(p.place(many(a, 10, 450), { at: 0 }));
      expect(message(() => p.place(add(a), { at: 5 }))).toMatch(
        /more than the 5000000 steps tempo spends on one placement$/
      );
      for (const P of earlier) p.release(P, { at: 6 });
      expect(message(() => p.place(add(a), { at: 6 }))).toBe('ok');
      // Past it in the add's own animation: 600 adds over a set refused, the
      // same adds split into two placements fine.
      const adds = (a: Element, n: number) => {
        let t = timeline().set(a, { opacity: 0.4 }, 0);
        for (let i = 0; i < n; i++)
          t = t.add(
            to(a, { opacity: 0.05, compose: 'add', duration: 25, ...lin }),
            10 * i
          );
        return t;
      };
      a = el('<div style="opacity: 0.5"></div>');
      p = createProgram();
      p.place(set(a, { opacity: absent }), { at: 0 });
      expect(message(() => p.place(adds(a, 600), { at: 10 }))).toMatch(
        /more than the 5000000 steps tempo spends on one placement$/
      );
      expect(message(() => p.place(adds(a, 300), { at: 10 }))).toBe('ok');
      expect(message(() => p.place(adds(a, 300), { at: 3010 }))).toBe('ok');
    }, 30_000);

    test('an earlier placement that shows an absent set wins over one that only may', () => {
      const a = el('<div style="opacity: 0.5"></div>');
      const p = createProgram();
      // First, one tempo can't list (a warp on the channel); then one whose
      // absent set shows from the add's time on.
      p.place(
        timeline()
          .set(a, { opacity: absent }, 0)
          .add(
            warp(
              fromTo(
                a,
                { opacity: 0.3 },
                { opacity: 0.6, duration: 50, ...lin }
              ),
              100,
              'inOutCubic'
            ),
            20
          ),
        { at: 0 }
      );
      p.place(set(a, { opacity: absent }), { at: 1 });
      expect(message(() => p.place(add(a), { at: 5000 }))).toBe(over);
    });

    test('back() and elastic() count as covers', () => {
      for (const ease of [
        back(),
        back(2, 'inOut'),
        elastic(),
        elastic(1.5, 0.2, 'inOut'),
      ]) {
        const a = el('<div style="opacity: 0.5"></div>');
        const p = createProgram();
        p.place(set(a, { opacity: absent }), { at: 0 });
        expect(
          message(() =>
            p.place(
              timeline()
                .add(
                  fromTo(
                    a,
                    { opacity: 0.3 },
                    { opacity: 0.4, duration: 100, ease }
                  ),
                  0
                )
                .add(add(a), 0),
              { at: 10 }
            )
          )
        ).toBe('ok');
      }
    });

    // The listed times are exact against stack()'s own arithmetic: on
    // random trees of seq, par, at(), speed(), reverse() and repeat(), the
    // stack at a root double is the stack at the last time listed at or
    // before it, near every listed time (four doubles each side) and at
    // random times.
    test('the stack at any time is the stack at the last time listed before it', () => {
      const listing: EvalContext = {
        sentinel: null,
        capture: () => {
          throw new Error('no capture is read');
        },
        prune: true,
        listing: true,
      };
      const below = (x: number) => -nextUp(-x);
      let compared = 0;
      for (let seed = 1; seed <= 150; seed++) {
        let state = seed;
        const r = () =>
          (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
        const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
        const time = () =>
          pick([
            0,
            0.1,
            0.3,
            1 / 3,
            0.7,
            1,
            2.5,
            10,
            16,
            0.49999999999999994,
            7 / 3,
          ]);
        const a = el('<div style="opacity: 0.5"></div>');
        const leaf = (): Animation => {
          const fill = pick([
            'none',
            'auto',
            'forwards',
            'backwards',
            'both',
          ] as const);
          const k = r();
          if (k < 0.3) return set(a, { opacity: 0.2, fill });
          if (k < 0.6)
            return fromTo(
              a,
              { opacity: 0.1 },
              { opacity: 0.4, duration: time(), fill, ...lin }
            );
          return to(a, {
            opacity: 0.05,
            compose: 'add',
            duration: time(),
            fill,
            ...lin,
          });
        };
        const tree = (depth: number): Animation => {
          if (depth === 0 || r() < 0.3) return leaf();
          const k = r();
          if (k < 0.3) {
            let t = timeline();
            const n = 1 + Math.floor(r() * 3);
            for (let i = 0; i < n; i++) t = t.add(tree(depth - 1), time());
            return t;
          }
          if (k < 0.45) return cut(-time(), tree(depth - 1));
          if (k < 0.6) return speed(tree(depth - 1), pick([3, 0.7, 10, 1 / 3]));
          if (k < 0.75) return reverse(tree(depth - 1));
          return repeat(tree(depth - 1), {
            iterations: pick([2, 2.5, 3]),
            yoyo: r() < 0.5,
            gap: pick([0, 0.1, 1 / 3]),
          });
        };
        const p = createProgram();
        try {
          p.place(tree(4), { at: 0 });
        } catch {
          continue;
        }
        const P = p.core.entries.at(-1) as Placement;
        for (const chan of P.chans) {
          const times = stackTimes(P.root, chan, 0);
          if (typeof times === 'string') continue;
          const listed = times.filter((t) => Number.isFinite(t));
          const shown = (u: number) =>
            stack(P.root, u, chan, listing)
              .map((it) => `${it.part?.id}${it.mayOut ? '?' : ''}`)
              .join(',');
          const probes: number[] = [];
          for (const t of listed) {
            let up = t;
            let down = t;
            probes.push(t);
            for (let i = 0; i < 4; i++)
              probes.push((up = nextUp(up)), (down = below(down)));
          }
          for (let i = 0; i < 100; i++) probes.push(r() * 60);
          for (const u of probes) {
            if (u < 0) continue;
            let last = listed[0]!;
            for (const t of listed) if (t <= u) last = t;
            compared++;
            expect(shown(u), `seed ${seed}, at ${u}, listed ${last}`).toBe(
              shown(last)
            );
          }
        }
      }
      expect(compared).toBeGreaterThan(10000);
    });

    test('one placement with 100 adds is decided quickly', () => {
      const run = () => {
        const a = el('<div style="opacity: 0.5"></div>');
        const p = createProgram();
        p.place(set(a, { opacity: absent }), { at: 0 });
        let t = timeline().set(a, { opacity: 0.4 }, 0);
        for (let i = 0; i < 100; i++) {
          t = t.add(
            to(a, { opacity: 0.05, compose: 'add', duration: 25, ...lin }),
            10 * i
          );
        }
        t = t.set(a, { opacity: absent }, 1100);
        const from = performance.now();
        p.place(t, { at: 10 });
        return performance.now() - from;
      };
      run();
      // About 35 ms on an idle machine; the n³ check this replaced took
      // 19 s. A loose bound, so a busy machine doesn't fail it.
      const times = [run(), run(), run()];
      expect(Math.min(...times)).toBeLessThan(2000);
    });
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
  test("compose: 'add' after a released absent set, and above one in its own placement (issue 1, item 133)", () => {
    const a = el('<div style="opacity: 0.5"></div>');
    const b = el('<div style="opacity: 0.5"></div>');
    const load = () => {
      a.setAttribute('style', 'opacity: 0.5');
      b.setAttribute('style', 'opacity: 0.5');
    };
    const run = live(() => [a, b]);
    const { clock, player } = run;
    clock.advance(16);
    clock.tick();
    const gone = player.play(set(a, { opacity: absent }));
    player.play(
      timeline()
        .add(to(b, { opacity: 0.2, compose: 'add', duration: 150, ...lin }))
        .set(b, { opacity: absent })
    );
    clock.advance(40);
    clock.tick();
    gone.release();
    clock.advance(20);
    clock.tick();
    player.play(to(a, { opacity: 0.2, compose: 'add', duration: 200, ...lin }));
    for (let t = 57; t < 400; t += 13 + (t % 5)) {
      clock.advance(t);
      clock.tick();
    }
    const states = new Set(run.frames.map((f) => f.state));
    expect(states.size).toBeGreaterThan(5);
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected, actual } = exportFrames(run, load, () => [a, b], order);
      expect(actual).toEqual(expected);
    }
  });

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
