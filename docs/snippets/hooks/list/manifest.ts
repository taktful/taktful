import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const list = defineGraphic({
  id: 'list',
  name: 'List',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({ label: 'Title', default: 'Tonight' }),
    items: gdd.list(gdd.singleLine({ label: 'Item' }), {
      label: 'Items',
      default: ['News', 'Weather', 'Sport'],
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 700 },
    { type: 'stopAction', duration: 300 },
  ],
});

export default list;
export type Data = DataOf<typeof list>;
