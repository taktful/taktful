import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const textBox = defineGraphic({
  id: 'text-box',
  name: 'Text box',
  description: 'The smallest taktful graphic: a box of text that slides in.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    text: gdd.singleLine({
      label: 'Text',
      default: 'Hello from taktful',
      maxLength: 80,
      order: 1,
    }),
    color: gdd.colorRRGGBB({ label: 'Accent', default: '#2dd17d', order: 2 }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    // No in-place update: out and in again.
    { type: 'updateAction', duration: 900 },
  ],
});

export default textBox;
export type Data = DataOf<typeof textBox>;
