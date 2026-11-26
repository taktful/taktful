/**
 * The contest: who takes part, the final's running order, a result sheet,
 * and the standings at each step of the reveal. No DOM and no assets, so
 * the manifests can use it in Node.
 */

/** Every country that votes. The finalists perform as well. */
export const countries = {
  no: 'Norway',
  es: 'Spain',
  ee: 'Estonia',
  it: 'Italy',
  pt: 'Portugal',
  ua: 'Ukraine',
  is: 'Iceland',
  gr: 'Greece',
  ie: 'Ireland',
  nl: 'Netherlands',
  lt: 'Lithuania',
  fr: 'France',
  am: 'Armenia',
  se: 'Sweden',
  hr: 'Croatia',
  au: 'Australia',
  de: 'Germany',
  fi: 'Finland',
  pl: 'Poland',
  ch: 'Switzerland',
  lv: 'Latvia',
  be: 'Belgium',
  dk: 'Denmark',
  at: 'Austria',
  gb: 'United Kingdom',
  si: 'Slovenia',
  cz: 'Czechia',
  cy: 'Cyprus',
  mt: 'Malta',
  rs: 'Serbia',
  al: 'Albania',
  md: 'Moldova',
  ge: 'Georgia',
  az: 'Azerbaijan',
  lu: 'Luxembourg',
  sm: 'San Marino',
  me: 'Montenegro',
} as const;

export type Country = keyof typeof countries;

export const countryCodes = Object.keys(countries) as Country[];

/** The final's running order: the first 26 countries above. */
export const runningOrder: Country[] = countryCodes.slice(0, 26);

/** The most finalists the boards have room for. */
export const MAX_FINALISTS = 26;

/** What a jury gives, highest first: 12, 10, then 8 down to 1. */
export const juryPoints = [12, 10, 8, 7, 6, 5, 4, 3, 2, 1] as const;
export type JuryPoints = (typeof juryPoints)[number];

/** A jury's points: `p12` is the country given 12 points. */
export type JuryVote = { from: Country } & {
  [P in JuryPoints as `p${P}`]: Country;
};

export interface Sheet {
  /** The finalists, in running order. */
  entries: { country: Country }[];
  /** In the order they are called. */
  juries: JuryVote[];
  /** The public's points per finalist; a finalist left out has none. */
  televote: { country: Country; points: number }[];
}

/** A number from a seed, the same on every run (mulberry32). */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A made-up result: each finalist has a strength, and each jury and each
 * country's public ranks the finalists by it with some noise of its own.
 * The public of the 37 countries and the rest of the world give 12, 10, 8
 * down to 1 each, as a jury does.
 */
export function madeUpSheet(seed = 2026): Sheet {
  const random = seeded(seed);
  const strength = new Map(runningOrder.map((c) => [c, random()]));
  const ranking = (from: Country | undefined, noise: number) =>
    runningOrder
      .filter((c) => c !== from)
      .map((c) => ({ c, score: strength.get(c)! + noise * random() }))
      .sort((a, b) => b.score - a.score)
      .map(({ c }) => c);

  const juries = countryCodes.map((from) => {
    const top = ranking(from, 1.2);
    const vote = { from } as JuryVote;
    juryPoints.forEach((points, i) => (vote[`p${points}`] = top[i]!));
    return vote;
  });

  const televote = new Map(runningOrder.map((c) => [c, 0]));
  for (const from of [...countryCodes, undefined]) {
    const top = ranking(from, 2);
    juryPoints.forEach((points, i) =>
      televote.set(top[i]!, televote.get(top[i]!)! + points)
    );
  }

  return {
    entries: runningOrder.map((country) => ({ country })),
    juries,
    televote: [...televote].map(([country, points]) => ({ country, points })),
  };
}

/** The reasons a sheet cannot be shown, or none. */
export function sheetProblem({ entries, juries, televote }: Sheet) {
  const finalists = new Set(entries.map((e) => e.country));
  if (finalists.size !== entries.length) return 'A finalist is listed twice';
  const callers = new Set<Country>();
  for (const vote of juries) {
    const from = countries[vote.from];
    if (callers.has(vote.from)) return `The jury of ${from} is listed twice`;
    callers.add(vote.from);
    const given = juryPoints.map((p) => vote[`p${p}`]);
    if (new Set(given).size !== given.length)
      return `The jury of ${from} gives one country points twice`;
    if (given.includes(vote.from))
      return `The jury of ${from} gives its own country points`;
    const outside = given.find((c) => !finalists.has(c));
    if (outside)
      return `The jury of ${from} gives points to ${countries[outside]}, not in the final`;
  }
  const voted = new Set<Country>();
  for (const { country } of televote) {
    if (!finalists.has(country))
      return `The televote gives points to ${countries[country]}, not in the final`;
    if (voted.has(country))
      return `The televote lists ${countries[country]} twice`;
    voted.add(country);
  }
  return undefined;
}

export interface Row {
  country: Country;
  /** Index in the running order. */
  index: number;
  /** Place on the board, 0 at the top. */
  place: number;
  /** Points added up so far. */
  total: number;
  /** Points shown next to the total and not added yet. */
  pending?: number;
  /** Its televote points are being given now. */
  current: boolean;
  /** Its televote points are in. */
  done: boolean;
  winner: boolean;
}

export interface Standings {
  /** In running order. */
  rows: Row[];
  /** Under the window: who is giving points. */
  caption: string;
  detail: string;
  /** The steps of the reveal: three per jury, two per finalist. */
  steps: number;
}

/** 1st, 2nd, 3rd, 4th, … 11th, 12th, 13th, 21st. */
export const ordinal = (n: number) => {
  const tens = n % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? 'th'
      : (({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ??
        'th');
  return `${n}${suffix}`;
};

/**
 * The board after `reveal` steps of the sheet. Each jury takes three: its 1
 * to 10 points beside the totals, its 12 too, then added up. Then each
 * finalist's televote takes two, from the bottom of the board after the
 * juries to the top: the points beside the total, then added up. After the
 * last step the top of the board has won. The board is in order of points,
 * a tie in running order.
 */
export function standings(sheet: Sheet, reveal: number): Standings {
  const order = sheet.entries.map((e) => e.country);
  const juries = sheet.juries;
  const totals = new Map(order.map((c) => [c, 0]));
  const pending = new Map<Country, number>();
  const add = (country: Country, points: number) =>
    totals.set(country, totals.get(country)! + points);
  const board = () =>
    order
      .map((country, index) => ({ country, index }))
      .sort(
        (a, b) =>
          totals.get(b.country)! - totals.get(a.country)! || a.index - b.index
      )
      .map(({ country }) => country);

  const juryStepCount = juries.length * 3;
  const steps = juryStepCount + order.length * 2;
  const step = Math.max(0, Math.min(Math.trunc(reveal), steps));

  // The juries.
  const juryStep = Math.min(step, juryStepCount);
  const added = Math.floor(juryStep / 3);
  for (const vote of juries.slice(0, added)) {
    for (const p of juryPoints) add(vote[`p${p}`], p);
  }
  const shown = juryStep % 3;
  if (shown > 0) {
    const vote = juries[added]!;
    for (const p of juryPoints) {
      if (p < 12 || shown === 2) pending.set(vote[`p${p}`], p);
    }
  }
  const caller = juries[shown > 0 ? added : added - 1];
  let caption = caller ? countries[caller.from] : 'The juries';
  let detail = caller
    ? `${ordinal(juries.indexOf(caller) + 1)} of ${juries.length} countries`
    : `${juries.length} countries vote`;

  // The televote, from the bottom of the board after the juries.
  const done = new Set<Country>();
  let current: Country | undefined;
  const televoteStep = step - juryStepCount;
  if (televoteStep > 0) {
    const fromBottom = board().reverse();
    const points = new Map(
      sheet.televote.map(({ country, points }) => [country, points])
    );
    const given = Math.floor(televoteStep / 2);
    for (const country of fromBottom.slice(0, given)) {
      add(country, points.get(country) ?? 0);
      done.add(country);
    }
    if (televoteStep % 2 === 1) {
      current = fromBottom[given]!;
      pending.set(current, points.get(current) ?? 0);
    }
    caption = 'Televote';
    detail = `${ordinal(given + (current ? 1 : 0))} of ${order.length} countries`;
  }

  const places = new Map(board().map((c, place) => [c, place]));
  const won = step === steps && order.length > 0;
  if (won) {
    caption = countries[board()[0]!];
    detail = 'Winner';
  }
  return {
    rows: order.map((country, index) => ({
      country,
      index,
      place: places.get(country)!,
      total: totals.get(country)!,
      pending: pending.get(country),
      current: country === current,
      done: done.has(country),
      winner: won && places.get(country) === 0,
    })),
    caption,
    detail,
    steps,
  };
}
