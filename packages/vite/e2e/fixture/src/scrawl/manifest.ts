import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic that breaks the render contract on purpose, for the stage
 * watch of taktful/testing's non-real-time mounts (e2e/testing.spec.ts).
 */
export default defineGraphic({
  id: 'scrawl',
  name: 'Scrawl',
  description:
    'A tempo graphic whose take writes the stage, which the render contract forbids.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Scrawl' }) }),
});
