import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import {
  countries,
  countryCodes,
  madeUpSheet,
  MAX_FINALISTS,
} from '../shared/contest.ts';

const country = (label: string) =>
  gdd.select(countryCodes, { label, labels: countries });

const sheet = madeUpSheet();

const graphic = defineGraphic({
  id: 'scoreboard',
  name: 'Scoreboard',
  description:
    'The results board, with a window for the spokesperson or the green room. The data is the result sheet and how far the reveal has come: raise Reveal by one for each step.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    reveal: gdd.integer({
      label: 'Reveal',
      description:
        'Steps revealed, 0 for none. Each jury takes three: its 1 to 10 points, its 12, then added up. Then each finalist from the bottom takes two: its televote, then added up. After the last step the top of the board has won.',
      default: 0,
      minimum: 0,
      maximum: 999,
      order: 1,
    }),
    entries: gdd.list(gdd.object({ country: country('Country') }), {
      label: 'Finalists',
      description: 'In running order.',
      minItems: 2,
      maxItems: MAX_FINALISTS,
      default: sheet.entries,
      order: 2,
    }),
    juries: gdd.list(
      gdd.object({
        from: country('Jury of'),
        p12: country('12 points'),
        p10: country('10 points'),
        p8: country('8 points'),
        p7: country('7 points'),
        p6: country('6 points'),
        p5: country('5 points'),
        p4: country('4 points'),
        p3: country('3 points'),
        p2: country('2 points'),
        p1: country('1 point'),
      }),
      {
        label: 'Juries',
        description:
          'In the order they are called. Ten finalists each, not their own country.',
        maxItems: Object.keys(countries).length,
        default: sheet.juries,
        order: 3,
      }
    ),
    televote: gdd.list(
      gdd.object({
        country: country('Country'),
        points: gdd.integer({ label: 'Points', minimum: 0, maximum: 999 }),
      }),
      {
        label: 'Televote',
        description: "The public's points per finalist.",
        maxItems: MAX_FINALISTS,
        default: sheet.televote,
        order: 4,
      }
    ),
  }),
  actionDurations: [
    { type: 'playAction', duration: 1300 },
    { type: 'stopAction', duration: 500 },
    // Points coming up, or added up and the rows moving.
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
