import { defineGraphic, gdd, type DataOf } from '@taktful/schema';

// The text box the engine demos share: one field, a take and a takeout.
const textBox = defineGraphic({
  id: 'text-box',
  name: 'Text box',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    text: gdd.singleLine({ label: 'Text', default: 'One text box' }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 900 },
  ],
});

export default textBox;
export type Data = DataOf<typeof textBox>;
