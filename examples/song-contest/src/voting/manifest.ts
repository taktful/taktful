import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { messages } from './messages.ts';

const graphic = defineGraphic({
  id: 'voting',
  name: 'Voting',
  description:
    'Tells the viewers that the lines are open, about to close, or closed, in large letters along the bottom.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    message: gdd.select(['open', 'closing', 'closed'], {
      label: 'Message',
      labels: messages,
      default: 'open',
      order: 1,
    }),
    detail: gdd.singleLine({
      label: 'Detail',
      description: 'A line above the message; empty for none.',
      default: 'Vote in the app or by text message',
      maxLength: 60,
      order: 2,
    }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 900 },
    { type: 'stopAction', duration: 450 },
    { type: 'updateAction', duration: 950 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
