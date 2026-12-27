import { defineGraphic, gdd } from 'taktful/schema';

export default defineGraphic({
  id: 'stage',
  name: 'Stage opener',
  description:
    'A mountain stage in three layers, with the finish and the day’s numbers.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    stage: gdd.integer({
      label: 'Stage',
      default: 8,
      minimum: 1,
      maximum: 99,
      order: 1,
    }),
    finish: gdd.singleLine({
      label: 'Summit finish',
      default: 'Col du Galibier',
      examples: ['Mont Ventoux', 'Alpe d’Huez'],
      minLength: 1,
      maxLength: 28,
      order: 2,
    }),
    distance: gdd.number({
      label: 'Distance (km)',
      default: 165.4,
      minimum: 0.1,
      maximum: 999,
      order: 3,
    }),
    ascent: gdd.integer({
      label: 'Total ascent (m)',
      default: 4280,
      minimum: 0,
      maximum: 9999,
      order: 4,
    }),
    elevation: gdd.integer({
      label: 'Finish elevation (m)',
      default: 2642,
      minimum: 0,
      maximum: 9999,
      order: 5,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 1200 },
    { type: 'stopAction', duration: 450 },
    { type: 'updateAction', duration: 600 },
  ],
});
