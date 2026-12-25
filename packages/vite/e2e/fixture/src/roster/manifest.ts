import { defineGraphic, gdd, Type } from '@taktful/schema';

export default defineGraphic({
  id: 'roster',
  name: 'Roster',
  description:
    'A list of objects, each with an object, a hidden field, an image-path and a list; and a field of each other kind: the harness makes a form for them.',
  schema: gdd.object({
    title: gdd.singleLine({ label: 'Title', default: 'Squad' }),
    offset: gdd.number({ label: 'Offset', default: 0 }),
    note: Type.Optional(gdd.singleLine({ label: 'Note' })),
    coach: gdd.object(
      {
        name: gdd.singleLine({ label: 'Name' }),
        from: gdd.object({ town: gdd.singleLine({ label: 'Town' }) }),
      },
      { label: 'Coach', default: { name: 'Bo', from: { town: 'Hamar' } } }
    ),
    players: gdd.list(
      gdd.object({
        name: gdd.singleLine({ label: 'Name' }),
        club: gdd.object({ name: gdd.singleLine(), short: gdd.singleLine() }),
        ref: gdd.singleLine({ hidden: true }),
        photo: gdd.imagePath(),
        goals: gdd.list(gdd.integer({ minimum: 0 })),
      }),
      {
        label: 'Players',
        maxItems: 3,
        default: [
          {
            name: 'Kim',
            club: { name: 'North', short: 'N' },
            ref: 'p1',
            photo: '',
            goals: [12, 80],
          },
          {
            name: 'Alex',
            club: { name: 'South', short: 'S' },
            ref: 'p2',
            photo: '',
            goals: [],
          },
        ],
      }
    ),
  }),
});
