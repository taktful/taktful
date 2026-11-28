import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A take whose length depends on the data, for the conformance suite's
 * playDurations (e2e/conformance.spec.ts): declared -1, unknown.
 */
export default defineGraphic({
  id: 'reel',
  name: 'Reel',
  description:
    'Web Animations: a take 100 ms per character of its text, declared unknown.',
  stepCount: 1,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Reel' }) }),
  actionDurations: [
    { type: 'playAction', duration: -1 },
    { type: 'stopAction', duration: 200 },
  ],
});
