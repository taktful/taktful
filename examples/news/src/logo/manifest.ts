import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'logo',
  name: 'Corner logo',
  description:
    'A logo in a corner of the safe area, animated with the Web Animations API, no animation library.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    image: gdd.imagePath({
      label: 'Image',
      description: 'Relative to the graphic folder, or a URL.',
      extensions: ['svg', 'png', 'webp'],
      default: 'images/logo.svg',
      order: 1,
    }),
    corner: gdd.select(
      ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
      {
        label: 'Corner',
        labels: {
          'top-left': 'Top left',
          'top-right': 'Top right',
          'bottom-left': 'Bottom left',
          'bottom-right': 'Bottom right',
        },
        default: 'top-right',
        order: 2,
      }
    ),
    opacity: gdd.percentage({
      label: 'Opacity',
      default: 0.9,
      minimum: 0.1,
      maximum: 1,
      order: 3,
    }),
    size: gdd.integer({
      label: 'Size (px)',
      default: 140,
      minimum: 48,
      maximum: 400,
      order: 4,
      hidden: true,
    }),
  }),
  customActions: [
    {
      id: 'pulse',
      name: 'Pulse',
      description: 'Grow and shrink once.',
      schema: null,
    },
  ],
  actionDurations: [
    { type: 'playAction', duration: 600 },
    { type: 'stopAction', duration: 400 },
    // 300 ms for the opacity only, 1000 ms for a new corner, size or image,
    // which takes out and in: -1, unknown.
    { type: 'updateAction', duration: -1 },
    { type: 'customAction', customActionId: 'pulse', duration: 600 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
