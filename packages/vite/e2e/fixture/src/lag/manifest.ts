import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic whose prepare() takes `prepareMs` real ms in real time,
 * for ografLiveEqualsExport()'s wait for an action's prepares
 * (e2e/testing.spec.ts), and `exportMs` in non-real time, for a slow export
 * (e2e/conformance.spec.ts).
 */
export default defineGraphic({
  id: 'lag',
  name: 'Lag',
  description:
    'A tempo graphic whose prepare() waits prepareMs real ms in real time before it hands render() its text, and never ends when prepareMs is negative. In non-real time it waits exportMs.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    text: gdd.singleLine({ default: 'Lag' }),
    prepareMs: gdd.integer({ default: 0 }),
    exportMs: gdd.integer({ default: 0 }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 900 },
  ],
});
