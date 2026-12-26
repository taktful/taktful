/**
 * The shapes of the morph matching tests (§5.12, step 6a), drawn on a 200 px
 * artboard. All are closed; all but `crescent` have an area.
 */
export const SH: Readonly<Record<string, string>> = {
  circle: 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z',
  circleLeft: 'M20 100 A80 80 0 1 1 180 100 A80 80 0 1 1 20 100 Z',
  circle45:
    'M43.4315 43.4315 A80 80 0 0 1 156.5685 156.5685 A80 80 0 0 1 43.4315 43.4315 Z',
  star: 'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z',
  square: 'M30 30 H170 V170 H30 Z',
  drop: 'M100 10 C100 10 170 100 170 130 A70 70 0 0 1 30 130 C30 100 100 10 100 10 Z',
  wide: 'M10 75 H190 V125 H10 Z',
  tall: 'M60 10 H140 V190 H60 Z',
  panel: 'M10 50 H190 V150 H10 Z',
  rounded:
    'M50 30 H150 A20 20 0 0 1 170 50 V150 A20 20 0 0 1 150 170 H50 A20 20 0 0 1 30 150 V50 A20 20 0 0 1 50 30 Z',
  triangle: 'M100 20 L180 170 L20 170 Z',
  play: 'M40 20 L180 100 L40 180 Z',
  hexagon: 'M100 20 L169.28 60 L169.28 140 L100 180 L30.72 140 L30.72 60 Z',
  heart:
    'M100 60 C100 20 20 20 20 80 C20 130 100 180 100 180 C100 180 180 130 180 80 C180 20 100 20 100 60 Z',
  arrow: 'M10 80 H110 V40 L190 100 L110 160 V120 H10 Z',
  plus: 'M80 20 H120 V80 H180 V120 H120 V180 H80 V120 H20 V80 H80 Z',
  crescent: 'M130 20 A80 80 0 1 0 130 180 A65 65 0 1 1 130 20 Z',
  notch: 'M30 30 H90 V120 H110 V30 H170 V170 H30 Z',
  ell: 'M30 30 H80 V120 H170 V170 H30 Z',
  ellipse: 'M10 100 A90 40 0 0 1 190 100 A90 40 0 0 1 10 100 Z',
  moon: 'M120 20 A80 80 0 1 0 170 140 A65 65 0 1 1 120 20 Z',

  diamond: 'M100 20 L180 100 L100 180 L20 100 Z',
  circle1: 'M120 20 A50 50 0 1 1 119.9 20 Z',
  tri2: 'M20 20 L180 170 L20 170 Z',
  pent: 'M100 15 L181 74 L150 169 L50 169 L19 74 Z',
  pent2: 'M110 20 L175 85 L140 175 L45 160 L25 70 Z',
  spike: 'M30 60 H90 L100 5 L110 60 H170 V170 H30 Z',
  fatstar:
    'M100 10 L135 60 L190 75 L150 120 L155 185 L100 160 L45 185 L50 120 L10 75 L65 60 Z',
  wideF: 'M10 70 H190 V130 H10 Z',
  tallF: 'M70 10 H130 V190 H70 Z',
  ellF: 'M30 30 H90 V130 H170 V170 H30 Z',
  ellipseTop: 'M100 60 A90 40 0 0 1 100 140 A90 40 0 0 1 100 60 Z',
  // The same outlines from another start, or with redundant vertices.
  starFromNotch:
    'M120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 L100 10 Z',
  squareFromMiddle: 'M100 30 H170 V170 H30 V30 Z',
  squareRedundant: 'M30 30 H31 H32 H33 H170 V170 H30 Z',
  squareTop: 'M100 20 H180 V180 H20 V20 Z',
};
/** The pairs of the docs demos. */
export const DEMO: readonly (readonly [string, string])[] = [
  ['circle', 'star'],
  ['circle', 'square'],
  ['square', 'star'],
  ['star', 'drop'],
  ['drop', 'circle'],
];

export const names = Object.keys(SH).filter((n) => n !== 'crescent');

/** Every ordered pair of two shapes with an area: 1,190. */
export const pairs: readonly (readonly [string, string])[] = names.flatMap(
  (a) => names.filter((b) => b !== a).map((b) => [a, b] as const)
);
