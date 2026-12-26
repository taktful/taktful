import { describe, expect, test } from 'vitest';
import { createPlayer, from, fromTo, to, type Clock } from '../src/index.ts';
import { morph, morphPlan } from '../src/path.ts';
import { FakeClock } from './support/fake-clock.ts';
import { chains, movingContour, withExtra } from './support/morph-chains.ts';
import { frameAt, heldAt, pairOf } from './support/morph-helpers.ts';
import { SH } from './support/morph-shapes.ts';

// Redirected morphs in a live player (§5.12): captures past an end that grow
// the written path over its limit, and captures at an end and in both
// directions.

const LIN = { duration: 1000, ease: 'linear' } as const;
const at = (n: string) => SH[n]!;

function live(d: string) {
  const clock = new FakeClock();
  const player = createPlayer({ clock: clock as Clock });
  const warnings: string[] = [];
  player.on('warning', (w) => warnings.push(w));
  const step = (ms: number) => {
    clock.advance(clock.t + ms);
    clock.tick();
  };
  return { clock, player, warnings, step, t: { d, x: 0 } };
}
/** The player's events are delivered in a microtask. */
const delivered = () => Promise.resolve();

describe('captures past an end, until the written path is over 2,000 segments', () => {
  /** An ease that is at `q`, which may be past an end, half way. */
  const through = (q: number) => (x: number) =>
    x < 0.5 ? 2 * q * x : q + (1 - q) * (2 * x - 1);
  const cases = chains.flatMap((c) =>
    [false, true].flatMap((extra) =>
      (['to', 'from'] as const).map((kind) => ({
        c,
        kind,
        extra,
        name: `${c.name}${extra ? ', one more inside' : ''}, last as ${kind}()`,
      }))
    )
  );
  test.each(cases)(
    '$name: discrete, one warning while it is placed, no throw',
    async ({ c, kind, extra }) => {
      const steps = extra ? withExtra(c) : c.steps;
      const last = steps.at(-1)![0];
      const { player, warnings, step, t } = live(c.first);
      for (const [target, q] of steps.slice(0, -1)) {
        player.play(
          to(t, {
            d: { to: target, morph: morph() },
            duration: 2000,
            ease: through(q),
          })
        );
        step(1000);
      }
      await delivered();
      expect(warnings).toEqual([]);
      const held = t.d;
      player.play(
        kind === 'to'
          ? to(t, { d: { to: last, morph: morph() }, x: 10, ...LIN })
          : from(t, { d: { from: last, morph: morph() }, x: 10, ...LIN })
      );
      // Before any frame: the warning is from play() itself.
      await delivered();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(
        `the written path would have ${c.refused} segments, over the cap of 2,000), so the track is discrete`
      );
      const [before, after] = kind === 'to' ? [held, last] : [last, held];
      step(499);
      expect(t.d === before).toBe(true);
      expect(t.x).toBeCloseTo(kind === 'to' ? 4.99 : 5.01);
      step(2);
      expect(t.d === after).toBe(true);
      step(400);
      expect(t.d === after).toBe(true);
      await delivered();
      expect(warnings).toHaveLength(1);
      player.dispose();
    }
  );
});

describe('redirects', () => {
  test.each([
    ['at its start', 0, 'circle'],
    ['at its end', 1000, 'star'],
  ])(
    'a morph captured exactly %s goes on as from the authored shape',
    (_, ms, shape) => {
      const { player, step, t } = live(at('circle'));
      player.play(
        fromTo(
          t,
          { d: at('circle') },
          { d: { to: at('star'), morph: morph() }, ...LIN }
        )
      );
      step(ms);
      player.play(to(t, { d: { to: at('square'), morph: morph() }, ...LIN }));
      step(0);
      step(500);
      // At an end the morph shows the shape's own text, so the redirect
      // starts without the joints that the first morph added.
      const own = pairOf(at(shape), at('square')).pg;
      expect(t.d).toBe(frameAt(own, 0.5));
      player.dispose();
    }
  );

  test.each(['to', 'from'] as const)(
    'every redirect as %s(): each frame is that of the captured value',
    async (kind) => {
      const { player, step, t, warnings } = live(at('circle'));
      let v = heldAt(pairOf(at('circle'), at('star')).pg, 0.4);
      player.play(
        fromTo(
          t,
          { d: at('circle') },
          { d: { to: at('star'), morph: morph() }, ...LIN }
        )
      );
      step(400);
      for (const n of ['square', 'heart', 'circle', 'plus', 'drop']) {
        const d = at(n);
        player.play(
          kind === 'to'
            ? to(t, { d: { to: d, morph: morph() }, ...LIN })
            : from(t, { d: { from: d, morph: morph() }, ...LIN })
        );
        step(300);
        const { pg } = kind === 'to' ? pairOf(v, d) : pairOf(d, v);
        expect(t.d).toBe(frameAt(pg, 0.3));
        v = heldAt(pg, 0.3);
      }
      await delivered();
      expect(warnings).toEqual([]);
      player.dispose();
    }
  );

  test('a contour of 984 segments that three targets in a row have is paired by its count, so the path stays at 1,004', async () => {
    // Four squares and circles; the long contour is a square's of the same
    // size, so by area it would go to another partner at each redirect.
    let first = '';
    let squares = '';
    let long = '';
    for (let i = 0; i < 4; i++) {
      const x = i * 300;
      const u = i === 3 ? 138 : 140;
      const box = `M${x} 30h${u}v${u}h-${u}Z`;
      first +=
        i === 3 ? box : `M${x + 70} 20a80 80 0 0 1 0 160a80 80 0 0 1 0 -160Z`;
      squares += box;
      long +=
        i === 0
          ? `M0 30${'h0.1'.repeat(980)}H141v141h-141Z`
          : `M${x} 30h140v140h-140Z`;
    }
    const side = (n: number) =>
      long.replace('H141v141h-141', `H${n}v${n}h-${n}`);
    const { player, step, t, warnings } = live(first);
    let v: Parameters<typeof pairOf>[0] = first;
    const counts: number[] = [];
    for (const [d, p] of [
      [squares, 0.5],
      [long, 0.02],
      [side(142), 0.02],
      [side(143), 0.02],
    ] as const) {
      player.play(to(t, { d: { to: d, morph: morph() }, ...LIN }));
      step(1000 * p);
      const { pg } = pairOf(v, d);
      counts.push(pg.pairs.reduce((s, q) => s + q.f.segs.length, 0));
      expect(t.d === frameAt(pg, p)).toBe(true);
      v = heldAt(pg, p);
    }
    expect(counts).toEqual([28, 1004, 1004, 1004]);
    await delivered();
    expect(warnings).toEqual([]);
    player.dispose();
  });

  test('a contour of 992 segments that moves between the ranks by area is paired by its count, so the path stays at 1,000', async () => {
    const { first, steps } = movingContour;
    const { player, step, t, warnings } = live(first);
    let v: Parameters<typeof pairOf>[0] = first;
    const counts: number[] = [];
    for (const [d, p] of steps) {
      player.play(to(t, { d: { to: d, morph: morph() }, ...LIN }));
      step(1000 * p);
      const { pg } = pairOf(v, d);
      counts.push(pg.pairs.reduce((s, q) => s + q.f.segs.length, 0));
      expect(t.d === frameAt(pg, p)).toBe(true);
      v = heldAt(pg, p);
    }
    expect(counts).toEqual([16, 1000, 1000, 1000]);
    await delivered();
    expect(warnings).toEqual([]);
    player.dispose();
  });

  test('pins from a plan of the authored shapes: used at rest, dropped with one warning on a captured value', async () => {
    const plan = morphPlan(at('play'), at('triangle'));
    const { player, step, t, warnings } = live(at('play'));
    player.play(
      to(t, { d: { to: at('triangle'), morph: morph(plan) }, ...LIN })
    );
    step(500);
    expect(t.d).toBe(frameAt(pairOf(at('play'), at('triangle')).pg, 0.5));
    await delivered();
    expect(warnings).toEqual([]);
    player.play(to(t, { d: { to: at('play'), morph: morph() }, ...LIN }));
    step(500);
    player.play(
      to(t, { d: { to: at('triangle'), morph: morph(plan) }, ...LIN })
    );
    step(500);
    step(100);
    const back = heldAt(pairOf(at('play'), at('triangle')).pg, 0.5);
    const again = heldAt(pairOf(back, at('play')).pg, 0.5);
    const { pg, dropped } = pairOf(again, at('triangle'), plan);
    expect(dropped).not.toBe(null);
    expect(t.d).toBe(frameAt(pg, 0.6));
    await delivered();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(dropped);
    player.dispose();
  });
});

describe('idle work and captures', () => {
  class IdleClock extends FakeClock {
    requests: ((remaining: () => number) => void)[] = [];
    idle(cb: (remaining: () => number) => void): () => void {
      this.requests.push(cb);
      return () => {
        this.requests = this.requests.filter((r) => r !== cb);
      };
    }
    runIdle(ms: number): void {
      const cbs = this.requests;
      this.requests = [];
      for (const cb of cbs) cb(() => ms);
    }
  }
  const ahead = () => {
    const clock = new IdleClock();
    const player = createPlayer({ clock });
    const t = { d: at('circle') };
    player.play(
      fromTo(
        t,
        { d: at('circle') },
        { d: { to: at('star'), morph: morph() }, ...LIN }
      )
    );
    return { clock, player, t };
  };

  test('a period with no time left does nothing and asks again', () => {
    const { clock, player, t } = ahead();
    for (let i = 0; i < 5; i++) {
      clock.runIdle(0);
      expect(clock.requests).toHaveLength(1);
    }
    clock.advance(500);
    clock.tick();
    expect(t.d).toBe(frameAt(pairOf(at('circle'), at('star')).pg, 0.5));
    player.dispose();
  });

  test('a redirect over a morph that was never drawn pairs it, and gives the frames of one that was', () => {
    const frames = [false, true].map((idle) => {
      const { clock, player, t } = ahead();
      if (idle) clock.runIdle(50);
      clock.advance(300);
      player.play(to(t, { d: { to: at('square'), morph: morph() }, ...LIN }));
      if (idle) clock.runIdle(50);
      clock.advance(700);
      clock.tick();
      player.dispose();
      return t.d;
    });
    const v = heldAt(pairOf(at('circle'), at('star')).pg, 0.3);
    const want = frameAt(pairOf(v, at('square')).pg, 0.4);
    expect(frames).toEqual([want, want]);
  });
});
