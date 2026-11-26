import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'banner',
  name: 'Banner',
  description:
    'A line of text, no animation: a second graphic to pick, in a nested folder (src/promo/banner).',
  schema: gdd.object({ text: gdd.singleLine({ default: 'Banner' }) }),
});
