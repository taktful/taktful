import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'breaking',
  name: 'Breaking',
  description:
    'A breaking-news banner: the tag slams in on a spring and shakes, the headline unscrambles and the detail types itself out.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    label: gdd.singleLine({
      label: 'Tag',
      default: 'BREAKING',
      minLength: 1,
      maxLength: 12,
      order: 1,
    }),
    headline: gdd.singleLine({
      label: 'Headline',
      default: 'STORM CLOSES THE BRIDGE',
      minLength: 1,
      maxLength: 44,
      order: 2,
    }),
    detail: gdd.singleLine({
      label: 'Detail',
      default: 'Ferries are running every 20 minutes until further notice.',
      maxLength: 80,
      order: 3,
    }),
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: '#e5202e',
      order: 4,
    }),
  }),
  // The detail types out over a fixed time whatever its length, so the
  // lengths do not depend on the data.
  actionDurations: [
    { type: 'playAction', duration: 1300 },
    { type: 'stopAction', duration: 500 },
    { type: 'updateAction', duration: 1100 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
