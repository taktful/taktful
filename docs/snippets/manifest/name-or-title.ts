import { defineGraphic, gdd } from 'taktful/schema';

// A lower third with a name, a title, or both: at least one filled in.
export default defineGraphic({
  id: 'name-or-title',
  name: 'Name or title',
  schema: gdd.object(
    {
      name: gdd.singleLine({ label: 'Name', default: 'Ada Lovelace' }),
      title: gdd.singleLine({ label: 'Title', default: '' }),
    },
    {
      anyOf: [
        { required: ['name'], properties: { name: { minLength: 1 } } },
        { required: ['title'], properties: { title: { minLength: 1 } } },
      ],
    }
  ),
});
