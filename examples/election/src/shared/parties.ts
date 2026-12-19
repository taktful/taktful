/**
 * The parties of a made-up parliament, and the sums the graphics make of
 * them. No DOM and no assets, so the manifests can use it in Node, and no
 * schema helpers, so the graphics can use it without bundling them.
 */

export interface PartyDefaults {
  short: string;
  name: string;
  color: string;
  /** Seats won. */
  seats: number;
  /** Share of the vote, in percent. */
  share: number;
  /** Share of the vote at the last election, in percent. */
  previous: number;
}

/** From left to right in the chamber. Seats add up to 169. */
export const parties: PartyDefaults[] = [
  {
    short: 'SF',
    name: 'Social Front',
    color: '#ef3e4a',
    seats: 48,
    share: 27.8,
    previous: 24.3,
  },
  {
    short: 'GW',
    name: 'Green Wave',
    color: '#1fb57a',
    seats: 14,
    share: 8.4,
    previous: 7.1,
  },
  {
    short: 'LF',
    name: 'Liberal Forum',
    color: '#f5a524',
    seats: 11,
    share: 6.6,
    previous: 9.2,
  },
  {
    short: 'RL',
    name: 'Rural League',
    color: '#9b7bf7',
    seats: 22,
    share: 12.9,
    previous: 14.8,
  },
  {
    short: 'MU',
    name: 'Moderate Union',
    color: '#3a7bf6',
    seats: 45,
    share: 25.9,
    previous: 27.5,
  },
  {
    short: 'NB',
    name: 'Northern Bloc',
    color: '#17bfd3',
    seats: 29,
    share: 16.1,
    previous: 13.4,
  },
];

/** The most parties the graphics have room for. */
export const MAX_PARTIES = 8;

/** The chamber's seats, unless the data says otherwise. */
export const DEFAULT_SEATS = 169;

/** Seats needed for a majority of `total`. */
export const majorityOf = (total: number) => Math.floor(total / 2) + 1;

/** `27.8` as `27.8%`, always with one decimal. */
export const percent = (value: number) => `${value.toFixed(1)}%`;

/** A change in percentage points: `+3.5`, `−1.6` (a minus sign), `0.0`. */
export const signed = (value: number) => {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return '0.0';
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)}`;
};
