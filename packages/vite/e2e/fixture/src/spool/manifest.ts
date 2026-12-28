import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'spool',
  name: 'Spool',
  description:
    'A tempo graphic that loops a muted clip on air with whileOnAir() and mediaTime(), for the conformance suite (issue 1, item 213).',
  stepCount: 1,
  supportsRealTime: true,
  // An export plays no media.
  supportsNonRealTime: false,
  schema: gdd.object({}),
});
