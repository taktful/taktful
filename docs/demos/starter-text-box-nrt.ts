// The starter's text box, loaded for non-real time. A renderer that exports
// video hands it the actions with their times, then asks for each frame with
// goToTime(); the scrubber asks for any time, in any order.
import type { ScheduledAction } from 'taktful';
export { default } from '../../examples/starter/src/text-box/graphic.ts';

export const schedule: ScheduledAction[] = [
  { timestamp: 200, action: { type: 'playAction', params: {} } },
  {
    timestamp: 1500,
    action: { type: 'updateAction', params: { data: { text: 'Second' } } },
  },
  { timestamp: 3200, action: { type: 'stopAction', params: {} } },
];

export const until = 4000;
