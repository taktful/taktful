import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'quiz',
  name: 'Quiz',
  description:
    'A question in three steps: the question and its alternatives, the correct answer, then how the viewers voted.',
  version: '1',
  // 0: the question. 1: the correct answer. 2: the viewers' votes.
  stepCount: 3,
  supportsRealTime: true,
  supportsNonRealTime: false,
  schema: gdd.object({
    question: gdd.multiLine({
      label: 'Question',
      default: 'Which planet has the most moons?',
      maxLength: 120,
      order: 1,
    }),
    alternatives: gdd.list(
      gdd.object({
        text: gdd.string({ label: 'Alternative', maxLength: 40 }),
        percentage: gdd.number({
          label: 'Votes (%)',
          minimum: 0,
          maximum: 100,
        }),
      }),
      {
        label: 'Alternatives',
        description: 'Two to four, each with its share of the votes.',
        minItems: 2,
        maxItems: 4,
        default: [
          { text: 'Jupiter', percentage: 46 },
          { text: 'Saturn', percentage: 31 },
          { text: 'Uranus', percentage: 15 },
          { text: 'Neptune', percentage: 8 },
        ],
        order: 2,
      }
    ),
    correct: gdd.select([1, 2, 3, 4], {
      label: 'Correct answer',
      labels: { 1: 'A', 2: 'B', 3: 'C', 4: 'D' },
      default: 2,
      order: 3,
    }),
  }),
  actionDurations: [
    {
      type: 'playAction',
      duration: 500,
      // Each step takes the same time from a first play and from either
      // other step, forward or back (see setup.ts): 500 ms, and 800 for
      // step 2, where the bars grow and the figures fade in (with every
      // share at 0 no bar moves, but the figures still take 800).
      steps: [
        { step: 0, duration: 500 },
        { step: 1, duration: 500 },
        { step: 2, duration: 800 },
      ],
    },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
