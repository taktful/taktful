import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'poll-tag',
  name: 'Poll opened',
  description:
    'A tag in the top-left corner when a poll opens in the chat. It stays for a while and takes itself out.',
  version: '1',
  // Plays once: in, a hold, and out by itself.
  stepCount: 0,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    question: gdd.singleLine({
      label: 'Question',
      default: 'Who wins tonight?',
      maxLength: 120,
      order: 1,
    }),
    label: gdd.singleLine({
      label: 'Label',
      default: 'New poll in the chat',
      maxLength: 40,
      order: 2,
      hidden: true,
    }),
    hold: gdd.durationMs({
      label: 'Time on screen',
      description: 'From the end of the take to the start of the takeout.',
      default: 8000,
      minimum: 1000,
      order: 3,
      hidden: true,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 650 },
    { type: 'stopAction', duration: 550 },
    { type: 'updateAction', duration: 1200 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
