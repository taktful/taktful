import { defineGraphic, gdd } from 'taktful/schema';

export default defineGraphic({
  id: 'breakaway',
  name: 'Breakaway',
  description:
    'The lead over the peloton. Play again for the riders and their team jerseys.',
  version: '1',
  stepCount: 2,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    lead: gdd.integer({
      label: 'Lead over peloton (seconds)',
      default: 98,
      examples: [62, 25],
      minimum: 0,
      maximum: 5999,
      order: 1,
    }),
    riders: gdd.list(
      gdd.object({
        bib: gdd.integer({ label: 'Bib', minimum: 1, maximum: 999 }),
        name: gdd.singleLine({ label: 'Rider', minLength: 1, maxLength: 28 }),
        team: gdd.singleLine({
          label: 'Team code',
          minLength: 1,
          maxLength: 3,
        }),
        jersey: gdd.colorRRGGBB({ label: 'Jersey' }),
      }),
      {
        label: 'Riders',
        minItems: 1,
        maxItems: 6,
        order: 2,
        default: [
          { bib: 41, name: 'L. Moreau', team: 'VLT', jersey: '#ff633e' },
          { bib: 128, name: 'I. Solberg', team: 'NOR', jersey: '#60ceb6' },
          { bib: 17, name: 'M. Costa', team: 'RAY', jersey: '#ffce47' },
        ],
      }
    ),
  }),
  actionDurations: [
    {
      type: 'playAction',
      duration: 550,
      steps: [
        { step: 0, duration: 550 },
        { step: 1, duration: -1 },
      ],
    },
    { type: 'stopAction', duration: 350 },
    { type: 'updateAction', duration: 400 },
  ],
});
