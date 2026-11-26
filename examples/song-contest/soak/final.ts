import { minutes, seconds, seeded, soakUntil } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import {
  countries,
  madeUpSheet,
  standings,
  type Country,
} from '../src/shared/contest.ts';

/**
 * A final as it airs, shared by the song-contest soak scenarios, so their
 * actions line up: one show is 3 hours, and a longer run (`SOAK_MINUTES`)
 * airs it again and again. Seeded, so every run has the same times.
 *
 * - 0:01 the running order, held 30-60 s.
 * - 0:03 "Start voting now": the lines open with the first song.
 * - From 0:04 the 26 acts: a postcard of 30-50 s, then the song,
 *   165-185 s. The act's caption is set during the postcard, taken as the
 *   song starts and out when it ends. After the 13th act the running order
 *   again.
 * - After the last song: the running order as a recap (60 s), "Start
 *   voting now" again 2 min later, "Last chance to vote" at 12 min,
 *   "Voting has closed" at 15 min, each held 10 s. An interval to 25 min.
 * - Then the juries, about a minute each (`revealTimes`), with the twelve
 *   points of each, and the televote, faster.
 */

export const sheet = madeUpSheet();
export const until = soakUntil(minutes(180));
export const SHOW = minutes(180);

/** The steps of one reveal: three per jury, two per finalist. */
export const revealSteps = standings(sheet, 0).steps;

/** A whole number of ms between `a` and `b`. */
const between = (random: () => number, a: number, b: number) =>
  Math.round(a + random() * (b - a));

/**
 * When each step of a reveal comes, in ms from its first step, at the pace
 * of a final: per jury its 1 to 10 points, its 12 points 15-25 s later,
 * added up 10-20 s after that, and the next jury 15-25 s on, so about a
 * minute a jury; per finalist its televote, added up 5-8 s later, and the
 * next 6-10 s on.
 */
export function revealTimes(random: () => number): number[] {
  const times: number[] = [];
  let at = 0;
  for (let j = 0; j < sheet.juries.length; j++) {
    times.push(at);
    at += between(random, seconds(15), seconds(25));
    times.push(at);
    at += between(random, seconds(10), seconds(20));
    times.push(at);
    at += between(random, seconds(15), seconds(25));
  }
  for (let f = 0; f < sheet.entries.length; f++) {
    times.push(at);
    at += between(random, seconds(5), seconds(8));
    times.push(at);
    at += between(random, seconds(6), seconds(10));
  }
  if (times.length !== revealSteps) throw new Error('Reveal steps miscounted');
  return times;
}

export interface Show {
  start: number;
  /** Takes of the running order: [in, out]. */
  runningOrder: [number, number][];
  /** Per act: its data set off air, taken, out. */
  acts: {
    number: number;
    country: Country;
    set: number;
    take: number;
    out: number;
  }[];
  /** Voting messages: taken, out. */
  voting: {
    message: 'open' | 'closing' | 'closed';
    take: number;
    out: number;
  }[];
  /** Per jury: when its 1 to 10 points come, its 12, and they are added up. */
  juries: {
    from: Country;
    to: Country;
    points: number;
    twelve: number;
    added: number;
  }[];
}

/** The shows of the run, one every 3 hours, while one starts before `until`. */
export function shows(): Show[] {
  const random = seeded(7);
  const list: Show[] = [];
  for (let start = 0; start < until; start += SHOW) {
    const show: Show = {
      start,
      runningOrder: [],
      acts: [],
      voting: [],
      juries: [],
    };
    const runningOrder = (at: number, hold: number) => {
      show.runningOrder.push([at, at + hold]);
      return at + hold;
    };
    const voting = (message: Show['voting'][number]['message'], at: number) =>
      show.voting.push({ message, take: at, out: at + seconds(10) });

    runningOrder(start + minutes(1), between(random, seconds(30), seconds(60)));
    voting('open', start + minutes(3));
    let at = start + minutes(4);
    sheet.entries.forEach(({ country }, i) => {
      const postcard = between(random, seconds(30), seconds(50));
      const song = between(random, seconds(165), seconds(185));
      const take = at + postcard;
      show.acts.push({
        number: i + 1,
        country,
        set: at + seconds(2),
        take,
        out: take + song,
      });
      at = take + song;
      if (i === 12) {
        at = runningOrder(
          at + seconds(5),
          between(random, seconds(30), seconds(45))
        );
      }
      at += seconds(2);
    });
    const lastSong = at;
    runningOrder(lastSong + seconds(10), seconds(60));
    voting('open', lastSong + minutes(2));
    voting('closing', lastSong + minutes(12));
    voting('closed', lastSong + minutes(15));

    const reveal = revealTimes(random);
    const juries = lastSong + minutes(25);
    sheet.juries.forEach((vote, j) => {
      show.juries.push({
        from: vote.from,
        to: vote.p12,
        points: juries + reveal[j * 3]!,
        twelve: juries + reveal[j * 3 + 1]!,
        added: juries + reveal[j * 3 + 2]!,
      });
    });
    const end = juries + reveal.at(-1)!;
    if (end > start + SHOW - minutes(5)) throw new Error('The show runs over');
    list.push(show);
  }
  return list;
}

/** The made-up credits of a finalist's act. */
export const credits = (country: Country) => ({
  artist: `The ${countries[country]} Singers`,
  song: `A Song for ${countries[country]}`,
});

/** The actions in time order, those before `until` only. */
export const inOrder = (actions: TimedAction[]) =>
  actions.filter(([at]) => at < until).sort((a, b) => a[0] - b[0]);
