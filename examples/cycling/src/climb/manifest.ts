import { defineGraphic, gdd } from 'taktful/schema';

export default defineGraphic({
  id: 'climb',
  name: 'Climb profile',
  description:
    'The last ten kilometres. Update the distance to move the leader along the profile.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    finish: gdd.singleLine({
      label: 'Summit finish',
      default: 'Col du Galibier',
      minLength: 1,
      maxLength: 28,
      order: 1,
    }),
    remaining: gdd.number({
      label: 'Kilometres to go',
      default: 4.2,
      examples: [8.5, 2.1, 0],
      minimum: 0,
      maximum: 10,
      order: 2,
    }),
    grades: gdd.list(
      gdd.integer({ label: 'Gradient (%)', minimum: 0, maximum: 25 }),
      {
        label: 'Gradient by kilometre',
        description:
          'Ten uphill sections, from the foot of the climb to the finish.',
        default: [4, 6, 9, 8, 5, 7, 10, 9, 6, 12],
        minItems: 10,
        maxItems: 10,
        order: 3,
      }
    ),
  }),
  actionDurations: [
    { type: 'playAction', duration: 900 },
    { type: 'stopAction', duration: 350 },
    { type: 'updateAction', duration: 600 },
  ],
});
