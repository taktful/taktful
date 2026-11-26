// The calls that run each hook, as the table "From a host's call to your
// hooks" on Setup and hooks (pages/hooks.html, #calls) has them. One key per
// hook, listing every call that may run it (setActionsSchedule after a
// frame was drawn runs what goToTime runs). A hook added to or renamed in
// GraphicHooks fails pnpm check here, and the page test checks the rows
// against these lists both ways.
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
    'goToTime',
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
    'setActionsSchedule',
    'goToTime',
    'a failed action',
  ],
  take: ['playAction', 'updateAction', 'setActionsSchedule', 'goToTime'],
  takeout: [
    'playAction',
    'stopAction',
    'updateAction',
    'setActionsSchedule',
    'goToTime',
  ],
  step: ['playAction', 'setActionsSchedule', 'goToTime'],
  update: ['updateAction', 'setActionsSchedule', 'goToTime'],
  hold: ['playAction', 'setActionsSchedule', 'goToTime'],
  stepCount: ['playAction', 'setActionsSchedule', 'goToTime'],
  whileOnAir: ['playAction', 'updateAction', 'setActionsSchedule', 'goToTime'],
  actions: ['customAction', 'setActionsSchedule', 'goToTime'],
  seek: ['setActionsSchedule', 'goToTime'],
  teardown: ['dispose'],
  recover: ['a failed action'],
} satisfies Record<
  keyof GraphicHooks<GraphicDescriptor, unknown>,
  readonly Call[]
>;
