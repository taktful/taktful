import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'veto',
  name: 'Veto',
  description:
    'A box that refuses a new count on air: its update throws UnsupportedError, live and in non-real time.',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    count: gdd.integer({ label: 'Count', default: 0, minimum: 0 }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 300 },
    { type: 'stopAction', duration: 200 },
  ],
});
