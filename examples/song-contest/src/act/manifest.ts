import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { countries, countryCodes, MAX_FINALISTS } from '../shared/contest.ts';

const graphic = defineGraphic({
  id: 'act',
  name: 'Act',
  description:
    'The act about to perform, along the bottom: its number in the running order, its country, the artist and the song.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    number: gdd.integer({
      label: 'Number',
      description: 'In the running order.',
      default: 1,
      minimum: 1,
      maximum: MAX_FINALISTS,
      order: 1,
    }),
    country: gdd.select(countryCodes, {
      label: 'Country',
      labels: countries,
      default: 'no',
      order: 2,
    }),
    artist: gdd.singleLine({
      label: 'Artist',
      default: 'Siri Vik',
      maxLength: 40,
      order: 3,
    }),
    song: gdd.singleLine({
      label: 'Song',
      default: 'Northern Lights',
      maxLength: 50,
      order: 4,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 850 },
    { type: 'stopAction', duration: 500 },
    { type: 'updateAction', duration: 500 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
