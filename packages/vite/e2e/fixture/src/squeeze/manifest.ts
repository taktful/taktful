import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic that squeezes its text to fit, measuring under a trial
 * letter spacing with trialStyles() (e2e/testing.spec.ts).
 */
export default defineGraphic({
  id: 'squeeze',
  name: 'Squeeze',
  description:
    'A tempo graphic that measures its text under trial letter spacings in its take and in an update, starting from the spacing the last one left.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    text: gdd.singleLine({ default: 'A text that is too wide' }),
    width: gdd.integer({ default: 320 }),
    eased: gdd.boolean({ default: false }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 400 },
    { type: 'stopAction', duration: 300 },
    { type: 'updateAction', duration: 700 },
  ],
});
