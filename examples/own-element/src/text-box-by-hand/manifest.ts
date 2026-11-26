import { defineGraphic, type DataOf } from 'taktful/schema';
import { textBox as base } from '../shared/text-box.ts';

const textBox = defineGraphic({
  ...base,
  id: 'text-box-by-hand',
  name: 'Text box, by hand',
  description:
    'The starter text box with the protocol written from the toolkit, no controller.',
});

export default textBox;
export type Data = DataOf<typeof textBox>;
