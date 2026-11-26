import { describe, expect, test } from 'vitest';
import {
  createPlayer,
  createProgram,
  fromTo,
  loop,
  marker,
  nextUp,
  quantize,
  seq,
  timeline,
  to,
  TempoError,
  type MarkerReport,
} from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';
import { countSearches } from './support/helpers.ts';

// Player lifecycle fixes from review round 1: resets and dispose inside
// `after`, ownership after compaction, skipped markers on a finish at the
// time of the last write, and the quantized floor (§5.5, §5.7, §5.8).

const lin = { ease: 'linear' } as const;

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('after and reset (finding 4)', () => {
  test('a reset in one after keeps another playback’s after due at the same time', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = { x: 0 };
    const b = { y: 0 };
    const A = player.play(to(a, { x: 100, duration: 100, ...lin }));
    const B = player.play(to(b, { y: 100, duration: 100, ...lin }));
    const ran: number[] = [];
    void player.after(A, () => player.reset());
    const second = player.after(B, (t) => ran.push(t));
    clock.advance(100);
    await flush();
    expect(ran).toEqual([100]);
    expect(await second).toBe(1);
    expect((await B.finished).outcome).toBe('ended');
  });

  test('a playback the reset cuts off still drops its after', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = { x: 0 };
    const b = { y: 0 };
    const A = player.play(to(a, { x: 100, duration: 100, ...lin }));
    const B = player.play(to(b, { y: 100, duration: 200, ...lin }));
    const ran: number[] = [];
    void player.after(A, () => player.reset());
    const second = player.after(B, (t) => ran.push(t));
    clock.advance(300);
    expect(await second).toBeUndefined();
    expect(ran).toEqual([]);
    expect((await B.finished).outcome).toBe('cancelled');
  });
});

describe('after on a playback controlled after its end (round 3, finding 8)', () => {
  for (const when of ['after a write past its end', 'at its end'] as const) {
    test(`released ${when}: a late registration runs at the command time`, async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const pb = player.play(to({ x: 0 }, { x: 1, duration: 100, ...lin }));
      if (when === 'at its end') {
        clock.moveTo(100);
        pb.release();
      } else {
        clock.advance(200);
        clock.tick();
        pb.release();
      }
      expect((await pb.finished).outcome).toBe('ended');
      clock.moveTo(250);
      expect(await player.after(pb, (t) => t)).toBe(250);
      player.dispose();
    });
  }

  test('released by an earlier after at its end: a queued after still runs (round 4, finding 3)', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 100, ...lin }));
    const calls: [string, number, string][] = [];
    const a = player.after(pb, (t) => {
      calls.push(['first', t, pb.state]);
      pb.release();
      return 'first';
    });
    const b = player.after(pb, (t) => {
      calls.push(['second', t, pb.state]);
      return 'second';
    });
    clock.advance(100);
    expect(await Promise.all([a, b])).toEqual(['first', 'second']);
    expect(calls).toEqual([
      ['first', 100, 'ended'],
      ['second', 100, 'ended'],
    ]);
    player.dispose();
  });

  test('released by an earlier after before its end: a queued after is dropped', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 100, ...lin }));
    const other = player.play(to({ y: 0 }, { y: 1, duration: 50, ...lin }));
    void player.after(other, () => pb.release());
    let ran = false;
    const b = player.after(pb, () => (ran = true));
    clock.advance(200);
    expect(await b).toBeUndefined();
    expect(ran).toBe(false);
    expect((await pb.finished).outcome).toBe('cancelled');
    player.dispose();
  });

  test('released before its end: the callback is still dropped', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 100, ...lin }));
    clock.moveTo(50);
    pb.release();
    clock.moveTo(250);
    let ran = false;
    expect(await player.after(pb, () => (ran = true))).toBeUndefined();
    expect(ran).toBe(false);
    player.dispose();
  });

  test('dropped after its end by compaction: a late registration still runs', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(to({ x: 0 }, { x: 1, duration: 100, ...lin }));
    clock.advance(200);
    clock.tick();
    pb.release();
    clock.advance(300);
    clock.tick();
    expect(pb.dropped).toBe(true);
    expect(await player.after(pb, (t) => t)).toBe(nextUp(300));
    player.dispose();
  });
});

describe('dispose inside an after drain (finding 5)', () => {
  test('a command whose drain disposes throws and appends nothing', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const o = { x: 0 };
    const first = player.play(to(o, { x: 100, duration: 1000, ...lin }));
    void player.after(100, () => player.dispose());
    clock.t = 200; // no timer: the next command drains it
    const entries = player.core.entries.length;
    let e: unknown;
    try {
      player.play(to(o, { x: 0, duration: 100 }));
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(TempoError);
    expect(player.core.entries.length).toBe(entries);
    expect((await first.finished).outcome).toBe('cancelled');
    expect(o.x).toBe(10);
  });

  test('a frame whose drain disposes writes nothing more and opens no window', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const o = { x: 0 };
    const a = player.play(
      fromTo(o, { x: 0 }, { x: 100, duration: 100, ...lin })
    );
    const b = player.play(
      fromTo(o, { x: 500 }, { x: 600, duration: 1000, delay: 150, ...lin })
    );
    const outcomes: string[] = [];
    void a.finished.then((v) => outcomes.push(`a ${v.outcome}`));
    void b.finished.then((v) => outcomes.push(`b ${v.outcome}`));
    const done = player.after(100, () => player.dispose());
    clock.t = 400;
    clock.frameOnly(400);
    // The drain wrote sample(100), where b fills backwards; nothing after.
    expect(o.x).toBe(500);
    await flush();
    // Settlements are delivered without waiting for a paint.
    expect(outcomes.sort()).toEqual(['a ended', 'b cancelled']);
    expect(await done).toBeUndefined();
    clock.paint();
    clock.tick(500);
    expect(o.x).toBe(500);
  });

  test('a timer whose drain disposes writes nothing more', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const o = { x: 0 };
    player.play(to(o, { x: 100, duration: 1000, ...lin }));
    void player.after(100, () => player.dispose());
    clock.advance(100);
    expect(o.x).toBe(10);
    clock.advance(500);
    clock.tick();
    expect(o.x).toBe(10);
  });
});

describe('ownership after a released placement is dropped (finding 6)', () => {
  const pulse = (el: HTMLElement) =>
    loop(fromTo(el, { opacity: 0.2 }, { opacity: 1, duration: 100, ...lin }));

  test('live: a render that writes the channel is reported and put back', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(pulse(el));
    clock.advance(50);
    clock.tick();
    pb.release();
    clock.advance(60);
    clock.tick(); // closes the release, so the placement is dropped
    expect(player.core.entries.length).toBe(0);
    const res = player.update(() => (el.style.opacity = '0.5'));
    expect(res.check).toHaveLength(1);
    expect(el.style.opacity).toBe('');
    el.style.opacity = '0.7';
    expect(player.check()).toHaveLength(1);
    el.remove();
  });

  test('export: the same', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const program = createProgram();
    const p = program.place(pulse(el), { at: 0 });
    program.release(p, { at: 50 });
    const res = program.update(60, () => (el.style.opacity = '0.5'));
    expect(res.check).toHaveLength(1);
    expect(el.style.opacity).toBe('');
    el.remove();
  });

  // Compaction keeps a dropped placement's channels bound with nothing in
  // byChan; a later placement on such a channel whose bind fails unbound
  // it, so live no longer owned it where export, which never compacts,
  // does: a render's write stayed on the page (on-air implementation
  // review round 4, Opus).
  for (const kind of ['released', 'spent'] as const) {
    test(`a failed bind on a channel compaction kept bound (${kind}) leaves it bound, as export does`, () => {
      const N = 'attr:data-n';
      const kept = (el: HTMLElement) =>
        kind === 'released'
          ? loop(fromTo(el, { [N]: 0 }, { [N]: 10, duration: 100, ...lin }))
          : fromTo(el, { [N]: 0 }, { [N]: 10, duration: 100, fill: 'none' });
      // No from value and no attribute: the bind fails.
      const failing = (el: HTMLElement) => to(el, { [N]: 5, duration: 100 });
      const render = (el: HTMLElement) => () => el.setAttribute('data-n', '7');
      const T = 150;

      const live = document.createElement('div');
      document.body.append(live);
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const pb = player.play(kept(live));
      clock.advance(50);
      clock.tick();
      if (kind === 'released') pb.release();
      clock.advance(T);
      clock.tick(); // compaction drops it
      expect(player.core.entries).toHaveLength(0);
      expect(() => player.play(failing(live))).toThrow(/no value to capture/);
      const liveSample = player.core.sample(T);
      const liveCheck = player.update(render(live)).check.length;

      const exp = document.createElement('div');
      document.body.append(exp);
      const program = createProgram();
      const p = program.place(kept(exp), { at: 0 });
      if (kind === 'released') program.release(p, { at: 50 });
      program.write(T);
      expect(() => program.place(failing(exp), { at: T })).toThrow(
        /no value to capture/
      );
      const exportSample = program.sample(T);
      const exportCheck = program.update(T, render(exp)).check.length;

      expect(exportSample.get(exp)).toEqual(new Map([[N, 'baseline']]));
      expect(liveSample.get(live)).toEqual(exportSample.get(exp));
      expect([liveCheck, exportCheck]).toEqual([1, 1]);
      expect(live.getAttribute('data-n')).toBe(exp.getAttribute('data-n'));
      expect(live.hasAttribute('data-n')).toBe(false);
      player.dispose();
      live.remove();
      exp.remove();
    });
  }
});

describe('a finish at the time of the last write reports skipped markers (finding 11)', () => {
  const anim = (o: { x: number }) =>
    timeline().to(o, { x: 100, duration: 1000 }).marker('done');

  test('on a clock that has not moved', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const got: MarkerReport[] = [];
    player.on('marker', (m) => got.push(m));
    clock.advance(100);
    const pb = player.play(anim({ x: 0 }));
    pb.finish();
    await flush();
    expect(got).toEqual([
      { name: 'done', data: undefined, time: 1100, count: 1, skipped: true },
    ]);
    clock.advance(2000);
    clock.tick();
    await flush();
    expect(got).toHaveLength(1);
    // Export reports the same.
    const program = createProgram();
    const p = program.place(anim({ x: 0 }), { at: 100 });
    program.finish(p, { at: 100 });
    expect(program.markersBetween(99, 200)).toEqual(got);
  });

  test('inside an after', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const got: MarkerReport[] = [];
    player.on('marker', (m) => got.push(m));
    const lead = player.play(to({ y: 0 }, { y: 1, duration: 100 }));
    void player.after(lead, () => {
      const pb = player.play(anim({ x: 0 }));
      pb.finish();
    });
    clock.advance(100);
    await flush();
    expect(got.map((m) => [m.name, m.skipped])).toEqual([['done', true]]);
  });

  test('after a quantized frame, finished in the same grid interval', async () => {
    const base = new FakeClock();
    const player = createPlayer({ clock: quantize(base, { rate: [50, 1] }) });
    const got: MarkerReport[] = [];
    player.on('marker', (m) => got.push(m));
    base.advance(100);
    const pb = player.play(anim({ x: 0 }));
    base.advance(110);
    pb.finish();
    await flush();
    base.advance(1500);
    base.tick(1500);
    await flush();
    expect(got.map((m) => [m.name, m.skipped])).toEqual([['done', true]]);
  });
});

describe('the quantized floor (finding 17)', () => {
  test('an in-window command does not lower the floor below the next grid time', () => {
    const base = new FakeClock();
    const player = createPlayer({ clock: quantize(base, { rate: [50, 1] }) });
    const o = { x: 0, y: 0 };
    let fire = true;
    base.frame(() => {
      if (fire) {
        fire = false;
        player.play(to(o, { y: 1, duration: 100 }));
      }
    });
    base.advance(100);
    base.frameOnly(100);
    base.paint();
    const pb = player.play(to(o, { x: 1, duration: 100 }));
    expect(pb.at).toBe(120);
  });
});

describe('truncate and compaction (finding 13)', () => {
  test('truncate(r) drops what follows the reset, and forgets its baselines', () => {
    const o = { x: 5 };
    const p = createProgram();
    const a = p.place(to(o, { x: 100, duration: 100, ...lin }), { at: 0 });
    const r = p.reset({ at: 200 });
    o.x = 7; // a render before the next bind
    p.place(to(o, { x: 50, duration: 100, ...lin }), { at: 300 });
    p.cancel(a, { at: 400 });
    p.truncate(r);
    expect(p.core.entries.map((e) => e.kind)).toEqual(['place', 'reset']);
    expect(a.duration).toBe(100);
    expect((a as unknown as { control: unknown }).control).toBeNull();
    expect(p.sample(250).size).toBe(0);
    o.x = 9;
    p.place(to(o, { x: 19, duration: 100, ...lin }), { at: 300 });
    expect(p.sample(350).get(o)!.get('x')).toMatchObject({ n: 14 });
    expect(p.sample(50).get(o)!.get('x')).toMatchObject({ n: 52.5 });
  });

  test('truncate() starts fresh', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(to(o, { x: 100, duration: 100, ...lin }), { at: 0 });
    p.reset({ at: 200 });
    p.truncate();
    expect(p.core.entries).toHaveLength(0);
    expect(p.core.periods).toHaveLength(1);
    p.place(to(o, { x: 10, duration: 100, ...lin }), { at: 0 });
    expect(p.sample(50).get(o)!.get('x')).toMatchObject({ n: 5 });
  });

  test('a release stores a capture an earlier append dropped before it drops the placement', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const o = { x: 0 };
    const pulse = player.play(
      loop(fromTo(o, { x: 0 }, { x: 100, duration: 100, ...lin }))
    );
    // A delayed capture at 150 reads the loop at 50.
    player.play(timeline().to(o, { x: '+=1000', duration: 100, ...lin }, 150));
    clock.advance(140);
    clock.tick();
    // An append at 140 drops the stored capture (its moment is 150), and
    // covers x until 190, so no frame takes it again before the release.
    player.play(
      fromTo(o, { x: -1 }, { x: -1, duration: 50, fill: 'none', ...lin })
    );
    clock.advance(160);
    clock.tick();
    expect(o.x).toBe(-1);
    pulse.release();
    clock.advance(170);
    clock.tick(); // the release is closed: the loop is dropped
    expect(player.core.entries.some((e) => e === pulse.placement)).toBe(false);
    clock.advance(250);
    clock.tick();
    expect(o.x).toBe(1050);
  });

  // Live compaction drops released placements, which may be old, with
  // their channels kept bound, and spent ones the same way. The marker list
  // is searched from the front, where those are; from the end, each search
  // would pass every marker placement still to come (implementation review
  // round 4, Fable).
  for (const kind of ['spent', 'released'] as const) {
    test(`N ${kind} marker placements, then N to come: compaction drops the ${kind} ones oldest first, and the marker list searched grows with N, not N²`, () => {
      for (const n of [50, 200]) {
        const clock = new FakeClock();
        const player = createPlayer({ clock });
        const one = (duration: number, fill?: 'none') =>
          seq(
            to({ x: 0 }, { x: 1, duration, ...(fill && { fill }), ...lin }),
            marker('m')
          );
        const old = Array.from({ length: n }, () =>
          kind === 'spent'
            ? player.play(one(10, 'none'))
            : player.play(one(1_000_000))
        );
        const toCome = Array.from(
          { length: n },
          () => player.play(one(1_000_000)).placement
        );
        clock.advance(5);
        clock.tick();
        if (kind === 'released') for (const pb of old) pb.release();
        const withMarkers = player.core.period.withMarkers;
        const oldest = old.map((pb) => pb.placement);
        expect(withMarkers).toEqual([...oldest, ...toCome]);
        const dropped: unknown[] = [];
        const splice = withMarkers.splice;
        withMarkers.splice = function (
          this: typeof withMarkers,
          start: number,
          count: number
        ) {
          dropped.push(this[start]);
          return splice.call(this, start, count);
        } as typeof splice;
        const counter = countSearches(new Set([withMarkers]));
        try {
          clock.advance(20);
          clock.tick();
        } finally {
          counter.restore();
          delete (withMarkers as { splice?: unknown }).splice;
        }
        expect(dropped).toEqual(oldest);
        expect(withMarkers).toEqual(toCome);
        expect(counter.visited).toBeLessThanOrEqual(n);
      }
    });
  }
});

describe('a control whose own drain resets the player', () => {
  for (const kind of ['finish', 'cancel', 'release'] as const) {
    test(`${kind}() between an end and its timer is a no-op`, async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const o = { x: 0 };
      const pb = player.play(to(o, { x: 100, duration: 100, ...lin }));
      void player.after(pb, () => player.reset());
      clock.moveTo(200); // past the end, its timer not fired
      expect(() => pb[kind]()).not.toThrow();
      expect((await pb.finished).outcome).toBe('ended');
      expect(o.x).toBe(0);
      expect(player.core.entries.map((e) => e.kind)).toEqual(['reset']);
    });
  }
});

describe('a command past a natural end that no write has reached', () => {
  for (const kind of ['finish', 'cancel', 'release'] as const) {
    test(`${kind}() settles 'ended'`, async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const pb = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
      clock.moveTo(200);
      pb[kind]();
      expect((await pb.finished).outcome).toBe('ended');
    });
  }

  test("a reset settles 'ended' what ended before it and 'cancelled' the rest", async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    const b = player.play(to({ y: 0 }, { y: 1, duration: 1000 }));
    clock.moveTo(200);
    player.reset();
    expect((await a.finished).outcome).toBe('ended');
    expect((await b.finished).outcome).toBe('cancelled');
  });

  test("a control on another playback settles 'ended' the one that ended", async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    const b = player.play(to({ y: 0 }, { y: 1, duration: 1000 }));
    clock.moveTo(200);
    b.finish();
    expect((await a.finished).outcome).toBe('ended');
    expect((await b.finished).outcome).toBe('finished');
  });
});
