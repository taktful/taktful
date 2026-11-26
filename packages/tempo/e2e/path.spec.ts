import { expect, test, type Page } from '@playwright/test';

// §5.12, the path helpers, in Chromium: lengths and points against
// getTotalLength() and getPointAtLength() within the figures P6 measured;
// drawPath's let-go showing a closed path's join, an overshooting ease that
// wraps no copy of the dash onto the path, no round dot over a dash of
// length 0; and an element that follows motionPath's path.

type Tempo = typeof import('../src/index.ts');
type PathHelpers = typeof import('../src/path.ts');
type W = { tempo: Tempo; path: PathHelpers };

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true
  );
}

/**
 * In the page: an SVG of the given size on the stage, and a rasteriser that
 * draws the SVG as it stands (inline styles and attributes as tempo wrote
 * them) into a canvas and returns its alpha channel.
 */
const SETUP = `
  window.svgStage = (w, h, inner) => {
    const host = document.createElement('div');
    host.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w +
      '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' + inner + '</svg>';
    document.getElementById('stage').append(host);
    return host.firstElementChild;
  };
  window.alphaOf = async (svg) => {
    const w = Number(svg.getAttribute('width'));
    const h = Number(svg.getAttribute('height'));
    const src = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
    await img.decode();
    const c = new OffscreenCanvas(w, h);
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, w, h).data;
    const a = new Uint8Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
    return a;
  };
`;

type Helpers = {
  svgStage: (w: number, h: number, inner: string) => SVGSVGElement;
  alphaOf: (svg: SVGSVGElement) => Promise<Uint8Array>;
};

const PATHS: Record<string, { d: string; arc: boolean }> = {
  cubicS: { d: 'M10 80 C40 10 65 10 95 80 S150 150 180 80', arc: false },
  lines: { d: 'M10 10 H 90 V 90 H 10 Z', arc: false },
  quadT: { d: 'M20 50 Q 60 -20 100 50 T 180 50', arc: false },
  arcRotated: { d: 'M10 100 A 60 40 30 0 1 150 100', arc: true },
  swoosh: { d: 'M0 0 C 300 0 300 200 600 200 L 1200 200', arc: false },
  relativeMix: {
    d: 'm10 10 l 50 0 c 10 0 20 10 20 20 s -10 20 -20 20 q -20 0 -30 -10 t -10 -30 a 20 20 0 0 0 -10 -10 z',
    arc: true,
  },
  unitQuarterArc: { d: 'M0 0 A1 1 0 0 1 1 1', arc: true },
  unitCubic: { d: 'M0 0 C 0.2 1 0.8 1 1 0', arc: false },
};

test('lengths and points agree with getTotalLength() and getPointAtLength() within the measured figures', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate((paths) => {
    const w = window as unknown as W;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    document.body.append(svg);
    const out: Record<
      string,
      { length: number; point: number; total: number }
    > = {};
    for (const [name, { d }] of Object.entries(paths)) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
      const L = p.getTotalLength();
      const m = w.path.measurePath(d);
      let point = 0;
      for (let i = 0; i <= 400; i++) {
        const c = p.getPointAtLength((i / 400) * L);
        const j = m.at(i / 400);
        point = Math.max(point, Math.hypot(c.x - j.x, c.y - j.y));
      }
      out[name] = { length: Math.abs(L - m.length), point, total: L };
    }
    return out;
  }, PATHS);
  // Chromium approximates an arc its own way, and its error grows with the
  // arc's size: P6 measured 0.042 px and 0.023 px on the rotated arc, whose
  // path is 212 px long, so an arc's figures are those relative to its
  // path's length (2e-4 and 1.1e-4 of it), and never below the figures
  // without arcs. The unit quarter arc is held to those (measured 1e-6 px).
  const arcLength = 0.042 / result.arcRotated!.total;
  const arcPoint = 0.023 / result.arcRotated!.total;
  for (const [name, { arc }] of Object.entries(PATHS)) {
    const r = result[name]!;
    // P6: 1e-4 px and 0.001 px without arcs.
    if (arc) {
      expect(r.length, name).toBeLessThanOrEqual(
        Math.max(1e-4, arcLength * r.total)
      );
      expect(r.point, name).toBeLessThanOrEqual(
        Math.max(0.001, arcPoint * r.total)
      );
    } else {
      expect(r.length, name).toBeLessThanOrEqual(1e-4);
      expect(r.point, name).toBeLessThanOrEqual(0.001);
    }
  }
  // The paths without a rotated arc are within the tight figures too.
  expect(result.relativeMix!.length).toBeLessThanOrEqual(1e-4);
  expect(result.relativeMix!.point).toBeLessThanOrEqual(0.001);
});

test('a draw on of a closed path shows the join after the let-go, and the full dash exactly at the end', async ({
  page,
}) => {
  await open(page);
  await page.addScriptTag({ content: SETUP });
  const result = await page.evaluate(async () => {
    const w = window as unknown as W & Helpers;
    const style =
      'fill="none" stroke="black" stroke-width="16" stroke-linejoin="miter"';
    const tri = 'M40 160 L100 40 L160 160 Z';
    const svg = w.svgStage(200, 200, `<path d="${tri}" ${style}/>`);
    const ref = w.svgStage(200, 200, `<path d="${tri}" ${style}/>`);
    const path = svg.querySelector('path')!;
    const p = w.tempo.createProgram();
    p.place(
      w.tempo.to(path, {
        ...w.path.drawPath('0% 0%', '0% 100%'),
        duration: 1000,
      }),
      { at: 0 }
    );
    const undashed = await w.alphaOf(ref);
    const diff = (a: Uint8Array) => {
      let n = 0;
      for (let i = 0; i < a.length; i++) if (a[i] !== undashed[i]) n++;
      return n;
    };
    p.write(1000);
    const atEnd = {
      dash: path.style.strokeDasharray,
      pathLength: path.getAttribute('pathLength'),
      diff: diff(await w.alphaOf(svg)),
    };
    p.write(1001);
    const after = {
      dash: path.style.strokeDasharray,
      pathLength: path.getAttribute('pathLength'),
      diff: diff(await w.alphaOf(svg)),
    };
    p.write(0);
    const before = await w.alphaOf(svg);
    return { atEnd, after, beforeLit: before.filter((a) => a > 0).length };
  });
  // Exactly at the end the track is present: a full dash without the join.
  expect(result.atEnd.dash).toBe('1, 10');
  expect(result.atEnd.pathLength).toBe('1');
  expect(result.atEnd.diff).toBeGreaterThan(50);
  // After it the tracks let go, and the undashed stroke shows, join and all.
  expect(result.after.dash).toBe('');
  expect(result.after.pathLength).toBeNull();
  expect(result.after.diff).toBe(0);
  expect(result.beforeLit).toBe(0);
});

test('an overshooting ease wraps no copy of the dash onto the path', async ({
  page,
}) => {
  await open(page);
  await page.addScriptTag({ content: SETUP });
  const result = await page.evaluate(async () => {
    const w = window as unknown as W & Helpers;
    const cases: [string, unknown, unknown][] = [
      ['inBack', [0, 0.05], [0.95, 1]],
      ['outElastic', '0% 10%', '90% 100%'],
    ];
    const out: Record<
      string,
      { stray: number; outside: number; lit: number; frames: number }
    > = {};
    for (const [ease, from, to] of cases) {
      const svg = w.svgStage(
        320,
        40,
        '<path d="M10 20 L310 20" fill="none" stroke="black" stroke-width="8"/>'
      );
      const path = svg.querySelector('path')!;
      const p = w.tempo.createProgram();
      p.place(
        w.tempo.to(path, {
          ...w.path.drawPath(from as [number, number], to as [number, number], {
            ease: ease as 'inBack',
          }),
          duration: 1000,
        }),
        { at: 0 }
      );
      const num = (s: string) => Number(/-?[\d.e+-]+/.exec(s)![0]);
      let stray = 0; // frames lit while the eased segment is off the path
      let outside = 0; // frames lit outside the eased segment
      let lit = 0;
      for (let t = 0; t <= 1000; t += 10) {
        p.write(t);
        const a = -num(path.style.strokeDashoffset || '0');
        const len = num(path.style.strokeDasharray.split(/[ ,]+/)[0]!);
        const b = a + Math.max(len, 0);
        const alpha = await w.alphaOf(svg);
        // Lit columns, from the row through the stroke.
        let lo = Infinity;
        let hi = -Infinity;
        for (let x = 0; x < 320; x++) {
          if (alpha[20 * 320 + x]! > 0) {
            lo = Math.min(lo, x);
            hi = Math.max(hi, x);
            lit++;
          }
        }
        if (lo === Infinity) continue;
        if (b <= 0 || a >= 1) stray++;
        else if (
          lo < 10 + 300 * Math.max(a, 0) - 1 ||
          hi > 10 + 300 * Math.min(b, 1) + 1
        ) {
          outside++;
        }
      }
      // The eased segment does leave the path: below 0 for inBack, past 1
      // for outElastic.
      let frames = 0;
      for (let t = 0; t <= 1000; t += 10) {
        p.write(t);
        const a = -num(path.style.strokeDashoffset || '0');
        const len = num(path.style.strokeDasharray.split(/[ ,]+/)[0]!);
        if (a + Math.max(len, 0) <= 0 || a >= 1) frames++;
      }
      out[ease] = { stray, outside, lit, frames };
    }
    return out;
  });
  for (const ease of ['inBack', 'outElastic']) {
    expect(result[ease]!.frames, ease).toBeGreaterThan(0);
    expect(result[ease]!.lit, ease).toBeGreaterThan(0);
    expect(result[ease]!.stray, ease).toBe(0);
    expect(result[ease]!.outside, ease).toBe(0);
  }
});

test('a round cap never draws a dot over a dash of length 0', async ({
  page,
}) => {
  await open(page);
  await page.addScriptTag({ content: SETUP });
  const result = await page.evaluate(async () => {
    const w = window as unknown as W & Helpers;
    const svg = w.svgStage(
      200,
      40,
      '<path d="M20 20 L180 20" fill="none" stroke="black" stroke-width="16" stroke-linecap="round"/>'
    );
    const path = svg.querySelector('path')!;
    const p = w.tempo.createProgram();
    p.place(
      w.tempo.to(path, {
        ...w.path.drawPath('0% 0%', '0% 100%', {
          caps: 'round',
          ease: 'inQuint',
        }),
        duration: 1000,
      }),
      { at: 0 }
    );
    const frames: { t: number; dash: string; cap: string; lit: number }[] = [];
    for (let t = 0; t <= 200; t += 10) {
      p.write(t);
      const alpha = await w.alphaOf(svg);
      frames.push({
        t,
        dash: path.style.strokeDasharray,
        cap: path.style.strokeLinecap,
        lit: alpha.filter((a) => a > 0).length,
      });
    }
    p.write(600);
    const later = {
      cap: path.style.strokeLinecap,
      lit: (await w.alphaOf(svg)).filter((a) => a > 0).length,
    };
    return { frames, later };
  });
  const zero = result.frames.filter((f) => /^0(, | )10$/.test(f.dash));
  // inQuint keeps the dash under 5e-7, written 0, until 54 ms.
  expect(zero.length).toBeGreaterThanOrEqual(5);
  for (const f of zero) {
    expect(f.cap, `${f.t} ms`).toBe('butt');
    expect(f.lit, `${f.t} ms`).toBe(0);
  }
  expect(result.later.cap).toBe('round');
  expect(result.later.lit).toBeGreaterThan(0);
});

test('an element follows motionPath, and rotates with the tangent', async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(() => {
    const w = window as unknown as W;
    const d = 'M20 30 C 120 -40 220 140 320 60 L 380 120';
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.style.cssText = 'position:absolute;left:0;top:0';
    const ref = document.createElementNS(NS, 'path');
    ref.setAttribute('d', d);
    svg.append(ref);
    document.body.append(svg);
    const L = ref.getTotalLength();
    const dot = document.createElement('div');
    dot.style.cssText =
      'position:absolute;left:0;top:0;width:2px;height:2px;margin-left:-1px;margin-top:-1px';
    document.body.append(dot);
    const p = w.tempo.createProgram();
    p.place(
      w.tempo.to(dot, {
        ...w.path.motionPath(d, { rotate: true }),
        duration: 1000,
        ease: 'linear',
      }),
      { at: 0 }
    );
    // The page's own tangent: the direction of the chord between
    // getPointAtLength() points 0.25 px either side; at an end, one-sided
    // chords of 0.25 and 0.5 px extrapolated to 0 (a one-sided chord lags
    // the tangent by half the curvature times its length).
    const chord = (a: number, b: number) => {
      const p0 = ref.getPointAtLength(Math.max(0, a));
      const p1 = ref.getPointAtLength(Math.min(L, b));
      return (Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI;
    };
    const off = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
    const D = 0.25;
    let gap = 0;
    let angleGap = 0;
    let compared = 0;
    for (let t = 0; t <= 1000; t += 25) {
      p.write(t);
      const r = dot.getBoundingClientRect();
      const l = (t / 1000) * L;
      const c = ref.getPointAtLength(l);
      gap = Math.max(
        gap,
        Math.hypot(r.x + r.width / 2 - c.x, r.y + r.height / 2 - c.y)
      );
      // tempo writes the individual rotate property, in degrees. Skip a
      // sample whose chords either side differ by over 1°: a corner.
      const a = parseFloat(getComputedStyle(dot).rotate);
      if (l > 0 && l < L && off(chord(l - D, l), chord(l, l + D)) > 1) continue;
      const want =
        l === 0
          ? 2 * chord(0, D) - chord(0, 2 * D)
          : l === L
            ? 2 * chord(L - D, L) - chord(L - 2 * D, L)
            : chord(l - D, l + D);
      angleGap = Math.max(angleGap, off(a, want));
      compared++;
    }
    return { gap, angleGap, compared };
  });
  expect(result.gap).toBeLessThan(0.01);
  expect(result.compared).toBeGreaterThan(35);
  expect(result.angleGap).toBeLessThan(0.05);
});
