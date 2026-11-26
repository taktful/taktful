import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'countdown',
  name: 'Countdown',
  description:
    'Time to kick-off: a clock that counts down from the moment it is played, drawn on a canvas from a model tempo animates.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    duration: gdd.durationMs({
      label: 'Duration',
      description: 'Counted from the play. A new duration restarts the count.',
      default: 60_000,
      minimum: 1000,
      order: 1,
    }),
    label: gdd.singleLine({
      label: 'Label',
      default: 'Kick-off in',
      maxLength: 20,
      order: 2,
    }),
    color: gdd.colorRRGGBB({
      label: 'Colour',
      default: '#8f3fea',
      order: 3,
      hidden: true,
    }),
    warning: gdd.durationMs({
      label: 'Warn from',
      description: 'The ring turns red when this much time is left.',
      default: 10_000,
      minimum: 0,
      order: 4,
      hidden: true,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 400 },
    { type: 'stopAction', duration: 300 },
    // Drawn on the next frame.
    { type: 'updateAction', duration: 0 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
