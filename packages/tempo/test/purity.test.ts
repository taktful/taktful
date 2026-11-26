import { describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  fromTo,
  loop,
  timeline,
  to,
} from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';

// §6.10 purity and §6.12 isolation.

/** A target that records every property read or write. */
function spy<T extends object>(target: T, log: string[]): T {
  return new Proxy(target, {
    get(t, k, r) {
      log.push(`get ${String(k)}`);
      return Reflect.get(t, k, r);
    },
    set(t, k, v, r) {
      log.push(`set ${String(k)}`);
      return Reflect.set(t, k, v, r);
    },
    has(t, k) {
      log.push(`has ${String(k)}`);
      return Reflect.has(t, k);
    },
  });
}

describe('purity (§6.10)', () => {
  test('building an animation reads and writes nothing on its targets', () => {
    const log: string[] = [];
    const a = spy({ x: 0, y: 0 }, log);
    const b = spy({ x: 0, y: 0 }, log);
    const anim = timeline({ defaults: { duration: 100 } })
      .to([a, b], { x: 10, stagger: 20 })
      .fromTo(a, { y: 0 }, { y: (t: unknown, i: number) => i + 1 })
      .add(loop(to(b, { x: '+=1' }), { yoyo: true }));
    expect(anim.duration).toBe(Infinity);
    expect(log).toEqual([]);
  });

  test('option and property objects are deeply equal before and after binding and playing', () => {
    const el = document.createElement('div');
    el.style.opacity = '0.5';
    document.body.append(el);
    const vars = {
      opacity: 1,
      x: { to: 50, duration: 200 },
      duration: 300,
      stagger: { each: 10, from: 'center' as const },
    };
    const defaults = { duration: 100, ease: 'linear' as const };
    const before = JSON.stringify([vars, defaults]);
    const anim = timeline({ defaults }).to([el], vars);
    const p = createProgram();
    p.place(anim, { at: 0 });
    p.write(150);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(anim);
    clock.advance(400);
    clock.tick();
    expect(JSON.stringify([vars, defaults])).toBe(before);
    el.remove();
  });

  test('sampling writes nothing', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(fromTo(box, { x: 0 }, { x: 10, duration: 100 }), { at: 0 });
    p.sample(50);
    p.markersBetween(0, 100);
    expect(box.x).toBe(0);
  });
});

describe('isolation (§6.12)', () => {
  test('two players with different clocks in one page do not affect each other', () => {
    const a = { x: 0 };
    const b = { x: 0 };
    const c1 = new FakeClock();
    const c2 = new FakeClock();
    const p1 = createPlayer({ clock: c1 });
    const p2 = createPlayer({ clock: c2 });
    p1.play(fromTo(a, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' }));
    c2.advance(500);
    p2.play(fromTo(b, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' }));
    c1.advance(100);
    c1.tick();
    c2.advance(800);
    c2.tick();
    expect(a.x).toBe(10);
    expect(b.x).toBe(30);
  });

  test('two copies of the module in one page work', async () => {
    // A second, separate instance of the module.
    vi.resetModules();
    const copy = await import('../src/index.ts');
    expect(copy.createProgram).not.toBe(createProgram);
    const box = { x: 0, y: 0 };
    const p1 = createProgram();
    const p2 = copy.createProgram();
    p1.place(fromTo(box, { x: 0 }, { x: 10, duration: 100, ease: 'linear' }), {
      at: 0,
    });
    p2.place(
      copy.fromTo(box, { y: 0 }, { y: 20, duration: 100, ease: 'linear' }),
      { at: 0 }
    );
    p1.write(50);
    p2.write(50);
    expect(box).toEqual({ x: 5, y: 10 });
  });
});
