import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'opener',
  name: 'Opener',
  description:
    'A full-screen show opener: tiles flip in from the middle, an emblem draws itself and turns into a star, the title rises letter by letter and the subtitle unscrambles.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({
      label: 'Title',
      default: 'Late Edition',
      minLength: 1,
      maxLength: 20,
      order: 1,
    }),
    subtitle: gdd.singleLine({
      label: 'Subtitle',
      default: 'LIVE FROM OSLO',
      maxLength: 32,
      order: 2,
    }),
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: '#7c5cff',
      order: 3,
    }),
  }),
  // The title's letters start over a fixed time whatever their number, so
  // the lengths do not depend on the data.
  actionDurations: [
    { type: 'playAction', duration: 1900 },
    { type: 'stopAction', duration: 900 },
    { type: 'updateAction', duration: 1400 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
