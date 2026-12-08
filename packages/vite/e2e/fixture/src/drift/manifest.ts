import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'drift',
  name: 'Drift',
  description:
    'A tempo box with a take (2000 ms unless set) that refuses a new count while the take is under way (opacity under 0.9): a state an update meets only at its time.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    count: gdd.integer({ label: 'Count', default: 0, minimum: 0 }),
    takeMs: gdd.integer({ label: 'Take (ms)', default: 2000, minimum: 0 }),
  }),
});
