import { defineGraphic, gdd, type DataOf } from '@taktful/schema';

const board = defineGraphic({
  id: 'board',
  name: 'Board',
  description: 'A score and a label, a custom action with a payload.',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    score: gdd.integer({ label: 'Score', default: 0, minimum: 0 }),
    label: gdd.singleLine({ label: 'Label', default: 'Home' }),
  }),
  customActions: [
    {
      id: 'flash',
      name: 'Flash',
      schema: gdd.object({
        team: gdd.select(['home', 'away'], { label: 'Team', default: 'home' }),
      }),
    },
  ],
  actionDurations: [
    { type: 'playAction', duration: 300 },
    { type: 'stopAction', duration: 200 },
    { type: 'updateAction', duration: 0 },
    { type: 'customAction', customActionId: 'flash', duration: 400 },
  ],
});

export default board;
export type Data = DataOf<typeof board>;
