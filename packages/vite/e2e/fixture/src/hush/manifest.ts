import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'hush',
  name: 'Hush',
  description:
    'A box without real time that refuses a new count: its update throws UnsupportedError.',
  stepCount: 1,
  supportsRealTime: false,
  supportsNonRealTime: true,
  schema: gdd.object({
    count: gdd.integer({ label: 'Count', default: 0, minimum: 0 }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 300 },
    { type: 'stopAction', duration: 200 },
  ],
});
