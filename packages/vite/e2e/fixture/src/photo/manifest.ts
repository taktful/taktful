import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'photo',
  name: 'Photo',
  description:
    'A picture from the data, its path in an object: the harness offers placeholder pictures for it. The rings around it are a list with a colour with alpha.',
  schema: gdd.object({
    picture: gdd.object(
      { url: gdd.imagePath({ default: '' }), alt: gdd.singleLine() },
      { default: { url: '', alt: 'A placeholder' } }
    ),
    rings: gdd.list(
      gdd.object({
        name: gdd.singleLine({ label: 'Name' }),
        colour: gdd.colorRRGGBBAA({ label: 'Colour' }),
      }),
      { label: 'Rings', default: [{ name: 'Inner', colour: '#00ddbbdd' }] }
    ),
  }),
});
