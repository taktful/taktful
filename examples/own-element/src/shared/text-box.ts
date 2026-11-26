import { defineGraphic, gdd, type GraphicDefinition } from 'taktful/schema';

/**
 * The text box's fields and timings, the same for each way of making it,
 * and the descriptor each manifest derives its own from. Imported by the
 * manifests only: the build replaces each manifest with its descriptor as
 * JSON, so none of this ships.
 */
export const schema = gdd.object({
  text: gdd.singleLine({
    label: 'Text',
    default: 'Hello from taktful',
    maxLength: 80,
    order: 1,
  }),
  color: gdd.colorRRGGBB({ label: 'Accent', default: '#2dd17d', order: 2 }),
});

export const actionDurations: NonNullable<
  GraphicDefinition<typeof schema>['actionDurations']
> = [
  { type: 'playAction', duration: 500 },
  { type: 'stopAction', duration: 400 },
  // Any change goes out and in again (text-box-lit changes a colour in
  // place and declares its own).
  { type: 'updateAction', duration: 900 },
];

/**
 * The text box as each way makes it. A manifest derives its own by
 * spreading it into `defineGraphic()` with an id, a name and what else
 * differs; `defineGraphic()` checks the result again.
 */
export const textBox = defineGraphic({
  id: 'text-box',
  name: 'Text box',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema,
  actionDurations,
});
