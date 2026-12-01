import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'photo',
  name: 'Photo',
  description:
    'A picture from the data, its path in an object: the harness offers placeholder pictures for it.',
  schema: gdd.object({
    picture: gdd.object(
      { url: gdd.imagePath({ default: '' }), alt: gdd.singleLine() },
      { default: { url: '', alt: 'A placeholder' } }
    ),
  }),
});
