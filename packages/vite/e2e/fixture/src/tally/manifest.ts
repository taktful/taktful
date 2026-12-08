import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'tally',
  name: 'Tally',
  description:
    'A count in a box that shows a new even count with a 300 ms flash and refuses an odd one on air.',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    count: gdd.integer({ label: 'Count', default: 0, minimum: 0 }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 300 },
    { type: 'stopAction', duration: 200 },
    { type: 'updateAction', duration: 300 },
  ],
});
