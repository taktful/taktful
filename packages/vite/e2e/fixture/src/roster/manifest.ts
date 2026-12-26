import { defineGraphic, gdd, Type } from '@taktful/schema';

export default defineGraphic({
  id: 'roster',
  name: 'Roster',
  description:
    'A list of objects, each with an object, a hidden field, an image-path and a list; a list that can be a table; and a field of each other kind: the harness makes a form for them.',
  schema: gdd.object(
    {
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
      staff: gdd.list(
        gdd.object({
          name: gdd.singleLine({
            label: 'Name',
            maxLength: 20,
            examples: ['Mona', 'Per Arne'],
          }),
          role: gdd.select(['coach', 'doctor'], {
            label: 'Role',
            labels: { coach: 'Coach', doctor: 'Doctor' },
          }),
          since: Type.Optional(
            gdd.integer({ label: 'Since', description: 'The first season' })
          ),
          away: gdd.boolean({ label: 'Travels' }),
          colour: gdd.colorRRGGBB({ label: 'Colour' }),
          home: Type.Optional(
            gdd.object(
              {
                town: gdd.singleLine({ label: 'Town' }),
                country: gdd.singleLine({ label: 'Country' }),
              },
              { label: 'Home' }
            )
          ),
        }),
        {
          label: 'Staff',
          maxItems: 5,
          default: [
            {
              name: 'Ada',
              role: 'coach',
              since: 2019,
              away: true,
              colour: '#2dd17d',
              home: { town: 'Hamar', country: 'NO' },
            },
            {
              name: 'Ben',
              role: 'doctor',
              away: false,
              colour: '#ff6b6b',
              home: { town: 'Lund', country: 'SE' },
            },
          ],
        }
      ),
    },
    {
      examples: [
        {
          title: 'Cup final',
          offset: 40,
          note: 'Without the captain',
          coach: { name: 'Eli', from: { town: 'Moss' } },
          players: [
            {
              name: 'Noor',
              club: { name: 'West', short: 'W' },
              ref: 'p7',
              photo: '',
              goals: [5],
            },
          ],
          staff: [],
        },
        {
          title: 'No squad yet',
          offset: 0,
          coach: { name: 'Eli', from: { town: 'Moss' } },
          players: [],
          staff: [],
        },
      ],
    }
  ),
});
