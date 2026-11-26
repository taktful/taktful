import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'slate',
  name: 'Slate',
  description:
    'Web Animations in non-real time: a take made once and returned every time, a takeout that reverses it, steps that add to what is under them, a pseudo-element, a pulse without fill, chips staggered.',
  stepCount: 3,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Slate' }) }),
  customActions: [
    { id: 'pulse', name: 'Pulse', schema: null },
    { id: 'deal', name: 'Deal', schema: null },
  ],
});
