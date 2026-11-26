// The GSAP text box, loaded for non-real time. Each frame replays the hooks
// as real time would have played them, each timeline paused and placed at
// the frame's time.
import type { ScheduledAction } from '@taktful/core';
export { default } from './engine-gsap.ts';

export const schedule: ScheduledAction[] = [
  { timestamp: 200, action: { type: 'playAction', params: {} } },
  {
    timestamp: 1500,
    action: { type: 'updateAction', params: { data: { text: 'Second' } } },
  },
  { timestamp: 3200, action: { type: 'stopAction', params: {} } },
];

export const until = 4000;
