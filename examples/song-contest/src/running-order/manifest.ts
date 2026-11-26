import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import {
  countries,
  countryCodes,
  MAX_FINALISTS,
  runningOrder,
} from '../shared/contest.ts';

const graphic = defineGraphic({
  id: 'running-order',
  name: 'Running order',
  description:
    'The order the finalists perform in, full screen, in three columns.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({
      label: 'Title',
      default: 'Running order',
      maxLength: 30,
      order: 1,
    }),
    show: gdd.singleLine({
      label: 'Show',
      default: 'Grand final',
      maxLength: 30,
      order: 2,
    }),
    entries: gdd.list(
      gdd.object({
        country: gdd.select(countryCodes, {
          label: 'Country',
          labels: countries,
        }),
      }),
      {
        label: 'Finalists',
        description: 'In the order they perform.',
        minItems: 1,
        maxItems: MAX_FINALISTS,
        default: runningOrder.map((country) => ({ country })),
        order: 3,
      }
    ),
  }),
  actionDurations: [
    { type: 'playAction', duration: 1300 },
    { type: 'stopAction', duration: 500 },
    { type: 'updateAction', duration: 1300 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
