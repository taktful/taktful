import type { ScheduledAction } from '@taktful/core';
import { asObject } from './form/marks.ts';
import { isRecord, parseJson } from './form/model.ts';
import {
  nameOf,
  type ObjectSchema,
  type PropertySchema,
} from './form/schema.ts';

/**
 * The schedule of a graphic in non-real time, as setActionsSchedule() takes
 * it: a list. The form edits an object, so there it is in one.
 */

export interface ScheduleEntry {
  timestamp: number;
  action: { type: string };
}

export const wrapSchedule = (schedule: readonly unknown[]) => ({ schedule });

/**
 * The schedule in the form's data, or what is wrong with it. Only the shape is
 * checked, as far as the harness reads it and any action has it; the graphic
 * checks the actions.
 */
export function unwrapSchedule({
  schedule,
}: Record<string, unknown>): { schedule: ScheduleEntry[] } | { error: string } {
  if (!Array.isArray(schedule)) return { error: 'Not a list of actions' };
  for (const [i, entry] of schedule.entries()) {
    const at = nameOf(i);
    if (!isRecord(entry)) return { error: `${at} is not an object` };
    if (!Number.isFinite(entry.timestamp)) {
      return { error: `${at}: "timestamp" is not a number of ms` };
    }
    if (!isRecord(entry.action) || typeof entry.action.type !== 'string') {
      return {
        error: `${at}: "action" is not an object with a "type", such as "playAction"`,
      };
    }
  }
  return { schedule: schedule as ScheduleEntry[] };
}

/** A schedule stored as JSON; none when it is not one. */
export function storedSchedule(text = ''): ScheduleEntry[] | undefined {
  const found = unwrapSchedule({ schedule: parseJson(text)?.value });
  return 'error' in found ? undefined : found.schedule;
}

/**
 * The form's schema: OGraf's timed actions. The params are those of all the
 * actions together, each saying whose it is, as the form has no fields that
 * depend on another. `customActions`: the ids of the graphic's own.
 */
export function scheduleSchema(customActions: readonly string[]): ObjectSchema {
  const hasCustom = customActions.length > 0;
  const types: ScheduledAction['action']['type'][] = [
    'playAction',
    'stopAction',
    'updateAction',
    ...(hasCustom ? (['customAction'] as const) : []),
  ];
  const params: Record<string, PropertySchema> = {
    goto: { type: 'number', description: 'playAction: the step to go to' },
    delta: {
      type: 'number',
      description: 'playAction: how many steps to go, 1 when not set',
    },
    data: { type: 'object', description: 'updateAction: the data to change' },
    ...(hasCustom && {
      id: {
        type: 'string',
        enum: [...customActions],
        description: 'customAction: which one',
      },
      // Another for each action, or none.
      payload: { description: 'customAction: its payload' },
    }),
    skipAnimation: { type: 'boolean' },
  };
  const action: PropertySchema = {
    type: 'object',
    required: ['type', 'params'],
    properties: {
      type: { type: 'string', enum: types },
      params: { type: 'object', properties: params },
    },
  };
  return {
    required: ['schedule'],
    properties: {
      schedule: {
        type: 'array',
        label: 'Actions',
        items: {
          type: 'object',
          required: ['timestamp', 'action'],
          properties: {
            timestamp: { type: 'number', label: 'Time (ms)' },
            action,
          },
        },
      },
    },
  };
}

/** A timed action in one line, for its card: "500 ms · customAction flash". */
export function entryText(entry: unknown): string {
  const { timestamp, action } = asObject(entry);
  const { type, params } = asObject(action);
  const { id } = asObject(params);
  const name = [type, type === 'customAction' && id]
    .filter((part) => typeof part === 'string' && part !== '')
    .join(' ');
  return [typeof timestamp === 'number' && `${timestamp} ms`, name]
    .filter(Boolean)
    .join(' · ');
}
