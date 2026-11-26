import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'poll-result',
  name: 'Poll result',
  description:
    'The result of a poll, with a bar per alternative, in the top-left corner. A new tally for the same poll moves the bars.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    question: gdd.singleLine({
      label: 'Question',
      default: 'Who wins tonight?',
      maxLength: 120,
      order: 1,
    }),
    alternatives: gdd.list(
      gdd.object({
        text: gdd.string({ label: 'Alternative', maxLength: 80 }),
        percentage: gdd.number({
          label: 'Share (%)',
          minimum: 0,
          maximum: 100,
        }),
      }),
      {
        label: 'Alternatives',
        description: 'Each with its share of the votes, 0 to 100.',
        minItems: 1,
        maxItems: 6,
        default: [
          { text: 'Anna', percentage: 58.16 },
          { text: 'Ben', percentage: 31.02 },
          { text: 'Chloe', percentage: 10.81 },
        ],
        order: 2,
      }
    ),
    label: gdd.singleLine({
      label: 'Label',
      default: 'Poll result',
      maxLength: 40,
      order: 3,
      hidden: true,
    }),
    below: gdd.boolean({
      label: 'Below the poll tag',
      description: "In the slot under the opened tag's, so both fit on air.",
      default: true,
      order: 4,
      hidden: true,
    }),
  }),
  actionDurations: [
    // Depend on the number of alternatives.
    { type: 'playAction', duration: -1 },
    { type: 'stopAction', duration: 550 },
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
