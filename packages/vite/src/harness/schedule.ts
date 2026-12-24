export interface ScheduleEntry {
  timestamp: number;
  action: { type: string };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The schedule in `text`, or what is wrong with it. Only the shape is
 * checked, as far as the harness reads it and any action has it; the graphic
 * checks the actions.
 */
export function parseSchedule(
  text: string
): { schedule: ScheduleEntry[] } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { error: `Not valid JSON: ${(error as Error).message}` };
  }
  if (!Array.isArray(value)) return { error: 'Not a list of actions' };
  for (const [i, entry] of value.entries()) {
    const at = `Entry ${i + 1}`;
    if (!isObject(entry)) return { error: `${at} is not an object` };
    if (!Number.isFinite(entry.timestamp)) {
      return { error: `${at}: "timestamp" is not a number of ms` };
    }
    if (!isObject(entry.action) || typeof entry.action.type !== 'string') {
      return {
        error: `${at}: "action" is not an object with a "type", such as "playAction"`,
      };
    }
  }
  return { schedule: value as ScheduleEntry[] };
}
