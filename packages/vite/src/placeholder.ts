import { PLACEHOLDER_MAX, PLACEHOLDER_PATH } from './dev-paths.ts';

/**
 * The size a placeholder path asks for, `<PLACEHOLDER_PATH><w>x<h>.svg`;
 * undefined for any other path, or a width or height of 0, more than
 * PLACEHOLDER_MAX, or written with a leading zero.
 */
export function placeholderSize(
  path: string
): { width: number; height: number } | undefined {
  if (!path.startsWith(PLACEHOLDER_PATH)) return undefined;
  const match = /^([1-9]\d{0,4})x([1-9]\d{0,4})\.svg$/.exec(
    path.slice(PLACEHOLDER_PATH.length)
  );
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width > PLACEHOLDER_MAX || height > PLACEHOLDER_MAX) return undefined;
  return { width, height };
}

/** A number for SVG, with at most two decimals. */
const n = (value: number) => String(Math.round(value * 100) / 100);

/**
 * A placeholder picture of the given size, drawn so a crop, a scale or a
 * position is easy to see: a border at the edge, a grid at every tenth of
 * each side, both diagonals, a circle in the middle (an ellipse once the
 * picture is stretched), the size written in the middle, and each corner a
 * colour of its own, labelled. It stretches as a raster picture does
 * (`preserveAspectRatio="none"`): an SVG's default keeps its aspect and
 * letterboxes in an `<img>` of another, which would hide a stretch.
 */
export function placeholderSvg(width: number, height: number): string {
  const short = Math.min(width, height);
  // At least 1 and 2 pixels, while the picture is big enough for that.
  const stroke = Math.max(Math.min(1, short / 8), short / 270);
  const border = Math.max(Math.min(2, short / 4), short / 90);
  const corner = short / 6;
  const label = corner / 3;
  const text = short / 9;

  const grid: string[] = [];
  for (let i = 1; i < 10; i++) {
    const x = n((width * i) / 10);
    const y = n((height * i) / 10);
    grid.push(`M${x} 0V${height}`, `M0 ${y}H${width}`);
  }
  const corners = [
    { name: 'TL', x: 0, y: 0, fill: '#e8473f' },
    { name: 'TR', x: width - corner, y: 0, fill: '#2f8fe8' },
    { name: 'BL', x: 0, y: height - corner, fill: '#f2b51d' },
    { name: 'BR', x: width - corner, y: height - corner, fill: '#3fbf6a' },
  ];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
<rect width="${width}" height="${height}" fill="#5a6270"/>
<path d="${grid.join('')}" stroke="#7d8594" stroke-width="${n(stroke)}" fill="none"/>
<path d="M0 0L${width} ${height}M${width} 0L0 ${height}" stroke="#9aa2b0" stroke-width="${n(stroke)}" fill="none"/>
<circle cx="${n(width / 2)}" cy="${n(height / 2)}" r="${n(short / 4)}" stroke="#d6dae1" stroke-width="${n(stroke * 2)}" fill="none"/>
${corners
  .map(
    (c) =>
      `<rect x="${n(c.x)}" y="${n(c.y)}" width="${n(corner)}" height="${n(corner)}" fill="${c.fill}"/>` +
      `<text x="${n(c.x + corner / 2)}" y="${n(c.y + corner / 2)}" font-size="${n(label)}">${c.name}</text>`
  )
  .join('\n')}
<text x="${n(width / 2)}" y="${n(height / 2)}" font-size="${n(text)}" stroke="#5a6270" stroke-width="${n(text / 8)}" paint-order="stroke">${width}×${height}</text>
<rect x="${n(border / 2)}" y="${n(border / 2)}" width="${n(width - border)}" height="${n(height - border)}" stroke="#ffffff" stroke-width="${n(border)}" fill="none"/>
<style>text{font-family:system-ui,sans-serif;font-weight:700;fill:#fff;text-anchor:middle;dominant-baseline:central}</style>
</svg>
`;
}
