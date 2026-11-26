import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'ticket',
  name: 'Ticket',
  description:
    'A tempo graphic on core and the tempo adapter, as the starter text box was: its export walk loads only for non-real-time renders.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Ticket' }) }),
  actionDurations: [
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 900 },
  ],
});
