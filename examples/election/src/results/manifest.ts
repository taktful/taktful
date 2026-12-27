import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { partyFields } from '../shared/fields.ts';
import { MAX_PARTIES, parties } from '../shared/parties.ts';

const share = (label: string, order: number) =>
  gdd.number({
    label,
    description: 'In percent.',
    minimum: 0,
    maximum: 100,
    order,
  });

const graphic = defineGraphic({
  id: 'results',
  name: 'Results',
  description:
    "Each party's share of the vote as a bar along the bottom of the screen. Step 0 is the shares; step 1 adds the change from the last election, a line where each party was and the points won or lost. A new count grows the bars in place.",
  version: '1',
  // Step 0: the shares. Step 1: the shares and the change.
  stepCount: 2,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({
      label: 'Title',
      default: 'Share of the vote',
      maxLength: 30,
      order: 1,
    }),
    subtitle: gdd.singleLine({
      label: 'Subtitle',
      default: 'Projection at 23:40',
      maxLength: 50,
      order: 2,
    }),
    axis: gdd.integer({
      label: 'Axis',
      description: 'The share at the top of the chart, in percent.',
      default: 40,
      minimum: 10,
      maximum: 100,
      multipleOf: 10,
      order: 4,
      hidden: true,
    }),
    parties: gdd.list(
      gdd.object({
        ...partyFields,
        share: share('Share', 4),
        previous: share('Last election', 5),
      }),
      {
        label: 'Parties',
        description: 'In the order the bars stand, from the left.',
        minItems: 1,
        maxItems: MAX_PARTIES,
        default: parties.map(({ short, name, color, share, previous }) => ({
          short,
          name,
          color,
          share,
          previous,
        })),
        order: 3,
      }
    ),
  }),
  actionDurations: [
    {
      type: 'playAction',
      duration: 1650,
      // Into step 0 from the start. Step 1 takes 950 ms from step 0 and
      // longer straight from the start: -1, unknown.
      steps: [
        { step: 0, duration: 1650 },
        { step: 1, duration: -1 },
      ],
    },
    { type: 'stopAction', duration: 500 },
    // From a fade of the subtitle to every bar growing.
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
