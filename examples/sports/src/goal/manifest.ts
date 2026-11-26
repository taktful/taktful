import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'goal',
  name: 'Goal',
  description:
    'A goal, bottom left: the headline letter by letter, then the scorer and the minute.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    headline: gdd.singleLine({
      label: 'Headline',
      default: 'GOAL',
      minLength: 1,
      maxLength: 12,
      order: 1,
    }),
    scorer: gdd.singleLine({
      label: 'Scorer',
      default: 'A. Player',
      minLength: 1,
      maxLength: 32,
      order: 2,
    }),
    minute: gdd.integer({
      label: 'Minute',
      default: 23,
      minimum: 1,
      maximum: 130,
      order: 3,
    }),
    teamColor: gdd.colorRRGGBB({
      label: 'Team colour',
      default: '#e5383b',
      order: 4,
    }),
  }),
  // The headline's letters start over 180 ms whatever their number, so
  // the lengths do not depend on the data.
  actionDurations: [
    { type: 'playAction', duration: 800 },
    { type: 'stopAction', duration: 300 },
    { type: 'updateAction', duration: 630 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
