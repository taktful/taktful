import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { accent } from '../shared/accent.ts';

const graphic = defineGraphic({
  id: 'lower-third',
  name: 'Lower third',
  description:
    'A name and a title in the bottom-left corner or centred. Changing only the text swaps it in place; the highlight action flashes the accent.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    name: gdd.singleLine({
      label: 'Name',
      default: 'Alexandra Johnson',
      maxLength: 40,
      order: 1,
    }),
    title: gdd.singleLine({
      label: 'Title',
      default: 'Head of graphics',
      maxLength: 60,
      order: 2,
    }),
    position: gdd.select(['left', 'center'], {
      label: 'Position',
      labels: { left: 'Bottom left', center: 'Bottom centre' },
      default: 'left',
      order: 3,
      hidden: true,
    }),
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: accent,
      order: 4,
      hidden: true,
    }),
    logo: gdd.imagePath({
      label: 'Logo',
      description:
        'Relative to the graphic folder, or a URL. Empty for no logo.',
      extensions: ['svg', 'png', 'webp'],
      default: 'images/logo.svg',
      order: 5,
      hidden: true,
    }),
  }),
  customActions: [
    {
      id: 'highlight',
      name: 'Highlight',
      description: 'Flash the accent bar to draw attention.',
      schema: null,
    },
  ],
  actionDurations: [
    { type: 'playAction', duration: 850 },
    { type: 'stopAction', duration: 500 },
    // 500 ms for text only, 1350 ms for other changes, which take out and
    // in again: -1, unknown.
    { type: 'updateAction', duration: -1 },
    { type: 'customAction', customActionId: 'highlight', duration: 900 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
