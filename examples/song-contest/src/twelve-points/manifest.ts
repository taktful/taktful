import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { countries, countryCodes, juryPoints } from '../shared/contest.ts';

const country = (label: string, value: keyof typeof countries, order: number) =>
  gdd.select(countryCodes, { label, labels: countries, default: value, order });

const graphic = defineGraphic({
  id: 'twelve-points',
  name: 'Twelve points',
  description:
    "A jury's top points as the spokesperson gives them: who gives them, and to whom.",
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    points: gdd.select(juryPoints, {
      label: 'Points',
      default: 12,
      order: 1,
    }),
    from: country('From', 'mt', 2),
    to: country('To', 'gb', 3),
  }),
  actionDurations: [
    { type: 'playAction', duration: 1200 },
    { type: 'stopAction', duration: 350 },
    { type: 'updateAction', duration: 500 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
