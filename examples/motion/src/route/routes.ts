/**
 * The routes the card can show, in the map's coordinates (640 by 360). One
 * subpath each: `motionPath()` follows one, and the pins sit at its ends.
 */
export const routes = {
  coast: {
    name: 'Coast road',
    km: 84.6,
    d: 'M40 300 C120 250 140 180 220 190 S330 270 400 200 S500 70 600 60',
  },
  mountain: {
    name: 'Over the mountain',
    km: 132.4,
    d: 'M50 80 C110 60 130 160 190 150 S260 40 320 90 S380 300 450 270 S560 150 600 300',
  },
  city: {
    name: 'Across town',
    km: 18.2,
    d: 'M60 320 L60 220 Q60 200 80 200 L240 200 Q260 200 260 180 L260 80 Q260 60 280 60 L460 60 Q480 60 480 80 L480 260 Q480 280 500 280 L590 280',
  },
} as const;

export type RouteId = keyof typeof routes;
export const routeIds = Object.keys(routes) as RouteId[];
