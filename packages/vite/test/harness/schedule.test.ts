import { describe, expect, it } from 'vitest';
import { parseSchedule } from '../../src/harness/schedule.ts';

const play = { type: 'playAction', params: {} };

describe('parseSchedule()', () => {
  it('gives a list of actions with their times', () => {
    const schedule = [
      { timestamp: 0, action: play },
      { timestamp: 5000, action: { type: 'stopAction' } },
    ];
    expect(parseSchedule(JSON.stringify(schedule))).toEqual({ schedule });
    expect(parseSchedule('[]')).toEqual({ schedule: [] });
  });

  it.each([
    ['', /^Not valid JSON: /],
    ['[{]', /^Not valid JSON: /],
    ['null', /^Not a list/],
    ['{"timestamp": 0}', /^Not a list/],
    ['[null]', /^Entry 1 is not an object/],
    [JSON.stringify([{ timestamp: 0, action: play }, 5]), /^Entry 2 is not/],
    [JSON.stringify([{ action: play }]), /^Entry 1: "timestamp"/],
    [JSON.stringify([{ timestamp: '5', action: play }]), /"timestamp"/],
    ['[{"timestamp": 1e999, "action": {"type": "x"}}]', /"timestamp"/],
    ['[{"timestamp": 0}]', /^Entry 1: "action"/],
    ['[{"timestamp": 0, "action": "playAction"}]', /"action"/],
    ['[{"timestamp": 0, "action": {}}]', /"action"/],
  ])('says what is wrong with %s', (text, error) => {
    expect(parseSchedule(text)).toEqual({
      error: expect.stringMatching(error) as string,
    });
  });
});
