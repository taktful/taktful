import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic whose loop an update keeps while its render replaces the
 * element the loop animates (e2e/testing.spec.ts, issue 1, item 150).
 */
export default defineGraphic({
  id: 'pulse',
  name: 'Pulse',
  description:
    'A tempo graphic that pulses a span on air; an update keeps the pulse and renders a new span.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Pulse' }) }),
  actionDurations: [
    { type: 'playAction', duration: 0 },
    { type: 'stopAction', duration: 0 },
    { type: 'updateAction', duration: 0 },
  ],
});
