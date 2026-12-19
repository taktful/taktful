import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { routeIds, routes } from './routes.ts';

const graphic = defineGraphic({
  id: 'route',
  name: 'Route',
  description:
    'A route on a map, top right: the line draws itself, an arrow travels along it and the distance counts up, then the finish pin drops.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({
      label: 'Title',
      default: 'Stage 7',
      minLength: 1,
      maxLength: 24,
      order: 1,
    }),
    route: gdd.select(routeIds, {
      label: 'Route',
      default: 'coast',
      labels: Object.fromEntries(routeIds.map((id) => [id, routes[id].name])),
      order: 2,
    }),
    accent: gdd.colorRRGGBB({
      label: 'Accent',
      default: '#22d3a6',
      order: 3,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 3200 },
    { type: 'stopAction', duration: 500 },
    { type: 'updateAction', duration: 2700 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
