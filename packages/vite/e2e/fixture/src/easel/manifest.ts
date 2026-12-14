import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'easel',
  name: 'Easel',
  description:
    'An optional image and code on a tempo graphic, each drawn as a new <img> at every render: a non-real-time seek answers once they have decoded.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    image: gdd.imagePath(),
    code: gdd.imagePath(),
    preload: gdd.boolean({ default: true }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 900 },
  ],
});
