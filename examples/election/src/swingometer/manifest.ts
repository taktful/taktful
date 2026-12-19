import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { parties } from '../shared/parties.ts';

const left = parties[0]!;
const right = parties[4]!;

const side = (label: string, name: string, color: string, order: number) => ({
  name: gdd.singleLine({
    label: `${label} party`,
    default: name,
    minLength: 1,
    maxLength: 24,
    order,
  }),
  color: gdd.colorRRGGBB({
    label: `${label} colour`,
    default: color,
    order: order + 1,
    hidden: true,
  }),
});

const l = side('Left', left.name, left.color, 3);
const r = side('Right', right.name, right.color, 5);

const graphic = defineGraphic({
  id: 'swingometer',
  name: 'Swingometer',
  description:
    'A dial between two parties, its needle on the swing from one to the other in percentage points. A new swing swings the needle in place.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({
      label: 'Title',
      default: 'The swing',
      maxLength: 30,
      order: 1,
    }),
    swing: gdd.number({
      label: 'Swing',
      description:
        'In percentage points: below 0 to the left party, above 0 to the right one.',
      default: 3.2,
      minimum: -50,
      maximum: 50,
      order: 2,
    }),
    leftName: l.name,
    leftColor: l.color,
    rightName: r.name,
    rightColor: r.color,
    range: gdd.integer({
      label: 'Range',
      description:
        'The swing at either end of the dial. A swing beyond it stops there.',
      default: 10,
      minimum: 2,
      maximum: 50,
      order: 7,
      hidden: true,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 2200 },
    { type: 'stopAction', duration: 500 },
    // A swing of the needle, or only a fade of a name.
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
