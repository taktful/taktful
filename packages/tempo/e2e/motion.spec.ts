import { expect, test, type Page } from '@playwright/test';

// §5.3.5's motion helpers on real elements in Chromium: a wiggle about where
// the box is, a ball that squashes on the ground where outBounce lands with
// its bottom kept there by transform-origin, and a particle on its
// ballistic arc with drag, each against its formula by the boxes Chromium
// lays out, and the same in forward and shuffled seek order; before launch,
// on an ease that dips, the particle's path mirrored through its launch
// point; and the frames each engine writes where its last bit of sin shows.

type Tempo = typeof import('../src/index.ts');
type Motion = typeof import('../src/motion.ts');
type W = { tempo: Tempo; motion: Motion };

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

test('a wiggle moves the box about where it is, and leaves it there', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(() => {
    const { tempo, motion } = window as unknown as W;
    const box = document.createElement('div');
    box.style.cssText =
      'position:absolute;left:100px;top:50px;width:20px;height:20px';
    document.body.append(box);
    const p = tempo.createProgram();
    p.place(
      tempo.to(box, {
        x: motion.wiggle({ amplitude: 12, wiggles: 8, type: 'easeOut' }),
        duration: 600,
      }),
      { at: 0 }
    );
    const w = 8;
    const formula = (q: number) =>
      q === 0 || q === 1
        ? 0
        : 12 * (1 - (3 * q * q - 2 * q * q * q)) * Math.sin(Math.PI * w * q);
    let gap = 0;
    let max = 0;
    const xs: number[] = [];
    for (let T = 0; T <= 700; T += 10) {
      p.write(T);
      const x = box.getBoundingClientRect().x - 100;
      xs.push(x);
      gap = Math.max(gap, Math.abs(x - formula(Math.min(T / 600, 1))));
      max = Math.max(max, Math.abs(x));
    }
    p.write(600);
    const end = box.getBoundingClientRect().x;
    return { gap, max, end, xs };
  });
  expect(r.gap).toBeLessThan(0.01);
  expect(r.max).toBeGreaterThan(8);
  expect(r.max).toBeLessThanOrEqual(12);
  expect(r.end).toBe(100);
  // It swings both ways.
  expect(Math.min(...r.xs)).toBeLessThan(-4);
});

test('a bouncing ball squashes on the ground at the impacts, its bottom kept there', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(() => {
    const { tempo, motion } = window as unknown as W;
    const ball = document.createElement('div');
    ball.style.cssText =
      'position:absolute;left:200px;top:200px;width:40px;height:40px;' +
      'border-radius:50%;background:#c00;transform-origin:50% 100%';
    document.body.append(ball);
    const p = tempo.createProgram();
    p.place(
      tempo.to(ball, {
        y: { from: -150, to: 0, ease: 'outBounce' },
        ...motion.squash({ amount: 0.3 }),
        duration: 1200,
      }),
      { at: 0 }
    );
    const impacts = [1 / 2.75, 2 / 2.75, 2.5 / 2.75].map((c) => {
      p.write(1200 * c);
      const b = ball.getBoundingClientRect();
      return { bottom: b.bottom, width: b.width, height: b.height };
    });
    let lowest = 0;
    for (let T = 0; T <= 1300; T += 5) {
      p.write(T);
      lowest = Math.max(lowest, ball.getBoundingClientRect().bottom);
    }
    p.write(600);
    const between = ball.getBoundingClientRect();
    p.write(1200);
    const end = ball.getBoundingClientRect();
    return {
      impacts,
      lowest,
      between: { width: between.width, height: between.height },
      end: { bottom: end.bottom, width: end.width, height: end.height },
    };
  });
  const H = [1, 0.25, 0.0625];
  // The scale is written with 4 decimals (0.98125 as 0.9813), so a size is
  // within 0.002 px of its exact value.
  r.impacts.forEach((im, j) => {
    expect(im.bottom).toBeCloseTo(240, 3);
    expect(im.height).toBeCloseTo(40 * (1 - 0.3 * H[j]!), 2);
    expect(im.width).toBeCloseTo(40 * (1 + 0.3 * H[j]!), 2);
  });
  // transform-origin at the bottom: the ball never sinks into the ground.
  expect(r.lowest).toBeLessThanOrEqual(240.001);
  expect(r.between).toEqual({ width: 40, height: 40 });
  expect(r.end).toEqual({ bottom: 240, width: 40, height: 40 });
});

test('a particle flies its arc with drag, the same in any seek order', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(() => {
    const { tempo, motion } = window as unknown as W;
    const sparks = [0, 1, 2].map(() => {
      const s = document.createElement('div');
      s.style.cssText =
        'position:absolute;left:299px;top:299px;width:2px;height:2px';
      document.body.append(s);
      return s;
    });
    const velocity = (i: number) => 400 + tempo.hash(1, i) * 300;
    const angle = (i: number) => -90 + (tempo.hash(2, i) - 0.5) * 60;
    const p = tempo.createProgram();
    p.place(
      tempo.to(sparks, {
        ...motion.physics({
          velocity,
          angle,
          gravity: 900,
          drag: 1.5,
          duration: 1500,
        }),
      }),
      { at: 0 }
    );
    const k = 1.5;
    const form = (v0: number, a: number, t: number) =>
      (a / k) * t + ((v0 - a / k) * (1 - Math.exp(-k * t))) / k;
    const centre = (s: HTMLElement): [number, number] => {
      const b = s.getBoundingClientRect();
      return [b.x + b.width / 2 - 300, b.y + b.height / 2 - 300];
    };
    const times: number[] = [];
    for (let T = 0; T <= 1600; T += 20) times.push(T);
    let gap = 0;
    const forward = new Map<number, string>();
    for (const T of times) {
      p.write(T);
      const t = Math.min(T, 1500) / 1000;
      sparks.forEach((s, i) => {
        const a = (angle(i) * Math.PI) / 180;
        const [x, y] = centre(s);
        gap = Math.max(
          gap,
          Math.abs(x - form(velocity(i) * Math.cos(a), 0, t)),
          Math.abs(y - form(velocity(i) * Math.sin(a), 900, t))
        );
      });
      forward.set(T, JSON.stringify(sparks.map(centre)));
    }
    // A shuffled order of the same times.
    const shuffled = [...times];
    let seed = 7;
    for (let i = shuffled.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = seed % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    let differ = 0;
    for (const T of shuffled) {
      p.write(T);
      if (JSON.stringify(sparks.map(centre)) !== forward.get(T)) differ++;
    }
    p.write(0);
    const start = sparks.map(centre);
    p.write(300);
    const mid = sparks.map(centre);
    return { gap, differ, start, mid };
  });
  expect(r.gap).toBeLessThan(0.01);
  expect(r.differ).toBe(0);
  expect(r.start).toEqual([
    [0, 0],
    [0, 0],
    [0, 0],
  ]);
  // Rising at 300 ms, and apart: each particle its own.
  for (const [, y] of r.mid) expect(y).toBeLessThan(-30);
  expect(new Set(r.mid.map(String)).size).toBe(3);
});

test('before launch the motion is mirrored: the dip under inBack, and the same frame in each engine for these fixtures', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(() => {
    const { tempo, motion } = window as unknown as W;
    // A spark launched up with gravity and drag, on inBack over 1.5 s: it
    // dips below the launch point first, by −y(−t), the motion after
    // launch mirrored through the launch point.
    const s = document.createElement('div');
    s.style.cssText =
      'position:absolute;left:299px;top:299px;width:2px;height:2px';
    document.body.append(s);
    const ph = motion.physics({
      velocity: 400,
      angle: -90,
      gravity: 900,
      drag: 1.5,
      duration: 1500,
    });
    const p = tempo.createProgram();
    p.place(
      tempo.to(s, {
        x: { ...ph.x, ease: 'inBack' },
        y: { ...ph.y, ease: 'inBack' },
      }),
      { at: 0 }
    );
    const centre = (): [number, number] => {
      const b = s.getBoundingClientRect();
      return [b.x + b.width / 2 - 300, b.y + b.height / 2 - 300];
    };
    const k = 1.5;
    const form = (v0: number, a: number, t: number) =>
      (a / k) * t + ((v0 - a / k) * (1 - Math.exp(-k * t))) / k;
    let gap = 0;
    let deepest = 0;
    let deepestAt = 0;
    for (let T = 0; T <= 900; T += 30) {
      p.write(T);
      const q = T / 1500;
      const t = (2.70158 * q * q * q - 1.70158 * q * q) * 1.5;
      if (t >= 0) continue;
      const [x, y] = centre();
      gap = Math.max(gap, Math.abs(x), Math.abs(y - -form(-400, 900, -t)));
      if (y > deepest) {
        deepest = y;
        deepestAt = T;
      }
    }
    // Gravity against acceleration 1 at 4.837°: y's acceleration is
    // sin(4.837°)'s last bit (Sol); a launch along 4.837° against gravity
    // (Astra). Written on an ease reaching −1 (×50 for Astra's) at 500 ms.
    const write = (
      o: Omit<Parameters<Motion['physics']>[0], 'duration'>,
      reach: number
    ) => {
      const obj = { y: 7 };
      const q = tempo.createProgram();
      const m = motion.physics({ ...o, duration: 1000 });
      q.place(
        tempo.to(obj, {
          y: { ...m.y, ease: (u: number) => u - (4 * reach + 2) * u * (1 - u) },
        }),
        { at: 0 }
      );
      q.write(500);
      return obj.y;
    };
    const sol = {
      gravity: -0.08432133285043186,
      acceleration: 1,
      accelerationAngle: 4.837,
    };
    const astra = {
      velocity: 1,
      angle: 4.837,
      gravity: 0.08432133285043186,
      drag: 1,
    };
    return {
      chrome: Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]),
      sin: Math.sin((4.837 * Math.PI) / 180),
      gap,
      deepest,
      deepestAt,
      sol50: write({ ...sol, drag: 50 }, 1),
      sol800: write({ ...sol, drag: 800 }, 1),
      astra50: write(astra, 50),
    };
  });
  // Within the layout's rounding of the formula, and below the launch
  // point (y down) by up to 44.32 px, 630 ms in (t = −0.15 s), where the
  // spark is 44.32 px above it at +0.15 s.
  expect(r.gap).toBeLessThan(0.01);
  expect(r.deepest).toBeCloseTo(44.324, 2);
  expect(r.deepestAt).toBe(630);
  // These fixtures give the same frame with each engine's sine (115's is
  // the double below 158's): y's acceleration 0 or 2⁻⁵⁶ is 0 or −2.7e-19
  // px at t = −1 with drag 50 (−1.7e-20 with 800), and Astra's −4.216067
  // at −50 either
  // way. They are chosen small; a large enough term shows the difference
  // (the next test).
  expect([0.08432133285043186, 0.08432133285043188]).toContain(r.sin);
  if (r.chrome === 115) expect(r.sin).toBe(0.08432133285043186);
  expect(r.sol50).toBe(7);
  expect(r.sol800).toBe(7);
  expect(r.astra50).toBeCloseTo(7 - 4.216067, 6);
});

test("where a large term carries the engine's last bit of sin, each engine writes its own frame, mirrored before launch", async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(() => {
    const { tempo, motion } = window as unknown as W;
    // Gravity −0.08432133285043186·2⁶⁰ against acceleration 2⁶⁰ at 4.837°:
    // y's acceleration is 0 where sin(4.837°) is 0.08432133285043186
    // (Chrome 115) and 16 px/s² where it is the double above (Chromium
    // 158), as the terms cancel and the scale makes the last bit visible.
    const write = (
      o: Omit<Parameters<Motion['physics']>[0], 'duration'>,
      duration: number,
      ease: 'linear' | 'inBack',
      T: number
    ) => {
      const obj = { y: 7 };
      const p = tempo.createProgram();
      const m = motion.physics({ ...o, duration });
      p.place(tempo.to(obj, { y: { ...m.y, ease } }), { at: 0 });
      p.write(T);
      return obj.y;
    };
    const big = {
      gravity: -0.08432133285043186 * 2 ** 60,
      acceleration: 2 ** 60,
      accelerationAngle: 4.837,
    };
    const sol57 = {
      gravity: -12151984742546832,
      acceleration: 2 ** 57,
      accelerationAngle: 4.837,
      drag: 50,
    };
    return {
      chrome: Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]),
      sin: Math.sin((4.837 * Math.PI) / 180),
      // At 1 s of a linear 1 s tween: t = 1.
      after: write(big, 1000, 'linear', 1000),
      // Halfway through a 12 s inBack tween: t = −1.05237 s.
      before: write(big, 12000, 'inBack', 6000),
      // Sol's, with drag 50, at t = 1.
      sol57: write(sol57, 1000, 'linear', 1000),
    };
  });
  expect([0.08432133285043186, 0.08432133285043188]).toContain(r.sin);
  if (r.chrome === 115) expect(r.sin).toBe(0.08432133285043186);
  if (r.sin === 0.08432133285043186) {
    // Chrome 115's frames.
    expect(r.after).toBe(7);
    expect(r.before).toBe(7);
    expect(r.sol57).toBe(7);
  } else {
    // Chromium 158's: 8 px at 1 s, −8.859861 at t = −1.05237 s (16·t²/2
    // mirrored), and 0.0392 px with Sol's drag.
    expect(r.after).toBe(15);
    expect(r.before).toBeCloseTo(7 - 8.859861, 6);
    expect(r.sol57).toBeCloseTo(7.0392, 6);
  }
});
