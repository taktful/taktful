// §5.12: generators of straight cubics that stop without reversing, for
// path.test.ts and path-noise.test.ts.

/**
 * Fable's generator for straight cubics that stop without reversing:
 * `B′ = D (t − r)²` with `r = p/q`, legs `D·(p², −p(q − p), (q − p)²)` in
 * tenths, starts within ±`start` tenths, `D` on an axis with `axis`.
 */
export function stops(seed: number, n: number, start: number, axis: boolean) {
  let x = seed;
  const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const I = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const f = (v: number) => String(Math.round(v) / 10);
  const out: { d: string; r: number; D: [number, number] }[] = [];
  for (let i = 0; i < n; i++) {
    const q = I(2, 12);
    const p = I(1, q - 1);
    let dx = I(-6, 6);
    let dy = I(-6, 6);
    if (axis) {
      if (rnd() < 0.5) dx = 0;
      else dy = 0;
    }
    if (dx === 0 && dy === 0) dx = 1;
    const a = p * p;
    const b = -p * (q - p);
    const c = (q - p) * (q - p);
    const x0 = I(-start, start);
    const y0 = I(-start, start);
    const P = [0, a, a + b, a + b + c].flatMap((k) => [
      x0 + k * dx,
      y0 + k * dy,
    ]);
    const F = P.map(f);
    out.push({
      d: `M${F[0]} ${F[1]} C${F[2]} ${F[3]} ${F[4]} ${F[5]} ${F[6]} ${F[7]}`,
      r: p / q,
      D: [dx, dy],
    });
  }
  return out;
}

/** Points on a line, one decimal within ±400, `k` of them, the steps whole multiples of the first. */
export function collinear(seed: number, n: number, k: number) {
  let x = seed;
  const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const r1 = () => Math.round((rnd() * 800 - 400) * 10) / 10;
  const out: [number, number][][] = [];
  for (let i = 0; i < n; i++) {
    const p0: [number, number] = [r1(), r1()];
    const p1: [number, number] = [r1(), r1()];
    if (p0[0] === p1[0] && p0[1] === p1[1]) continue;
    const pts = [p0, p1];
    for (let j = 2; j < k; j++) {
      pts.push([p0[0] + j * (p1[0] - p0[0]), p0[1] + j * (p1[1] - p0[1])]);
    }
    out.push(pts);
  }
  return out;
}
