import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic whose render sets and clears an inline property on an
 * element its take animates (e2e/testing.spec.ts, issue 1, item 54).
 */
export default defineGraphic({
  id: 'nudge',
  name: 'Nudge',
  description:
    'A tempo graphic that fades a box in and, in its render, sets or clears an inline margin on the same box.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({ x: gdd.boolean({ default: false }) }),
  actionDurations: [
    { type: 'playAction', duration: 400 },
    { type: 'stopAction', duration: 300 },
    { type: 'updateAction', duration: 0 },
  ],
});
