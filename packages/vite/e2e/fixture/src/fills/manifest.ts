import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'fills',
  name: 'Fills',
  description:
    'CSS animations returned from the take, one for each animation-fill-mode: none, forwards, backwards, both.',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Fills' }) }),
});
