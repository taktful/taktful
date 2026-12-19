/**
 * Where each seat of a half-circle chamber goes, as a pure function of the
 * number of seats, so a render draws the same chamber for the same data.
 */

export interface Seat {
  x: number;
  y: number;
  /** From π on the left to 0 on the right. */
  angle: number;
}

export interface Chamber {
  seats: Seat[];
  /** The radius of each seat's dot. */
  dot: number;
  /** The inner and outer radius of the rows. */
  inner: number;
  outer: number;
}

/** The share of the outer radius left empty in the middle. */
const HOLLOW = 0.42;

/**
 * `total` seats in rows on half-circles around (0, 0), up to `outer` from
 * it, y up as negative. Each row has seats in proportion to its length, so
 * the dots are spaced alike in every row. The seats are sorted from left to
 * right by their angle, so a party given the next n seats fills a wedge.
 */
export function hemicycle(total: number, outer: number): Chamber {
  const inner = outer * HOLLOW;
  const rows = Math.max(1, Math.min(14, Math.round(Math.sqrt(total) * 0.62)));
  const radii = Array.from({ length: rows }, (_, i) =>
    rows === 1
      ? (inner + outer) / 2
      : inner + ((outer - inner) * i) / (rows - 1)
  );
  const length = radii.reduce((sum, r) => sum + r, 0);
  const counts = radii.map((r) =>
    Math.max(1, Math.round((total * r) / length))
  );
  // Rounding can leave a few seats over or short: the outer rows, which
  // have the most room, take or give them.
  let left = total - counts.reduce((sum, n) => sum + n, 0);
  for (let i = rows - 1; left !== 0; i = (i - 1 + rows) % rows) {
    const step = Math.sign(left);
    if (counts[i]! + step >= 1) {
      counts[i]! += step;
      left -= step;
    }
  }

  const seats: (Seat & { r: number })[] = [];
  for (const [i, r] of radii.entries()) {
    const n = counts[i]!;
    for (let j = 0; j < n; j++) {
      const angle = n === 1 ? Math.PI / 2 : Math.PI * (1 - j / (n - 1));
      seats.push({
        x: r * Math.cos(angle),
        y: -r * Math.sin(angle),
        angle,
        r,
      });
    }
  }
  seats.sort((a, b) => b.angle - a.angle || a.r - b.r);

  const rowGap = rows === 1 ? outer - inner : (outer - inner) / (rows - 1);
  const arcGap = (Math.PI * length) / total;
  return {
    seats: seats.map(({ x, y, angle }) => ({ x, y, angle })),
    dot: Math.min(rowGap, arcGap) * 0.42,
    inner,
    outer,
  };
}
