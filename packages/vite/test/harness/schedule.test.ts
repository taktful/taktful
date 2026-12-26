// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ObjectSchema } from '../../src/harness/form/schema.ts';
import { problemsOf } from '../../src/harness/form/problems.ts';
import {
  entryText,
  scheduleSchema,
  storedSchedule,
  unwrapSchedule,
  wrapSchedule,
} from '../../src/harness/schedule.ts';
import {
  button,
  click,
  control,
  form,
  pick,
  row,
  sent,
  text,
  type,
} from './form-page.ts';

const play = { type: 'playAction', params: {} };
const stop = { type: 'stopAction', params: {} };

describe('the schedule in the form and on the wire', () => {
  it('is a list in an object, and the list again', () => {
    const schedule = [
      { timestamp: 0, action: play, v_note: 'kept' },
      { timestamp: 5000, action: { type: 'stopAction' } },
    ];
    expect(unwrapSchedule(wrapSchedule(schedule))).toEqual({ schedule });
    expect(unwrapSchedule(wrapSchedule([]))).toEqual({ schedule: [] });
  });

  it.each([
    [undefined, /^Not a list/],
    [null, /^Not a list/],
    [{ timestamp: 0 }, /^Not a list/],
    [[null], /^Row 1 is not an object/],
    [[{ timestamp: 0, action: play }, 5], /^Row 2 is not/],
    [[{ action: play }], /^Row 1: "timestamp"/],
    [[{ timestamp: '5', action: play }], /"timestamp"/],
    [[{ timestamp: Infinity, action: { type: 'x' } }], /"timestamp"/],
    [[{ timestamp: 0 }], /^Row 1: "action"/],
    [[{ timestamp: 0, action: 'playAction' }], /"action"/],
    [[{ timestamp: 0, action: {} }], /"action"/],
  ])('says what is wrong with %j', (schedule, error) => {
    expect(unwrapSchedule({ schedule })).toEqual({
      error: expect.stringMatching(error) as string,
    });
  });

  it('is read from the store, but for one that is none', () => {
    expect(storedSchedule('[]')).toEqual([]);
    for (const wrong of [undefined, '', '[', '{}', '[null]']) {
      expect(storedSchedule(wrong)).toBeUndefined();
    }
  });
});

describe('scheduleSchema()', () => {
  const found = (schema: ObjectSchema, ...schedule: unknown[]) =>
    problemsOf(schema, wrapSchedule(schedule), { kind: 'schedule' }).map(
      ({ path }) => path.slice(1).join('/')
    );

  it('takes each of the actions of OGraf', () => {
    const actions = [
      play,
      { type: 'playAction', params: { goto: 2, skipAnimation: true } },
      { type: 'playAction', params: { delta: -1 } },
      stop,
      { type: 'updateAction', params: { data: { name: 'Ada' } } },
      { type: 'customAction', params: { id: 'flash', payload: { a: 1 } } },
      { type: 'customAction', params: { id: 'flash', payload: null } },
    ];
    const schedule = actions.map((action, i) => ({
      timestamp: i * 0.5 - 1,
      action,
    }));
    expect(found(scheduleSchema(['flash']), ...schedule)).toEqual([]);
  });

  it('finds what is wrong at its field, with nothing converted or filled in', () => {
    expect(
      found(
        scheduleSchema(['flash']),
        { timestamp: '500', action: play },
        { timestamp: 0, action: { type: 'fly', params: {} } },
        { timestamp: 0, action: { type: 'playAction', params: { goto: 'x' } } },
        { action: { type: 'customAction', params: { id: 'gone' } } }
      ).sort()
    ).toEqual([
      '0/timestamp',
      '1/action/type',
      '2/action/params/goto',
      '3/action/params/id',
      '3/timestamp',
    ]);
  });

  it('has custom actions only for a graphic with some', () => {
    const custom = {
      timestamp: 0,
      action: { type: 'customAction', params: {} },
    };
    expect(found(scheduleSchema(['flash']), custom)).toEqual([]);
    expect(found(scheduleSchema([]), custom)).toEqual(['0/action/type']);
    expect(JSON.stringify(scheduleSchema([]))).not.toContain('customAction');
  });
});

it('entryText() is the time and the action', () => {
  expect(entryText({ timestamp: 500, action: play })).toBe(
    '500 ms · playAction'
  );
  const flash = { type: 'customAction', params: { id: 'flash' } };
  expect(entryText({ timestamp: 0, action: flash })).toBe(
    '0 ms · customAction flash'
  );
  expect(entryText({ action: stop })).toBe('stopAction');
  expect(entryText(null)).toBe('');
});

describe('the form of a schedule', () => {
  const open = (...schedule: unknown[]) =>
    form(scheduleSchema(['flash']), wrapSchedule(schedule), undefined, {
      kind: 'schedule',
      rowText: entryText,
      // Room for any table.
      width: () => 5000,
    });

  it('is a card for each action, with its params folded', () => {
    open({ timestamp: 500, action: play }, { timestamp: 5000, action: stop });
    expect(document.querySelector('table, .table')).toBeNull();
    expect(text(row('schedule/0'))).toContain('500 ms · playAction');
    expect(text(row('schedule/1'))).toContain('5000 ms · stopAction');
    const folds = [...row('schedule/0').querySelectorAll('details')];
    expect(
      folds.map((el) => [
        el.closest<HTMLElement>('.field')!.dataset.key,
        el.open,
      ])
    ).toEqual([
      ['0', true],
      ['params', false],
    ]);
  });

  it('edits the params of an action', () => {
    const built = open({ timestamp: 500, action: play });
    const params = 'schedule/0/action/params';
    type(control<HTMLInputElement>(`${params}/goto`), '2');
    type(control<HTMLTextAreaElement>(`${params}/payload`), '{"a": 1}');
    built.read({ apply: true });
    expect(sent(built)).toEqual(
      wrapSchedule([
        {
          timestamp: 500,
          action: {
            type: 'playAction',
            params: { goto: 2, payload: { a: 1 } },
          },
        },
      ])
    );
    const kind = control<HTMLSelectElement>('schedule/0/action/type');
    pick(
      kind,
      [...kind.options].find((o) => o.textContent === 'customAction')!.value
    );
    expect(entryText((sent(built).schedule as unknown[])[0])).toBe(
      '500 ms · customAction'
    );
    expect(text(row('schedule/0'))).toContain('500 ms · customAction');
  });

  it('adds one that is right as it is', () => {
    const built = open();
    click('schedule', 'add');
    expect(sent(built)).toEqual(wrapSchedule([{ timestamp: 0, action: play }]));
    expect(
      document.querySelector<HTMLElement>('.counted-problems')!.hidden
    ).toBe(true);
  });

  it('says where text is unfinished with the names the form has', () => {
    open(
      { timestamp: 500, action: play },
      { timestamp: 5000, action: { ...stop } }
    );
    type(control<HTMLInputElement>('schedule/1/timestamp'), '5s');
    expect(text(document.querySelector('.held-back')!)).toBe(
      'Held back: Actions (Row 2 · Time (ms): not a number)'
    );
  });

  it('has no null to send, and says nothing of what the graphic will do', () => {
    open({ timestamp: '500', action: play });
    expect(document.body.textContent).not.toContain('Send null');
    // Required, so not to be left out either.
    const unset = [
      ...document.querySelectorAll<HTMLElement>('[data-part="unset"]'),
    ];
    expect(
      unset.map((el) => el.closest<HTMLElement>('.field')!.dataset.key)
    ).not.toContain('schedule');
    expect(button('1 problem')).toBeDefined();
    expect(text(row('schedule/0/timestamp'))).toContain('must be number');
    expect(text(document.querySelector('.foot')!)).not.toContain('graphic');
  });
});
