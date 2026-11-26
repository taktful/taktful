import { defineGraphic, type DataOf } from 'taktful/schema';
import { textBox as base } from '../shared/text-box.ts';

const textBox = defineGraphic({
  ...base,
  id: 'text-box-class',
  name: 'Text box, a class of your own',
  description: 'The starter text box in a class that owns its controller.',
});

export default textBox;
export type Data = DataOf<typeof textBox>;
