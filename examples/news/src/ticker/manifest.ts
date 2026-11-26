import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { accent } from '../shared/accent.ts';

const graphic = defineGraphic({
  id: 'ticker',
  name: 'Ticker',
  description:
    'A crawl of headlines along the bottom. It keeps moving after the take; new items replace the old without a retake.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    label: gdd.singleLine({
      label: 'Label',
      default: 'Latest',
      maxLength: 16,
      order: 1,
    }),
    items: gdd.list(gdd.string({ label: 'Headline', maxLength: 140 }), {
      label: 'Headlines',
      description: 'Shown one after another, in a loop.',
      minItems: 1,
      maxItems: 12,
      default: [
        'Rain clears by the afternoon, with sunshine across the north',
        'Local team through to the final after a late winner',
        'Night trains return to the coast line from Monday',
      ],
      order: 2,
    }),
    speed: gdd.number({
      label: 'Speed (px/s)',
      default: 140,
      minimum: 20,
      maximum: 600,
      order: 3,
      hidden: true,
    }),
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: accent,
      order: 4,
      hidden: true,
    }),
  }),
  actionDurations: [
    // Resolves once the bar is in; the crawl runs on.
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 500 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
