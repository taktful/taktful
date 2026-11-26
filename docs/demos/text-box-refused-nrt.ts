// The starter's text box with a schedule that has an action it refuses: the
// text box declares no custom actions, so the "highlight" at 1000 ms is
// left out, and setActionsSchedule() says why in v_problems. The rest of
// the schedule is drawn as if it weren't there.
import type { ScheduledAction } from 'taktful';
export { default } from '../../examples/starter/src/text-box/graphic.ts';

export const schedule: ScheduledAction[] = [
  { timestamp: 200, action: { type: 'playAction', params: {} } },
  {
    timestamp: 1000,
    action: { type: 'customAction', params: { id: 'highlight', payload: {} } },
  },
  {
    timestamp: 1600,
    action: { type: 'updateAction', params: { data: { text: 'Updated' } } },
  },
  { timestamp: 3200, action: { type: 'stopAction', params: {} } },
];

export const until = 4000;

export const expects = { schedule: 'v_problems' } as const;
