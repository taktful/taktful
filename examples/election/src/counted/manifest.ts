import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'counted',
  name: 'Votes counted',
  description:
    'A tag in the top-right corner: how much of the vote is counted, with a bar, and a live light that pulses while the count goes on. At 100% the light stops and the tag says the count is final. A new count fills the bar in place.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    counted: gdd.number({
      label: 'Counted',
      description: 'In percent.',
      default: 62.4,
      minimum: 0,
      maximum: 100,
      order: 1,
    }),
    label: gdd.singleLine({
      label: 'Label',
      default: 'Votes counted',
      maxLength: 24,
      order: 2,
    }),
    time: gdd.singleLine({
      label: 'As of',
      description: 'The time of the count, as shown. Empty for none.',
      default: '23:41',
      maxLength: 8,
      order: 3,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 900 },
    { type: 'stopAction', duration: 400 },
    // A new count, a new label, or both.
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
