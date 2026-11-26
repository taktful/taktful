import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const graphic = defineGraphic({
  id: 'chat-message',
  name: 'Chat message',
  description:
    'A message from the chat as a super in the bottom-left corner, on the subtitle line.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    name: gdd.singleLine({
      label: 'Name',
      description: 'Shown cut to 12 characters, as in the chat.',
      default: 'Alexandra Johnson',
      maxLength: 64,
      order: 1,
    }),
    color: gdd.colorRRGGBB({
      label: 'Name colour',
      description: 'The colour the chat gives the user.',
      default: '#00e676',
      order: 2,
    }),
    text: gdd.multiLine({
      label: 'Message',
      default:
        'This is a message from the chat, long enough to show how the box grows 😀',
      maxLength: 256,
      order: 3,
    }),
    fontSize: gdd.integer({
      label: 'Text size (px)',
      description:
        'Up to 56, the largest at which a 256-character message still fits.',
      default: 32,
      minimum: 16,
      maximum: 56,
      order: 4,
      hidden: true,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 940 },
    { type: 'stopAction', duration: 550 },
    { type: 'updateAction', duration: 1490 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
