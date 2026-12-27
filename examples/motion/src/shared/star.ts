/** A star of `n` points round (cx, cy), from radius `outer` to `inner`. */
export function star(
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  n: number
): string {
  const points: string[] = [];
  for (let k = 0; k < n * 2; k++) {
    const r = k % 2 === 0 ? outer : inner;
    const a = ((-90 + (k * 180) / n) * Math.PI) / 180;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    points.push(`${k === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `${points.join(' ')} Z`;
}
