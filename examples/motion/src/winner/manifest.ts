import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'winner',
  name: 'Winner',
  description:
    'A winner, bottom centre: a star badge springs in, confetti bursts and falls, and the name drops letter by letter with a bounce and a squash.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    label: gdd.singleLine({
      label: 'Label',
      default: 'WINNER',
      maxLength: 20,
      order: 1,
    }),
    name: gdd.singleLine({
      label: 'Name',
      default: 'Ingrid Moe',
      minLength: 1,
      maxLength: 18,
      order: 2,
    }),
    detail: gdd.singleLine({
      label: 'Detail',
      default: '12,480 votes · 41 %',
      maxLength: 48,
      order: 3,
    }),
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: '#ffb000',
      order: 4,
    }),
  }),
  // The name's letters start over a fixed time whatever their number, and
  // the confetti falls for a fixed time: the lengths do not depend on the
  // data.
  actionDurations: [
    { type: 'playAction', duration: 2650 },
    { type: 'stopAction', duration: 600 },
    { type: 'updateAction', duration: 2820 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
