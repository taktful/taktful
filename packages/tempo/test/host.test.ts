import { afterEach, describe, expect, test } from 'vitest';
import {
  from,
  fromTo,
  set,
  timeline,
  to,
  type Animation,
} from '../src/index.ts';
import { within } from '@taktful/html';
import { createProgram } from '../src/program.ts';
import { createPlayer } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';
import { ExportSession } from '../src/seek.ts';
import {
  checkpointRun,
  dom,
  expectSame,
  hostRun,
  type HostStep,
} from './support/host.ts';

// §6.17: host renders. Each sequence, exported with the seek procedure of
// §5.6, draws what live playback drew.

const lin = { ease: 'linear' } as const;

let root: HTMLElement;
const $ = () => within(root);

function graphic(): () => void {
  root = document.createElement('div');
  root.className = 'graphic';
  document.body.append(root);
  // The load render: re-creates its elements.
  return () => {
    root.innerHTML = '<div class="box"></div><span class="label"></span>';
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

const box = () => $().one('.box') as HTMLElement;
const label = () => $().one('.label') as HTMLElement;
const recreate = () => {
  box().replaceWith(
    Object.assign(document.createElement('div'), { className: 'box' })
  );
};

describe('host renders (§6.17)', () => {
  test('forward export with keyed and with re-creating renders never rebuilds', () => {
    const load = graphic();
    const keyed = (text: string) => () => {
      label().textContent = text;
    };
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        render: keyed('a'),
        hook: () =>
          fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 300, ...lin }),
      },
      { time: 300, kind: 'data', render: keyed('b') },
      { time: 400, kind: 'data', render: recreate },
      {
        time: 500,
        kind: 'segment',
        hook: () =>
          fromTo(
            box(),
            { opacity: 0.5 },
            { opacity: 1, duration: 200, ...lin }
          ),
      },
    ];
    const run = hostRun(() => root, load, steps, [
      [0, 150, 300, 350, 400, 450, 500, 600, 800],
    ]);
    expectSame(run);
    expect(run.rebuilds).toBe(0);
  });

  test('a re-creating load render, take at 0, reset at 400, take at 400, render at 500', () => {
    const load = graphic();
    const take = () =>
      fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 300, ...lin });
    const steps: HostStep[] = [
      { time: 0, kind: 'segment', hook: take },
      { time: 400, kind: 'reset' },
      { time: 400, kind: 'segment', hook: take },
      { time: 500, kind: 'data', render: () => (label().textContent = 'x') },
    ];
    expectSame(
      hostRun(() => root, load, steps, [
        [600, 450, 250],
        [600, 450, 50],
      ])
    );
  });

  test('a label render reads the animated width; a reset at 700 and a render at 900', () => {
    const load = graphic();
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          fromTo(
            box(),
            { width: '0px' },
            { width: '100px', duration: 1000, ...lin }
          ),
      },
      {
        time: 500,
        kind: 'segment',
        render: () => (label().textContent = box().style.width),
        hook: () => set(box(), { width: '200px' }),
      },
      { time: 700, kind: 'reset' },
      {
        time: 900,
        kind: 'data',
        render: () => label().setAttribute('data-n', '1'),
      },
    ];
    const run = hostRun(() => root, load, steps, [[950, 800]]);
    expectSame(run);
    expect(run.live.get(950)).toContain('50px');
  });

  test('the same label render, a reset at 1000 and a render at 1200 that re-creates the animated element', () => {
    const load = graphic();
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          fromTo(
            box(),
            { width: '0px' },
            { width: '100px', duration: 1000, ...lin }
          ),
      },
      {
        time: 500,
        kind: 'data',
        render: () => (label().textContent = box().style.width),
      },
      { time: 1000, kind: 'reset' },
      { time: 1200, kind: 'data', render: recreate },
    ];
    const run = hostRun(() => root, load, steps, [[1500, 1100]]);
    expectSame(run);
    expect(run.live.get(1500)).toContain('>50px');
  });

  test('a take at 0 and a render at 500 that re-creates its element', () => {
    const load = graphic();
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 1000, ...lin }),
      },
      { time: 500, kind: 'data', render: recreate },
    ];
    expectSame(hostRun(() => root, load, steps, [[250, 600, 250]]));
  });

  test('a render at 300 adds an element bound at 400, and a segment at 550 captures from it', () => {
    const load = graphic();
    const extra = () => $().one('.extra') as HTMLElement;
    const steps: HostStep[] = [
      {
        time: 300,
        kind: 'data',
        render: () =>
          root.append(
            Object.assign(document.createElement('i'), { className: 'extra' })
          ),
      },
      {
        time: 400,
        kind: 'segment',
        hook: () =>
          fromTo(
            extra(),
            { opacity: 0 },
            { opacity: 1, duration: 300, ...lin }
          ),
      },
      {
        time: 550,
        kind: 'segment',
        hook: () => to(extra(), { opacity: 0, duration: 100, ...lin }),
      },
    ];
    expectSame(hostRun(() => root, load, steps, [[500, 200, 600]]));
  });

  test('a take on a container, a step on a row, and a render that re-creates rows', () => {
    root = document.createElement('div');
    document.body.append(root);
    const load = () => {
      root.innerHTML =
        '<ul class="list"><li class="row">1</li><li class="row">2</li></ul>';
    };
    const list = () => $().one('.list') as HTMLElement;
    const row = () => $().one('.row') as HTMLElement;
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          fromTo(list(), { opacity: 0 }, { opacity: 1, duration: 400, ...lin }),
      },
      {
        time: 300,
        kind: 'segment',
        hook: () => fromTo(row(), { x: 0 }, { x: 50, duration: 400, ...lin }),
      },
      {
        time: 500,
        kind: 'data',
        render: () => (list().innerHTML = '<li class="row">3</li>'),
      },
    ];
    expectSame(hostRun(() => root, load, steps, [[600, 100, 350]]));
  });

  test('a take at 0, a reset at 400, a take at 400, and a render at 500 that re-creates the element', () => {
    const load = graphic();
    const take = () =>
      fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 300, ...lin });
    const steps: HostStep[] = [
      { time: 0, kind: 'segment', hook: take },
      { time: 400, kind: 'reset' },
      { time: 400, kind: 'segment', hook: take },
      { time: 500, kind: 'data', render: recreate },
    ];
    expectSame(hostRun(() => root, load, steps, [[600, 450, 250]]));
  });

  test('a reset and a retake at 100, and a replacing render at 500', () => {
    const load = graphic();
    const take = () =>
      fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 300, ...lin });
    const steps: HostStep[] = [
      { time: 0, kind: 'segment', hook: take },
      { time: 100, kind: 'reset' },
      { time: 100, kind: 'segment', hook: take },
      {
        time: 500,
        kind: 'data',
        render: () =>
          (root.innerHTML =
            '<div class="box"></div><span class="label">new</span>'),
      },
    ];
    expectSame(hostRun(() => root, load, steps, [[600, 350, 150]]));
  });

  test('data D1, D2, D1 with D2 re-creating the element', () => {
    const load = graphic();
    const render = (d: string, re: boolean) => () => {
      if (re) recreate();
      label().textContent = d;
    };
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        render: render('D1', false),
        hook: () =>
          fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 1000, ...lin }),
      },
      { time: 500, kind: 'data', render: render('D2', true) },
      { time: 700, kind: 'data', render: render('D1', false) },
    ];
    expectSame(hostRun(() => root, load, steps, [[800, 250]]));
  });

  test('a render at 500 writes an animated width into a label, and a render at 800', () => {
    const load = graphic();
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          fromTo(
            box(),
            { width: '0px' },
            { width: '100px', duration: 1000, ...lin }
          ),
      },
      {
        time: 500,
        kind: 'data',
        render: () => (label().textContent = box().style.width),
      },
      {
        time: 800,
        kind: 'data',
        render: () => label().setAttribute('data-x', 'y'),
      },
    ];
    const run = hostRun(() => root, load, steps, [[900, 600]]);
    expectSame(run);
    expect(run.live.get(600)).toContain('>50px');
  });

  test('a data change with no animation just before T, across a rebuild', () => {
    const load = graphic();
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 1000, ...lin }),
      },
      {
        time: 400,
        kind: 'data',
        render: () => (label().textContent = 'early'),
      },
      { time: 699, kind: 'data', render: () => (label().textContent = 'late') },
    ];
    expectSame(hostRun(() => root, load, steps, [[900, 700, 500, 700]]));
  });

  test('a render that sets a channel before its first bind, and a seek back before that render', () => {
    const load = graphic();
    const steps: HostStep[] = [
      { time: 300, kind: 'data', render: () => (box().style.opacity = '0.3') },
      {
        time: 400,
        kind: 'segment',
        hook: () => to(box(), { opacity: 1, duration: 200, ...lin }),
      },
    ];
    const run = hostRun(() => root, load, steps, [[500, 200, 500]]);
    expectSame(run);
    expect(run.live.get(500)).toContain('opacity:0.65');
  });

  test('an off-air render of text at 1000 and a take at 2000 that animates it', () => {
    const load = graphic();
    const steps: HostStep[] = [
      { time: 1000, kind: 'data', render: () => (label().textContent = '5') },
      {
        time: 2000,
        kind: 'segment',
        hook: () => to(label(), { text: 15, duration: 1000, ...lin }),
      },
    ];
    const run = hostRun(() => root, load, steps, [[3000, 500, 3000, 2500]]);
    expectSame(run);
    expect(run.live.get(2500)).toContain('>10<');
  });

  test('the same transaction order live and in export, with a render that reads animated geometry', () => {
    graphic();
    root.innerHTML = '<div class="box"></div><span class="label"></span>';
    const logs: string[][] = [];
    for (const mode of ['live', 'export'] as const) {
      root.innerHTML = '<div class="box"></div><span class="label"></span>';
      const log: string[] = [];
      const draw = (t: number) =>
        log.push(`write ${t} width=${box().style.width}`);
      const render = () => log.push(`render reads ${box().style.width}`);
      const hook = () => {
        log.push(`hook reads ${box().style.width}`);
        return to(box(), { width: '0px', duration: 100, ...lin });
      };
      const take = fromTo(
        box(),
        { width: '0px' },
        { width: '100px', duration: 1000, ...lin }
      );
      if (mode === 'live') {
        const clock = new FakeClock();
        const player = createPlayer({ clock, draw });
        player.play(take);
        clock.advance(400);
        log.length = 0;
        const { time } = player.update(render);
        log.push('check');
        player.play(hook(), { at: time });
      } else {
        const program = createProgram({ draw });
        program.place(take, { at: 0 });
        log.length = 0;
        program.update(400, render);
        log.push('check');
        program.place(hook(), { at: 400 });
      }
      logs.push(log);
    }
    // Live then writes once more for the command; a manual place does not.
    expect(logs[0]!.slice(0, 6)).toEqual(logs[1]);
    expect(logs[0]!.slice(0, 4)).toEqual([
      'write 400 width=40px',
      'render reads 40px',
      'write 400 width=40px',
      'check',
    ]);
  });
});

describe('targets detached by a render (§5.5 rule 4)', () => {
  test('a target removed and later re-attached shows its baseline after a reset', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const badge = document.createElement('b');
    badge.style.opacity = '1';
    host.append(badge);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(
      fromTo(badge, { opacity: 0 }, { opacity: 0.8, duration: 1000, ...lin })
    );
    clock.advance(500);
    clock.tick();
    expect(badge.style.opacity).toBe('0.4');
    player.update(() => badge.remove());
    expect(badge.style.opacity).toBe('1');
    clock.advance(600);
    clock.tick();
    player.reset();
    clock.advance(700);
    clock.tick();
    player.update(() => host.append(badge));
    expect(badge.style.opacity).toBe('1');
    player.dispose();
  });

  test('a seek back across the render that removed a target rebuilds onto its baseline', () => {
    const run = (seeks: number[]) => {
      root = document.createElement('div');
      document.body.append(root);
      const badge = document.createElement('b');
      badge.style.opacity = '1';
      const show = (on: boolean) => () => {
        if (on) root.append(badge);
        else badge.remove();
      };
      const steps: HostStep[] = [
        {
          time: 0,
          kind: 'segment',
          // Ends at the baseline, which a stale value would replace.
          hook: () => from(badge, { opacity: 0, duration: 400, ...lin }),
        },
        {
          time: 400,
          kind: 'segment',
          hook: () => to(badge, { opacity: 0.2, duration: 400, ...lin }),
        },
        { time: 600, kind: 'data', render: show(false) },
      ];
      return hostRun(() => root, show(true), steps, [seeks]);
    };
    expectSame(run([700, 200, 300]));
    expectSame(run([200, 300]));
  });

  for (const via of ['frame', 'update'] as const) {
    test(`a target detached in the frame window is written again once back, by the next ${via} (round 3, finding 5)`, () => {
      const host = document.createElement('div');
      document.body.append(host);
      const a = document.createElement('b');
      a.style.opacity = '1';
      host.append(a);
      const b = { x: 0 };
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      player.play(
        fromTo(a, { opacity: 0 }, { opacity: 0.5, duration: 100, ...lin })
      );
      clock.advance(200);
      clock.tick();
      expect(a.style.opacity).toBe('0.5');
      let once = false;
      clock.frame(() => {
        if (once) return;
        once = true;
        // In the window: the command's write finds `a` detached.
        a.remove();
        player.play(set(b, { x: 1 }));
      });
      clock.advance(216);
      clock.tick();
      expect(a.style.opacity).toBe('1');
      clock.advance(220);
      if (via === 'frame') {
        host.append(a);
        clock.advance(232);
        clock.tick();
      } else {
        player.update(() => host.append(a));
      }
      expect(a.style.opacity).toBe('0.5');
      expect(b.x).toBe(1);
      player.dispose();
    });
  }

  test('frames do not visit targets a write found detached (round 3, finding 4)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    let spans: HTMLElement[] = [];
    const make = () => {
      for (const s of spans) s.remove();
      spans = Array.from({ length: 10 }, () => {
        const s = document.createElement('span');
        s.style.opacity = '1';
        host.append(s);
        return s;
      });
    };
    make();
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const visits: number[] = [];
    for (let k = 1; k <= 5; k++) {
      clock.advance(k * 1000);
      player.update(make);
      player.play(to(spans, { opacity: 0.5, duration: 400, ...lin }));
      clock.advance(k * 1000 + 200);
      clock.tick();
      visits.push(player.core.visited);
    }
    // 50 targets bound, 10 in the page.
    expect(player.core.period.byTarget.size).toBe(50);
    expect(visits).toEqual([10, 10, 10, 10, 10]);
    expect(spans[0]!.style.opacity).toBe('0.75');
    // A target put back outside a render: check() names it, an explicit
    // write leaves it, and invalidate(target) brings it back (round 4,
    // findings 1 and 6).
    const old = document.createElement('span');
    old.style.opacity = '1';
    host.append(old);
    player.play(to(old, { opacity: 0, duration: 1000, ...lin }));
    clock.advance(5500);
    clock.tick();
    expect(old.style.opacity).toBe('0.7');
    old.remove();
    clock.advance(5600);
    clock.tick();
    expect(old.style.opacity).toBe('1');
    expect(player.check()).toEqual([]);
    host.append(old);
    clock.advance(5700);
    clock.tick();
    expect(old.style.opacity).toBe('1');
    expect(player.core.visited).toBe(10);
    const found = player.check();
    expect(found).toHaveLength(1);
    const { message, ...violation } = found[0]!;
    expect(violation).toEqual({
      target: old,
      channel: 'opacity',
      expected: '0.5',
      actual: '1',
    });
    expect(message).toMatch(/§5\.6/);
    player.write();
    expect(old.style.opacity).toBe('1');
    player.invalidate(old);
    player.write();
    expect(old.style.opacity).toBe('0.5');
    expect(player.check()).toEqual([]);
    player.dispose();
  });

  test('update() and write(T) visit only the live targets, however many are dormant (round 4, finding 1)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    let spans: HTMLElement[] = [];
    const make = () => {
      for (const s of spans) s.remove();
      spans = Array.from({ length: 10 }, () => {
        const s = document.createElement('span');
        s.style.opacity = '1';
        host.append(s);
        return s;
      });
    };
    make();
    // Live.
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const visits: number[] = [];
    for (let k = 1; k <= 5; k++) {
      clock.advance(k * 1000);
      player.update(make);
      visits.push(player.core.visited);
      player.play(to(spans, { opacity: 0.5, duration: 400, ...lin }));
      clock.advance(k * 1000 + 200);
      clock.tick();
    }
    // The render detaches the 10 spans it replaces; the second write visits
    // them once, then the 10 it created. Earlier ones stay dormant.
    expect(visits).toEqual([0, 10, 10, 10, 10]);
    expect(player.core.period.dormant.size).toBe(40);
    // An update with no render: the second write visits the 10 live spans.
    player.update();
    expect(player.core.visited).toBe(10);
    // A write at the same time writes nothing.
    player.write();
    expect(player.core.visited).toBe(0);
    player.dispose();
    // Export of the same schedule.
    host.innerHTML = '';
    spans = [];
    make();
    const p = createProgram();
    for (let k = 1; k <= 5; k++) {
      p.update(k * 1000, make);
      p.place(to(spans, { opacity: 0.5, duration: 400, ...lin }), {
        at: k * 1000,
      });
      p.write(k * 1000 + 200);
      expect(p.core.visited).toBe(10);
    }
    expect(p.core.period.dormant.size).toBe(40);
    p.write(5300);
    expect(p.core.visited).toBe(10);
    expect(spans[0]!.style.opacity).toBe('0.625');
    // The same T again writes nothing.
    p.write(5300);
    expect(p.core.visited).toBe(0);
  });

  for (const mode of ['manual', 'live'] as const) {
    test(`a render that re-attaches a dormant target and sets an owned channel is reported and put back (${mode}, round 4, finding 2)`, () => {
      const el = document.createElement('div');
      el.style.opacity = '0.2';
      document.body.append(el);
      const clock = new FakeClock();
      const program = createProgram();
      const player = createPlayer({ clock });
      const anim = fromTo(
        el,
        { opacity: 0.2 },
        { opacity: 0.8, duration: 10, ...lin, fill: 'none' }
      );
      if (mode === 'manual') program.place(anim, { at: 0 });
      else player.play(anim);
      const update = (t: number, render: () => void) => {
        if (mode === 'manual') return program.update(t, render);
        clock.moveTo(t);
        return player.update(render);
      };
      update(20, () => el.remove());
      const r = update(30, () => {
        document.body.append(el);
        el.style.opacity = '0.9';
      });
      expect(r.check).toEqual([
        { target: el, channel: 'opacity', expected: '0.2', actual: '0.9' },
      ]);
      expect(el.style.opacity).toBe('0.2');
      if (mode === 'live') {
        clock.moveTo(40);
        clock.tick();
        expect(el.style.opacity).toBe('0.2');
        expect(player.check()).toEqual([]);
      } else {
        program.write(40);
        expect(el.style.opacity).toBe('0.2');
        expect(program.check()).toEqual([]);
      }
      player.dispose();
    });
  }

  test('a render that re-attaches a target detached since the last write at the same time is reported and put back', () => {
    const el = document.createElement('div');
    el.style.opacity = '1';
    document.body.append(el);
    const p = createProgram();
    p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.write(50);
    // No write finds it detached: the update's first write, at the same
    // time, writes nothing, so it is still awake.
    el.remove();
    const r = p.update(50, () => {
      document.body.append(el);
      el.style.opacity = '0.9';
    });
    expect(r.check).toEqual([
      { target: el, channel: 'opacity', expected: '0.5', actual: '0.9' },
    ]);
    expect(el.style.opacity).toBe('0.5');
  });

  test('a render in a later period wakes a target dormant in an earlier one', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const el = document.createElement('div');
    el.style.opacity = '1';
    host.append(el);
    const p = createProgram();
    p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.update(20, () => el.remove());
    p.reset({ at: 100 });
    p.update(150, () => host.append(el));
    expect(p.core.periods[0]!.dormant.has(el)).toBe(false);
    p.write(50);
    expect(el.style.opacity).toBe('0.5');
    expect(p.check()).toEqual([]);
  });

  test('a bind wakes a target in every period that skipped it (§5.5 rule 4)', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const p = createProgram();
    p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.write(50);
    el.remove();
    p.write(60);
    expect(p.core.periods[0]!.dormant.has(el)).toBe(true);
    p.reset({ at: 200 });
    document.body.append(el); // outside update()
    p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 200,
    });
    expect(p.core.periods[0]!.dormant.has(el)).toBe(false);
    p.write(250);
    expect(el.style.opacity).toBe('0.5');
    p.write(50);
    expect(el.style.opacity).toBe('0.5');
    p.write(25);
    expect(el.style.opacity).toBe('0.25');
  });

  test('a failed bind wakes nothing', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const p = createProgram();
    p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.write(50);
    el.remove();
    p.write(60);
    document.body.append(el);
    expect(() =>
      p.place(to(el, { 'attr:data-n': 5, duration: 100 }), { at: 0 })
    ).toThrow(/no value to capture/);
    expect(p.core.period.dormant.has(el)).toBe(true);
  });

  test('a render that re-attaches a dormant target mid-tween writes it again without a report', () => {
    const el = document.createElement('div');
    el.style.opacity = '1';
    document.body.append(el);
    const p = createProgram();
    p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.update(20, () => el.remove());
    expect(p.core.period.dormant.has(el)).toBe(true);
    const r = p.update(50, () => document.body.append(el));
    expect(r.check).toEqual([]);
    expect(el.style.opacity).toBe('0.5');
    expect(p.core.period.dormant.has(el)).toBe(false);
  });

  test('restore() and invalidate() reach dormant targets (round 3, finding 4)', () => {
    const a = document.createElement('div');
    a.style.opacity = '1';
    document.body.append(a);
    const p = createProgram();
    p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.write(50);
    a.remove();
    p.core.writeTargets(60);
    expect(p.core.period.dormant.has(a)).toBe(true);
    document.body.append(a);
    p.invalidate(a);
    p.core.writeTargets(70);
    expect(a.style.opacity).toBe('0.7');
    a.remove();
    p.core.writeTargets(80);
    document.body.append(a);
    p.restore();
    p.core.writeTargets(90);
    expect(a.style.opacity).toBe('0.9');
  });

  test('restore() puts back a target that is no longer connected', () => {
    const a = document.createElement('div');
    a.style.opacity = '1';
    document.body.append(a);
    const p = createProgram();
    p.place(fromTo(a, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
      at: 0,
    });
    p.write(50);
    a.remove();
    p.restore();
    expect(a.style.opacity).toBe('1');
  });
});

describe('timelines as host segments', () => {
  test('a timeline step on keyed rows exports as live', () => {
    const load = graphic();
    const steps: HostStep[] = [
      {
        time: 0,
        kind: 'segment',
        hook: () =>
          timeline({ defaults: { duration: 200, ease: 'linear' } })
            .fromTo(box(), { opacity: 0 }, { opacity: 1 })
            .to(box(), { x: 100 }, '<+=50'),
      },
      {
        time: 600,
        kind: 'segment',
        hook: () => to(box(), { opacity: 0, x: 0, duration: 200, ...lin }),
      },
    ];
    expectSame(hostRun(() => root, load, steps, [[700, 100, 250, 900]]));
  });
});

test('update() reports a render change on a target woken in another period once', () => {
  const e = document.createElement('div');
  document.body.append(e);
  const p = createProgram({ onWarning: () => {} });
  p.place(fromTo(e, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
    at: 0,
  });
  p.reset({ at: 200 });
  p.place(fromTo(e, { opacity: 0 }, { opacity: 1, duration: 100, ...lin }), {
    at: 200,
  });
  p.write(250);
  e.remove();
  p.write(50); // found detached in the first period: dormant there
  document.body.append(e); // outside update
  p.write(250); // awake in the second period, which reaches it
  const { check } = p.update(260, () => {
    e.style.opacity = '0.9';
  });
  expect(check.map((v) => [v.channel, v.expected, v.actual])).toEqual([
    ['opacity', '0.6', '0.9'],
  ]);
  expect(e.style.opacity).toBe('0.6');
  e.remove();
});

// §6.17 with checkpoints (§5.6). Renders write everything they control from
// their data; each case also runs with a host that builds from the load and
// with one that checks the candidate conditions as it passes them.
describe('host renders with checkpoints (§6.17)', () => {
  /** A load render: re-creates the elements, label "A". */
  function cpGraphic(): () => void {
    root = document.createElement('div');
    root.className = 'graphic';
    document.body.append(root);
    return () => {
      root.innerHTML =
        '<div class="box"></div><span class="label">A</span><i class="g"></i>';
    };
  }
  /** A render of `text` that writes the label, re-creating the box first. */
  const full =
    (text: string, recreate = false) =>
    () => {
      if (recreate) recreate_();
      label().textContent = text;
    };
  const recreate_ = () =>
    box().replaceWith(
      Object.assign(document.createElement('div'), { className: 'box' })
    );
  const fadeIn = () =>
    fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 300, ...lin });
  const fadeOut = () =>
    fromTo(box(), { opacity: 1 }, { opacity: 0, duration: 200, ...lin });
  const data = (time: number, text: string, recreate = false): HostStep => ({
    time,
    kind: 'data',
    render: full(text, recreate),
    data: text,
  });
  const take = (
    time: number,
    hook: (t: number) => Animation | null | undefined = fadeIn
  ): HostStep => ({
    time,
    kind: 'segment',
    hook,
  });

  test('a take, a takeout, a reset, a render off air and a take', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(1000, fadeOut),
      { time: 1200, kind: 'reset' },
      data(1500, 'B'),
      take(2000),
    ];
    const { on } = checkpointRun(() => root, load, steps, [
      [2500, 1300, 1700, 900],
      [2500],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([3]);
    // 1300 is between the reset and the render: from the load.
    expect(on.sessions[0]!.starts).toEqual([3, -1, 3, -1]);
    expect(on.sessions[1]!.starts).toEqual([3]);
  });

  test('two cycles: start-overs, a build forward, and a single write', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(1000, fadeOut),
      { time: 1200, kind: 'reset' },
      data(1500, 'B'),
      take(2000),
      take(3000, fadeOut),
      { time: 3200, kind: 'reset' },
      data(3500, 'C'),
      take(4000),
    ];
    const seeks = [4500, 3300, 3700, 4200, 4100];
    const starts: (number | undefined)[] = [];
    const run = hostRun(() => root, load, steps, [seeks], {
      checkpoints: true,
      afterSeek: (s) => starts.push(s.lastSeekBuilds ? s.start : undefined),
    });
    expectSame(run);
    // 3300 from 1500, 3700 from 3500, 4200 forward, 4100 a single write.
    expect(starts).toEqual([7, 3, 7, undefined, undefined]);
    checkpointRun(() => root, load, steps, [seeks]);
  });

  test('a retake: a reset, a render that re-creates the elements and a take at one time', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(800, () => to(box(), { opacity: 0.2, duration: 150, ...lin })),
      { time: 1000, kind: 'reset' },
      {
        time: 1000,
        kind: 'segment',
        render: full('B', true),
        data: 'B',
        hook: fadeIn,
      },
    ];
    const { on } = checkpointRun(() => root, load, steps, [
      [1500, 500, 1500],
      [1500],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([3]);
  });

  test('a label render at 500, a reset at 700 and a render at 900: only the render is a checkpoint', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0, () =>
        fromTo(
          box(),
          { width: '0px' },
          { width: '100px', duration: 1000, ...lin }
        )
      ),
      {
        time: 500,
        kind: 'data',
        render: () => (label().textContent = box().style.width),
      },
      { time: 700, kind: 'reset' },
      data(900, 'Z'),
    ];
    const { on } = checkpointRun(() => root, load, steps, [[950, 800, 950]]);
    expect(on.sessions[0]!.candidates).toEqual([3]);
    expect(on.live.get(800)).toContain('50px');
  });

  test('a reset, a placement at the reset and a render: not a checkpoint', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(500, fadeOut),
      { time: 800, kind: 'reset' },
      take(800, () => set(box(), { opacity: 0.5 })),
      data(1000, 'B'),
      data(1500, 'C'),
    ];
    const starts: number[] = [];
    const { on } = checkpointRun(() => root, load, steps, [
      [1600, 1200],
      [1200],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([]);
    hostRun(() => root, load, steps, [[1600, 1200], [1200]], {
      checkpoints: true,
      afterSeek: (s) => starts.push(s.start),
    });
    expect(starts).toEqual([-1, -1, -1]);
    expect(on.rebuilds).toBe(1);
  });

  test('a render the host skips because its data is shown, after a reset: not a checkpoint', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      data(100, 'B'),
      take(200),
      take(500, fadeOut),
      { time: 800, kind: 'reset' },
      data(1000, 'B'),
      take(1200),
    ];
    const { on } = checkpointRun(() => root, load, steps, [
      [1300, 900, 1100, 1300],
      [1100],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([0]);
  });

  test('a reset, a render and a placement at one time: the render is a checkpoint', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(400, fadeOut),
      { time: 1000, kind: 'reset' },
      data(1000, 'B'),
      take(1000),
    ];
    const { on } = checkpointRun(() => root, load, steps, [
      [1000, 999, 1000, 1100],
      [999],
      [1000],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([3]);
  });

  test('a checkpoint that is not the first event at its time', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0, () =>
        fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 2000, ...lin })
      ),
      { time: 1000, kind: 'finish', segment: 0 },
      { time: 1000, kind: 'reset' },
      data(1000, 'B'),
      take(1000),
    ];
    const { on } = checkpointRun(() => root, load, steps, [
      [1000, 1500, 1000],
      [1000],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([3]);
  });

  test('a seek exactly at a reset, before any render after it', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(500, fadeOut),
      { time: 900, kind: 'reset' },
      data(1200, 'B'),
    ];
    checkpointRun(() => root, load, steps, [[900, 1300, 900], [900]]);
  });

  test('two renders after a reset with nothing placed between them: both checkpoints', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(300, fadeOut),
      { time: 600, kind: 'reset' },
      data(800, 'B'),
      data(1000, 'C', true),
      take(1200),
    ];
    const { on } = checkpointRun(() => root, load, steps, [
      [900, 1100, 1300, 900, 1100],
      [1100],
    ]);
    expect(on.sessions[0]!.candidates).toEqual([3, 4]);
  });

  test('a render and a reset at one time (a cut), then a render: the second render is a checkpoint', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      data(500, 'B'),
      { time: 500, kind: 'reset' },
      data(800, 'C'),
      take(1000),
    ];
    const starts: number[] = [];
    const { on } = checkpointRun(() => root, load, steps, [[900, 600, 900]]);
    expect(on.sessions[0]!.candidates).toEqual([3]);
    hostRun(() => root, load, steps, [[900, 600, 900]], {
      checkpoints: true,
      afterSeek: (s) => starts.push(s.start),
    });
    expect(starts).toEqual([3, -1, 3]);
  });

  test('a single write back, then a start-over: restore() puts the channel left written back', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0),
      take(1500, () => to(box(), { opacity: 0, duration: 400, ...lin })),
      { time: 1900, kind: 'reset' },
      data(2500, 'B'),
      take(2800),
    ];
    const frames: string[] = [];
    const { on } = checkpointRun(() => root, load, steps, [[2000, 1700, 3200]]);
    expect(on.exported[0]![1]).toContain('opacity:0.5');
    hostRun(() => root, load, steps, [[2000, 1700, 3200]], {
      checkpoints: true,
      afterSeek: (s) => frames.push(`${s.start}`),
    });
    expect(frames).toEqual(['-1', '-1', '3']);
  });

  test('a finish after a checkpoint on a placement from before it is left out of a start-over', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(0, () =>
        fromTo(box(), { opacity: 0 }, { opacity: 1, duration: 3000, ...lin })
      ),
      { time: 500, kind: 'reset' },
      data(700, 'B'),
      { time: 900, kind: 'finish', segment: 0 },
    ];
    checkpointRun(() => root, load, steps, [[1000, 600, 1000], [1000]]);
  });

  describe('a candidate whose render changes part of the page and refuses after a start-over', () => {
    /** B marks the box, then refuses over "C"; C writes "C". */
    const steps = (segment: boolean): HostStep[] => {
      const renderB = () => {
        box().dataset.part = 'b';
        if (label().textContent === 'C') throw new Error('B refuses over C');
        label().textContent = 'B';
      };
      return [
        segment
          ? {
              time: 200,
              kind: 'segment',
              render: renderB,
              data: 'B',
              hook: fadeIn,
            }
          : { time: 200, kind: 'data', render: renderB, data: 'B' },
        {
          time: 400,
          kind: 'data',
          render: () => {
            box().dataset.part = 'c';
            label().textContent = 'C';
          },
          data: 'C',
        },
      ];
    };
    for (const segment of [false, true]) {
      test(segment ? 'as a segment' : 'as a data change', () => {
        const load = cpGraphic();
        const run = hostRun(
          () => root,
          load,
          steps(segment),
          [[500, 300, 500, 300]],
          {
            checkpoints: true,
          }
        );
        expectSame(run);
        const session = run.sessions[0]!;
        expect(run.drops.map((d) => d.at)).toEqual([300]);
        // The seek to 300 started over at B, dropped, and built from the
        // load; the seeks after it build from the load. (After the segment
        // B, C is no candidate.)
        expect(session.starts).toEqual(
          segment ? [0, 0, -1, -1] : [1, 0, -1, -1]
        );
      });
    }
  });

  describe("a segment's hook that fails after a start-over, over state a skipped render set", () => {
    for (const how of ['throws', 'refuses'] as const) {
      test(`one that ${how}`, () => {
        const load0 = cpGraphic();
        let flag = false;
        const load = () => {
          load0();
          flag = false;
        };
        const steps: HostStep[] = [
          {
            time: 100,
            kind: 'data',
            render: () => {
              flag = true;
              label().textContent = 'S';
            },
            data: 'S',
          },
          data(300, 'B'),
          take(500, () => {
            if (flag) return fadeIn();
            if (how === 'throws') throw new Error('no flag');
            return null;
          }),
        ];
        const run = hostRun(() => root, load, steps, [[600, 200, 600]], {
          checkpoints: true,
        });
        expectSame(run);
        expect(run.drops.map((d) => d.at)).toEqual([600]);
        expect(run.sessions[0]!.starts).toEqual([1, -1, -1]);
      });
    }
  });

  test('three candidates where a build from the latest throws: the seek builds from the load, not the candidate before', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      data(100, 'B'),
      data(200, 'C'),
      {
        time: 300,
        kind: 'data',
        render: () => {
          if (label().textContent !== 'C') throw new Error('D needs C');
          label().textContent = 'D';
        },
        data: 'D',
      },
    ];
    const builds: number[] = [];
    const run = hostRun(() => root, load, steps, [[350, 150, 250]], {
      checkpoints: true,
      afterSeek: (s) => builds.push(s.lastSeekBuilds),
    });
    expectSame(run);
    expect(run.drops).toHaveLength(1);
    expect(run.sessions[0]!.starts).toEqual([2, -1, -1]);
    expect(builds).toEqual([2, 1, 0]);
  });

  test('the D1/D2 counter: one drop, and every seek draws what live draws', () => {
    const load0 = cpGraphic();
    let flag = false;
    let count = 0;
    const load = () => {
      load0();
      flag = false;
      count = 0;
    };
    const takeOf = (d: string) => () => {
      if (d === 'D2' && !flag) throw new Error('D2 needs D1 first');
      if (d === 'D1') flag = true;
      count++;
      return fromTo(box(), { x: 0 }, { x: 10 * count, duration: 100, ...lin });
    };
    const steps: HostStep[] = [
      data(100, 'D1'),
      take(200, takeOf('D1')),
      take(1000, fadeOut),
      { time: 1300, kind: 'reset' },
      data(2000, 'D2'),
      take(2100, takeOf('D2')),
    ];
    const run = hostRun(() => root, load, steps, [[2600, 500, 2600]], {
      checkpoints: true,
    });
    expectSame(run);
    expect(run.live.get(500)).toContain('translate:10px');
    expect(run.live.get(2600)).toContain('translate:20px');
    expect(run.drops.map((d) => d.at)).toEqual([2600]);
  });

  test("checkpoints is true, false or 'check': null, 1, a string, an object or a bigint is refused, naming ExportSession, before the load runs; absent is off", () => {
    let loads = 0;
    const load = () => void loads++;
    const events = [{ kind: 'data', time: 100, render: () => {} }] as const;
    for (const [bad, shownAs] of [
      [null, 'null'],
      [1, '1'],
      ['yes', '"yes"'],
      [{}, 'an object'],
      [1n, '1n'],
    ] as const) {
      expect(
        () =>
          new ExportSession(createProgram(), {
            load,
            events,
            checkpoints: bad as never,
          }),
        shownAs
      ).toThrow(
        `ExportSession: checkpoints must be true, false or 'check', got ${shownAs}`
      );
    }
    expect(loads).toBe(0);
    for (const [given, on] of [
      [{}, false],
      [{ checkpoints: undefined }, false],
      [{ checkpoints: false }, false],
      [{ checkpoints: true }, true],
      [{ checkpoints: 'check' }, true],
    ] as const) {
      const session = new ExportSession(createProgram(), {
        load,
        events,
        ...given,
      });
      expect(session.candidates, JSON.stringify(given)).toEqual(on ? [0] : []);
    }
    expect(loads).toBe(5);
  });

  test('a seek after a seek that threw starts over from the latest candidate at or before its time', () => {
    const load = cpGraphic();
    let fail = false;
    const steps: HostStep[] = [
      take(30, () => {
        if (fail) {
          fail = false;
          throw new Error('once');
        }
        return undefined;
      }),
      { time: 60, kind: 'reset' },
      data(100, 'B'),
    ];
    const live = hostRun(() => root, load, steps, [[150]]);
    const session = new ExportSession(createProgram(), {
      load,
      events: steps as never,
      checkpoints: true,
    });
    fail = true;
    expect(() => session.seek(50)).toThrow('once');
    expect(session.cursor).toBeUndefined();
    session.seek(150);
    expect(session.start).toBe(2);
    expect(session.drops).toEqual([]);
    expect(`150: ${dom(root)}`).toBe(live.expected[0]![0]);
  });

  test("a host's reset hook counts as a render performed: a seek back across its write starts over", () => {
    const load0 = cpGraphic();
    const load = () => {
      load0();
      box().dataset.rest = 'rendered';
    };
    const steps: HostStep[] = [
      take(100),
      take(1000, fadeOut),
      { time: 1400, kind: 'reset', hook: () => (box().dataset.rest = 'rest') },
    ];
    for (const checkpoints of [false, true]) {
      const run = hostRun(() => root, load, steps, [[1500, 1200]], {
        checkpoints,
      });
      expectSame(run);
      expect(run.drops).toEqual([]);
      expect(run.exported[0]![1]).toContain('data-rest=rendered');
    }
  });

  test('a schedule replaced between seeks: the next seek starts over from a candidate of the new plan', () => {
    const load = cpGraphic();
    const first: HostStep[] = [data(100, 'B'), data(300, 'C')];
    const second: HostStep[] = [data(100, 'B'), data(500, 'D')];
    const third: HostStep[] = [take(100), data(200, 'E')];
    const session = new ExportSession(createProgram(), {
      load,
      events: first as never,
      checkpoints: true,
    });
    session.seek(400);
    expect(session.start).toBe(1);
    session.replace(second as never);
    session.seek(400);
    expect(session.start).toBe(0);
    expect(`400: ${dom(root)}`).toBe(
      hostRun(() => root, load, second, [[400]]).expected[0]![0]
    );
    session.replace(third as never);
    session.seek(400);
    expect(session.start).toBe(-1);
    expect(session.drops).toEqual([]);
    expect(`400: ${dom(root)}`).toBe(
      hostRun(() => root, load, third, [[400]]).expected[0]![0]
    );
  });

  test('forward export over ten cycles: every frame as live, and the program holds only the entries since the last checkpoint', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [];
    for (let i = 0; i < 10; i++) {
      const base = i * 1000;
      steps.push(
        data(base + 100, `T${i}`, i % 2 === 1),
        take(base + 200),
        take(base + 700, fadeOut),
        { time: base + 950, kind: 'reset' }
      );
    }
    const seeks: number[] = [];
    for (let t = 0; t <= 10_000; t += 20) seeks.push(t);
    let most = 0;
    const run = hostRun(() => root, load, steps, [seeks], {
      checkpoints: true,
      afterSeek: (_s, program) => {
        most = Math.max(most, program.core.entries.length);
      },
    });
    expectSame(run);
    expect(run.drops).toEqual([]);
    expect(run.sessions[0]!.starts).toHaveLength(10);
    // The take, the takeout and the reset of one cycle.
    expect(most).toBeLessThanOrEqual(3);
    checkpointRun(() => root, load, steps, [
      seeks.filter((t) => t % 100 === 0),
    ]);
  });

  // These four document the render contract (§5.6): what they draw is not
  // a behaviour to keep.

  test('documents the contract: a counter in a closure, read after a start-over', () => {
    const load0 = cpGraphic();
    let count = 0;
    const load = () => {
      load0();
      count = 0;
    };
    const counted = () => {
      count++;
      return fromTo(box(), { x: 0 }, { x: 10 * count, duration: 100, ...lin });
    };
    const steps: HostStep[] = [
      take(0, counted),
      take(1000, fadeOut),
      { time: 1200, kind: 'reset' },
      data(1500, 'B'),
      take(2000, counted),
    ];
    const off = hostRun(() => root, load, steps, [[2500]]);
    expectSame(off);
    expect(off.exported[0]![0]).toContain('translate:20px');
    const on = hostRun(() => root, load, steps, [[2500]], {
      checkpoints: true,
    });
    expect(on.sessions[0]!.starts).toEqual([3]);
    expect(on.exported[0]![0]).toContain('translate:10px');
    expect(on.drops).toEqual([]);
  });

  test('documents the contract: a render that refuses the segment\'s data when the label shows "A"', () => {
    const load = cpGraphic();
    let refused = false;
    const steps: HostStep[] = [
      { time: 90, kind: 'reset' },
      {
        time: 100,
        kind: 'segment',
        render: () => {
          refused = label().textContent === 'A';
          if (!refused) label().textContent = 'S';
        },
        data: 'S',
        hook: () => (refused ? null : set(box(), { x: 10 })),
      },
      { time: 190, kind: 'reset' },
      data(200, 'Z'),
    ];
    const on = hostRun(() => root, load, steps, [[150], [250, 150]], {
      checkpoints: true,
    });
    // A first seek at 150: refused after the start-over, one drop, and the
    // build from the load refuses as live.
    expect(on.exported[0]).toEqual(on.expected[0]);
    expect(on.exported[0]![0]).not.toContain('translate');
    expect(on.sessions[0]!.drops).toHaveLength(1);
    // 250 then 150: the start-over at 100 is over "Z", and B is accepted.
    expect(on.exported[1]![1]).toContain('translate:10px');
    expect(on.sessions[1]!.drops).toEqual([]);
    const off = hostRun(() => root, load, steps, [[150], [250, 150]]);
    expectSame(off);
  });

  test('documents the contract: a take whose hook adds a class no render writes', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      take(1000, () => {
        $().one('.g')!.classList.add('on-air');
        return fadeIn();
      }),
    ];
    for (const checkpoints of [false, true]) {
      const run = hostRun(() => root, load, steps, [[900], [1500, 900]], {
        checkpoints,
      });
      expect(run.exported[0]![0]).toContain('class=g ');
      expect(run.exported[1]![1]).toContain('class=g on-air');
      expect(run.drops).toEqual([]);
      expect(run.live.get(900)).toContain('class=g ');
    }
  });

  test('documents the contract: B refuses unless it replaces "A", C writes "C" unless over "A"', () => {
    const load = cpGraphic();
    const steps: HostStep[] = [
      { time: 90, kind: 'reset' },
      {
        time: 100,
        kind: 'data',
        render: () => {
          if (label().textContent !== 'A') label().textContent = 'C';
        },
        data: 'C',
      },
      { time: 190, kind: 'reset' },
      {
        time: 200,
        kind: 'data',
        render: () => {
          if (label().textContent !== 'A') throw new Error('B refuses');
          label().textContent = 'B';
        },
        data: 'B',
      },
    ];
    const builds: number[] = [];
    const run = hostRun(
      () => root,
      load,
      steps,
      [[250], [250, 150, 250, 300, 150]],
      {
        checkpoints: true,
        afterSeek: (s) => builds.push(s.lastSeekBuilds),
      }
    );
    // A fresh session shows "A": the first seek at 250 starts over at B over
    // "A", and B succeeds.
    expect(run.exported[0]).toEqual(run.expected[0]);
    expect(run.sessions[0]!.drops).toEqual([]);
    const [s250, s150, again, s300, last] = run.exported[1]!;
    const expected = run.expected[1]!;
    expect(s250).toBe(expected[0]);
    // The seek to 150 starts over at C over "B": "C", where live shows "A".
    expect(s150).toContain('>C</>');
    expect(expected[1]).toContain('>A</>');
    // The second seek to 250 starts over at B over "C": one drop, two
    // builds, and the frame live draws.
    expect(again).toBe(expected[2]);
    expect(run.sessions[1]!.drops.map((d) => d.at)).toEqual([250]);
    expect(builds.slice(1)).toEqual([1, 1, 2, 0, 1]);
    expect(s300).toBe(expected[3]);
    // Later seeks build from the load: "A" at 150, as live.
    expect(last).toBe(expected[4]);
    expect(run.sessions[1]!.start).toBe(-1);
  });

  test('random host schedules, with a negative control that takes a reset as a checkpoint', () => {
    let seed = 7;
    const r = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pickOf = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    /** A render of `v`: the label, what the box shows now, and the box re-created for "v*". */
    const renderOf = (v: string) => () => {
      if (v.endsWith('*')) recreate_();
      label().textContent = v;
      label().dataset.w = box().style.opacity;
    };
    const schedule = (): HostStep[] => {
      const steps: HostStep[] = [];
      let t = 0;
      let segments: number[] = [];
      for (let i = 0; i < 14; i++) {
        t += pickOf([0, 50, 120, 300, 450]);
        const roll = r();
        if (roll < 0.3) {
          const v = pickOf(['B', 'C', 'D*', 'E*']);
          steps.push({ time: t, kind: 'data', render: renderOf(v), data: v });
        } else if (roll < 0.6) {
          const v = pickOf(['B', 'C', 'D*', undefined]);
          const d = pickOf([0, 150, 400]);
          const value = pickOf([0.2, 0.6, 1]);
          const hook =
            r() < 0.5
              ? () =>
                  fromTo(
                    box(),
                    { opacity: 1 - value },
                    { opacity: value, duration: d, ...lin }
                  )
              : () =>
                  fromTo(
                    box(),
                    { x: 0 },
                    { x: Math.round(value * 50), duration: d, ...lin }
                  );
          segments.push(steps.length);
          steps.push({
            time: t,
            kind: 'segment',
            ...(v !== undefined && { render: renderOf(v), data: v }),
            hook,
          });
        } else if (roll < 0.8) {
          steps.push({ time: t, kind: 'reset' });
          segments = [];
          if (r() < 0.3) {
            steps.push({
              time: t,
              kind: 'segment',
              hook: () => set(box(), { opacity: 0.3 }),
            });
          }
        } else if (segments.length > 0) {
          steps.push({
            time: t,
            kind: pickOf(['finish', 'cancel', 'release'] as const),
            segment: pickOf(segments),
          });
        }
      }
      return steps;
    };
    let negativeFailed = 0;
    let startOvers = 0;
    const runs = 120;
    for (let n = 0; n < runs; n++) {
      const load = cpGraphic();
      const steps = schedule();
      const end = steps.at(-1)!.time + 300;
      const times = Array.from({ length: 8 }, () =>
        Math.round(r() * end)
      ).concat(steps.map((s) => s.time));
      const lists = [
        times,
        [...times].reverse(),
        [pickOf(times)],
        [pickOf(times)],
      ];
      const on = hostRun(() => root, load, steps, lists, { checkpoints: true });
      expect(on.exported, `schedule ${n}`).toEqual(on.expected);
      expect(on.drops).toEqual([]);
      startOvers += on.sessions.reduce(
        (sum, s) => sum + s.starts.filter((k) => k >= 0).length,
        0
      );
      const check = hostRun(() => root, load, steps, lists.slice(0, 1), {
        checkpoints: 'check',
      });
      expect(check.exported, `schedule ${n}, checking`).toEqual(check.expected);
      // The negative control: every reset taken as a checkpoint too.
      const resets = steps.flatMap((s, i) => (s.kind === 'reset' ? [i] : []));
      const events = steps as never;
      const candidates = [
        ...new Set([
          ...new ExportSession(createProgram(), {
            load,
            events,
            checkpoints: true,
          }).candidates,
          ...resets,
        ]),
      ].sort((a, b) => a - b);
      const frames: string[] = [];
      for (const list of lists) {
        const session = new ExportSession(createProgram(), {
          load,
          events,
          checkpoints: true,
          candidates,
        });
        for (const T of list) {
          try {
            session.seek(T);
            frames.push(`${T}: ${dom(root)}`);
          } catch {
            frames.push(`${T}: threw`);
          }
        }
      }
      if (JSON.stringify(frames) !== JSON.stringify(on.expected.flat())) {
        negativeFailed++;
      }
      document.body.innerHTML = '';
    }
    console.log(
      `checkpoint fuzz: ${runs} schedules, ${startOvers} start-overs, the negative control failed ${negativeFailed}`
    );
    expect(startOvers).toBeGreaterThan(runs);
    expect(negativeFailed).toBeGreaterThan(0);
  }, 60_000);
});
