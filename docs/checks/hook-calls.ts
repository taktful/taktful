// The calls that run each hook, as the table "From a host's call to your
// hooks" on Setup and hooks (pages/hooks.html, #calls) has them. One key per
// hook: a hook added to or renamed in GraphicHooks fails pnpm check here,
// and the page test checks that each hook is in the rows of these calls.
import type { GraphicHooks } from '@taktful/core';
import type { GraphicDescriptor } from '@taktful/schema';

type Call =
  | 'load'
  | 'playAction'
  | 'stopAction'
  | 'updateAction'
  | 'customAction'
  | 'setActionsSchedule'
  | 'goToTime'
  | 'dispose'
  | 'a failed action';

export const hookCalls = {
  build: ['load'],
  prepare: [
    'load',
    'playAction',
    'updateAction',
    'customAction',
    'setActionsSchedule',
  ],
  render: [
    'load',
    'playAction',
    'updateAction',
    'customAction',
    'setActionsSchedule',
    'goToTime',
    'a failed action',
  ],
  reset: [
    'load',
    'playAction',
    'stopAction',
    'updateAction',
    'a failed action',
  ],
  take: ['playAction', 'updateAction', 'goToTime'],
  takeout: ['playAction', 'stopAction', 'updateAction', 'goToTime'],
  step: ['playAction', 'goToTime'],
  update: ['updateAction', 'setActionsSchedule'],
  hold: ['playAction', 'setActionsSchedule'],
  stepCount: ['playAction', 'setActionsSchedule'],
  whileOnAir: ['playAction', 'updateAction'],
  actions: ['customAction', 'goToTime'],
  seek: ['goToTime', 'setActionsSchedule'],
  teardown: ['dispose'],
  recover: ['a failed action'],
} satisfies Record<
  keyof GraphicHooks<GraphicDescriptor, unknown>,
  readonly Call[]
>;
