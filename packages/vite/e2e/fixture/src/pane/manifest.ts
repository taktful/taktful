import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'pane',
  name: 'Pane',
  description:
    'Web Animations: a take and a pulse made once and returned again, animations that replace the take, a reversed action.',
  stepCount: 1,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Pane' }) }),
  customActions: [
    { id: 'dim', name: 'Dim', schema: null },
    { id: 'pulse', name: 'Pulse', schema: null },
    { id: 'all', name: 'All', schema: null },
    { id: 'grow', name: 'Grow', schema: null },
    { id: 'swell', name: 'Swell', schema: null },
  ],
});
