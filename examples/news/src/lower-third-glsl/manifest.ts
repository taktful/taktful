import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { accent } from '../shared/accent.ts';
import { controlFields } from './controls.ts';
import { EFFECT } from './effect.ts';

const graphic = defineGraphic({
  id: 'lower-third-glsl',
  name: 'Lower third (GLSL)',
  description:
    "Experimental: a name, a title and an image drawn by a GLSL shader through tempo, with an outline, a glow in the accent colour and a distorting wipe. The glow is a data field an update eases to. Needs Chromium 136 (its text textures set the 2D context's lang).",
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
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: accent,
      order: 3,
    }),
    image: gdd.singleLine({
      label: 'Image URL',
      description: 'Shown at the right of the box; loaded before it shows.',
      default: '',
      order: 4,
    }),
    // From the shader's annotations: glow.
    ...controlFields(EFFECT, ['glow'], 5),
  }),
  actionDurations: [
    { type: 'playAction', duration: 900 },
    { type: 'stopAction', duration: 500 },
    // 600 ms for a new glow or accent, 850 ms when the text or the image
    // changes.
    { type: 'updateAction', duration: -1 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
