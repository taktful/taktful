import { defineGraphic, type DataOf } from 'taktful/schema';
import { actionDurations, textBox as base } from '../shared/text-box.ts';

const textBox = defineGraphic({
  ...base,
  id: 'text-box-lit',
  name: 'Text box, on Lit',
  description: 'The starter text box as a LitElement, real time only.',
  supportsNonRealTime: false,
  actionDurations: [
    ...actionDurations.filter((entry) => entry.type !== 'updateAction'),
    // A new colour changes in place at once, a new text goes out and in
    // again (900 ms): -1, unknown.
    { type: 'updateAction', duration: -1 },
  ],
});

export default textBox;
export type Data = DataOf<typeof textBox>;
