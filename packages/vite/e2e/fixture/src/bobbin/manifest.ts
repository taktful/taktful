import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'bobbin',
  name: 'Bobbin',
  description:
    'The spool graphic with a rest animation that binds the clip to its first frame, for the conformance suite (issue 1, item 213).',
  stepCount: 1,
  supportsRealTime: true,
  // An export plays no media.
  supportsNonRealTime: false,
  schema: gdd.object({}),
});
