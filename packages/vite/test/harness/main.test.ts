// @vitest-environment happy-dom
import { defineGraphic, Type } from '@taktful/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOT_LISTED_PATH, PROBLEMS_PATH } from '../../src/dev-paths.ts';
import * as renderer from '../../src/renderer.ts';

// The whole page: main.ts runs when it is imported, on graphics made here.

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

type Method = (params: never) => unknown;
/** A graphic whose calls are recorded, with its methods as given. */
function graphic(
  id: string,
  methods: Record<string, Method> = {},
  { stepCount = 1, supportsNonRealTime = false } = {}
) {
  const calls: [method: string, params: unknown][] = [];
  const answers: Record<string, Method> = {
    load: () => ({ statusCode: 200 }),
    dispose: () => ({ statusCode: 200 }),
    playAction: ({ goto = 0 }: { goto?: number }) => ({
      statusCode: 200,
      currentStep: goto,
    }),
    stopAction: () => ({ statusCode: 200 }),
    updateAction: () => ({ statusCode: 200 }),
    customAction: () => ({ statusCode: 200 }),
    goToTime: () => undefined,
    setActionsSchedule: () => undefined,
    ...methods,
  };
  class Element extends HTMLElement {}
  for (const [method, answer] of Object.entries(answers)) {
    if (!answer) continue;
    Object.assign(Element.prototype, {
      async [method](this: HTMLElement, params: never) {
        calls.push([method, params]);
        if (method === 'load') this.textContent = id;
        return answer(params);
      },
    });
  }
  const manifest = {
    id,
    name: id.toUpperCase(),
    stepCount,
    supportsRealTime: true,
    supportsNonRealTime,
    customActions: [{ id: 'flash', name: 'Flash' }],
    schema: Type.Object({ name: Type.String({ default: id }) }),
  };
  return {
    id,
    calls,
    /** The params of each call of `method`. */
    of: (method: string) =>
      calls.filter(([name]) => name === method).map(([, params]) => params),
    descriptor: vi.fn(async () => defineGraphic(manifest)),
    main: vi.fn(async (): Promise<CustomElementConstructor> => Element),
  };
}
type Graphic = ReturnType<typeof graphic>;

const $ = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.panel button')].find(
    (el) => el.textContent.trim() === label
  )!;
const title = () => $('.panel h1')?.textContent;
const canvas = () => $('.canvas').textContent;
const picker = () => $<HTMLSelectElement>('.panel header select');
const nameField = () => $<HTMLInputElement>('.field[data-key="name"] input');
const change = (el: HTMLElement, value: string, type = 'change') => {
  (el as HTMLInputElement).value = value;
  el.dispatchEvent(new Event(type));
};
const pick = (id: string) => change(picker(), id);
const setting = (label: string) =>
  [...document.querySelectorAll('.panel label')]
    .find((el) => el.textContent.trim().startsWith(label))!
    .querySelector<HTMLSelectElement | HTMLInputElement>('select, input')!;
/** The log, oldest first: `method result`, a failed call with `!` before. */
const log = () =>
  [...document.querySelectorAll('.log li')].reverse().map((li) => {
    const method = li.querySelector('code')!.textContent.split('(')[0]!;
    const result = li.querySelector('.result')!.textContent;
    return `${li.classList.contains('failed') ? '!' : ''}${method} ${result}`.trim();
  });
const record = (id: string) =>
  JSON.parse(sessionStorage.getItem(`taktful:${id}`) ?? 'null') as unknown;
const inUrl = () => new URLSearchParams(location.search).get('graphic');
/** Lets what is ready to run, run. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

async function open(graphics: Graphic[], query = '') {
  vi.resetModules();
  vi.doMock('virtual:taktful/graphics', () => ({ default: graphics }));
  // One for all tests: it counts the tags it defines, which stay defined.
  vi.doMock('../../src/renderer.ts', () => renderer);
  document.body.replaceChildren();
  history.replaceState(null, '', `/${query}`);
  await import('../../src/harness/main.ts');
  await settle();
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no dev server')));
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a graphic the URL asks for', () => {
  it('that the project does not have falls back to the first, with a note until another is picked', async () => {
    // Set for an edit's reload, and on air: not put back, it was not asked for.
    sessionStorage.setItem('taktful:edit-reload', '1');
    sessionStorage.setItem('taktful:a', '{"onAir":true,"step":0}');
    const a = graphic('a');
    await open([a, graphic('b')], '?graphic=gone');
    const note = $('.panel .note');
    expect(title()).toBe('A');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe(
      'No graphic "gone" in this project. Showing a.'
    );
    expect(canvas()).toBe('a');
    expect(a.of('playAction')).toEqual([]);

    pick('b');
    await settle();
    expect(title()).toBe('B');
    expect($('.panel .note').hidden).toBe(true);
    expect(inUrl()).toBe('b');
  });

  it('that the project does not have stays in the URL until another is picked, so a reload finds it once it is there', async () => {
    await open([graphic('a'), graphic('b')], '?graphic=gone');
    expect(inUrl()).toBe('gone');
    change(setting('Resolution'), '1280x720');
    await settle();
    expect(title()).toBe('A');
    expect($('.panel .note').hidden).toBe(false);
    expect(inUrl()).toBe('gone');

    await open([graphic('a'), graphic('gone')], location.search);
    expect(title()).toBe('GONE');
    expect($('.panel .note').hidden).toBe(true);
    pick('a');
    await settle();
    expect(inUrl()).toBe('a');
  });

  it('that it has, or none asked for, shows no note', async () => {
    for (const [query, shown] of [
      ['?graphic=b', 'B'],
      ['', 'A'],
      ['?graphic=', 'A'],
    ] as const) {
      await open([graphic('a'), graphic('b')], query);
      expect(title()).toBe(shown);
      expect($('.panel .note').hidden).toBe(true);
    }
  });

  it('says there are no graphics when there are none', async () => {
    await open([], '?graphic=a');
    expect($('.panel').textContent).toContain('No graphics.');
  });
});

describe('a graphic whose panel cannot be built', () => {
  /** The harness throws the error again, for the console. */
  const thrown: unknown[] = [];
  const keep = (error: unknown) => void thrown.push(error);
  let others: NodeJS.UnhandledRejectionListener[] = [];
  beforeEach(() => {
    thrown.length = 0;
    others = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', keep);
    const json: Record<string, unknown> = {
      [PROBLEMS_PATH]: { bad: ['the checks stopped: no title'] },
      [NOT_LISTED_PATH]: [
        { folder: 'src/crash', kind: 'import', why: 'no data' },
      ],
    };
    vi.stubGlobal('fetch', async (path: string) => ({
      json: async () => json[path],
    }));
  });
  afterEach(() => {
    process.off('unhandledRejection', keep);
    for (const other of others) process.on('unhandledRejection', other);
  });

  const nothing = {
    type: 'object',
    properties: { title: null },
  } as unknown as ReturnType<typeof Type.Object>;
  const base = { id: 'bad', name: 'BAD', schema: Type.Object({}) };
  const descriptors = {
    'a manifest that does not import': () => Promise.reject(new Error('no')),
    'a schema no form can be built from': async () =>
      defineGraphic({ ...base, schema: nothing }),
    // Built after the data form.
    'such a schema for an action': async () =>
      defineGraphic({
        ...base,
        customActions: [{ id: 'flash', name: 'Flash', schema: nothing }],
      }),
    // Written by hand: the manifest can't be made.
    'a part missing': async () => ({ id: 'bad' }) as never,
  };

  it.each(Object.entries(descriptors))(
    'keeps the picker, the problems and the folders not listed: %s',
    async (_, descriptor) => {
      const bad = graphic('bad');
      bad.descriptor.mockImplementation(descriptor as never);
      // Asked for one it has not: the first, which fails, with the note.
      await open([bad, graphic('b')], '?graphic=gone');
      const text = () => $('.panel').textContent;
      expect(text()).toContain('Cannot read the manifest of bad: ');
      expect($('.panel .note').hidden).toBe(false);
      expect($('.panel .problems').hidden).toBe(false);
      expect(text()).toContain('the checks stopped: no title');
      expect(text()).toContain('src/crash: no data');
      expect(thrown).toHaveLength(1);
      expect(bad.main).not.toHaveBeenCalled();
      expect(inUrl()).toBe('gone');

      pick('b');
      await settle();
      expect(title()).toBe('B');
      expect(canvas()).toBe('b');
      expect(inUrl()).toBe('b');
      expect($('.panel .note').hidden).toBe(true);
      expect($('.panel .problems').hidden).toBe(true);
      expect(text()).toContain('src/crash: no data');
      expect(thrown).toHaveLength(1);
    }
  );

  it('shows the folders not listed with no graphic listed', async () => {
    await open([]);
    expect($('.panel').textContent).toContain('No graphics.');
    expect($('.panel').textContent).toContain('src/crash: no data');
  });
});

describe('the outcome of a call', () => {
  it('is in the log: done, refused, thrown, missing; all but the first failed', async () => {
    const a = graphic('a', {
      updateAction: () => ({ statusCode: 400, statusMessage: 'no' }),
      stopAction: () => Promise.reject(new Error('broke')),
      customAction: undefined as never,
    });
    await open([a]);
    for (const label of ['Play', 'Update', 'Stop', 'Flash']) {
      button(label).click();
      await settle();
    }
    expect(log()).toEqual([
      'load {"statusCode":200}',
      'playAction {"statusCode":200,"currentStep":0}',
      '!updateAction {"statusCode":400,"statusMessage":"no"}',
      '!stopAction threw Error: broke',
      '!customAction not implemented',
    ]);
  });

  it('counts a result of nothing as a success, and one that is not JSON does not break the log', async () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const a = graphic('a', { updateAction: () => undefined, load: () => loop });
    await open([a]);
    button('Update').click();
    await settle();
    expect(log()).toEqual(['load [object Object]', 'updateAction']);
  });

  it('decides what is stored: on air after a play that succeeds, off air after such a stop', async () => {
    let status = 409;
    const a = graphic('a', {
      playAction: () => ({ statusCode: status, currentStep: 0 }),
      stopAction: () => ({ statusCode: status }),
    });
    await open([a]);
    const press = async (label: string) => {
      button(label).click();
      await settle();
      return record('a');
    };
    expect(await press('Play')).toBeNull();
    status = 200;
    expect(await press('Play')).toEqual({ onAir: true, step: 0 });
    status = 500;
    expect(await press('Stop')).toEqual({ onAir: true, step: 0 });
    status = 200;
    expect(await press('Stop')).toEqual({ onAir: false });
  });
});

describe('picking another graphic', () => {
  it('while its manifest is imported, disables the controls of the one before, the picker aside', async () => {
    const a = graphic('a');
    const b = graphic('b');
    const manifest = deferred();
    const descriptor = b.descriptor.getMockImplementation()!;
    b.descriptor.mockImplementation(() => manifest.promise.then(descriptor));
    await open([a, b]);
    setting('Update on change').click();
    pick('b');

    // At once, before anything is awaited.
    expect(title()).toBe('A');
    const controls = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.panel :is(button, input, select, textarea)'
      ),
    ];
    expect(controls.filter((el) => !el.disabled)).toEqual([picker()]);
    // An edit that gets in all the same goes to neither graphic.
    change(nameField(), 'for a', 'input');
    await settle();
    expect(a.of('updateAction')).toEqual([]);
    expect(record('a')).toBeNull();
    expect(record('b')).toBeNull();

    manifest.resolve();
    await settle();
    expect(title()).toBe('B');
    expect(canvas()).toBe('b');
    expect(nameField().disabled).toBe(false);
    expect(button('Play').disabled).toBe(false);
    expect(a.of('dispose')).toHaveLength(1);
  });

  it('while the one before still loads: its load ends in nothing, and calls go to the new one', async () => {
    const loading = deferred();
    const a = graphic('a', {
      load: () => loading.promise.then(() => ({ statusCode: 200 })),
    });
    const b = graphic('b');
    await open([a, b]);
    expect(a.of('load')).toHaveLength(1);
    expect(button('Play').disabled).toBe(true);
    pick('b');
    await settle();
    expect(canvas()).toBe('b');

    loading.resolve();
    await settle();
    // Unmounted, with the new one untouched.
    expect(a.of('dispose')).toHaveLength(1);
    expect(b.of('dispose')).toHaveLength(0);
    expect(canvas()).toBe('b');
    expect($('.canvas').childElementCount).toBe(1);
    expect(log()).toEqual(['load {"statusCode":200}']);

    button('Play').click();
    change(nameField(), 'Kim', 'input');
    button('Update').click();
    await settle();
    expect(b.of('updateAction')).toMatchObject([{ data: { name: 'Kim' } }]);
    expect(record('a')).toBeNull();
    expect(record('b')).toEqual({
      onAir: true,
      step: 0,
      data: { name: 'Kim' },
    });
  });

  it('while the one before still loads, and that load then fails: cleaned up, nothing said', async () => {
    const loading = deferred();
    const a = graphic('a', { load: () => loading.promise });
    await open([a, graphic('b')]);
    pick('b');
    await settle();
    loading.reject(new Error('too late'));
    await settle();
    expect(a.of('dispose')).toHaveLength(1);
    expect($('.canvas').childElementCount).toBe(1);
    expect(log()).toEqual(['load {"statusCode":200}']);
    expect(errors).not.toHaveBeenCalled();
    expect(button('Play').disabled).toBe(false);
  });

  it('while the module of the one before is imported: it is never made', async () => {
    const module = deferred();
    const a = graphic('a');
    const main = a.main.getMockImplementation()!;
    a.main.mockImplementation(() => module.promise.then(main));
    await open([a, graphic('b')]);
    pick('b');
    await settle();
    module.resolve();
    await settle();
    expect(a.calls).toEqual([]);
    expect(canvas()).toBe('b');
  });

  it('twice, the first slow or failing: the panel is the last one’s', async () => {
    for (const fails of [false, true]) {
      const manifest = deferred();
      const b = graphic('b');
      const descriptor = b.descriptor.getMockImplementation()!;
      b.descriptor.mockImplementation(() => manifest.promise.then(descriptor));
      await open([graphic('a'), b, graphic('c')]);
      pick('b');
      pick('c');
      await settle();
      if (fails) manifest.reject(new Error('broken'));
      else manifest.resolve();
      await settle();
      expect(title()).toBe('C');
      expect(canvas()).toBe('c');
      expect(b.main).not.toHaveBeenCalled();
    }
  });

  it('while the one before leaves slowly: the canvas is the last one’s', async () => {
    const leaving = deferred();
    const a = graphic('a', { dispose: () => leaving.promise });
    const b = graphic('b');
    await open([a, b, graphic('c')]);
    pick('b');
    await settle();
    pick('c');
    await settle();
    expect(canvas()).toBe('c');
    leaving.resolve();
    await settle();
    expect(canvas()).toBe('c');
    expect(b.calls).toEqual([]);
  });

  it('goes on when the one before throws as it leaves', async () => {
    const a = graphic('a', {
      dispose: () => Promise.reject(new Error('stuck')),
    });
    await open([a, graphic('b')]);
    pick('b');
    await settle();
    expect(canvas()).toBe('b');
    expect(button('Play').disabled).toBe(false);
    expect(errors).toHaveBeenCalledWith(new Error('stuck'));
  });

  it('while the one before plays: the answer is logged as its, and stored for neither', async () => {
    const playing = deferred();
    const a = graphic('a', {
      playAction: () =>
        playing.promise.then(() => ({ statusCode: 200, currentStep: 0 })),
    });
    await open([a, graphic('b')]);
    button('Play').click();
    pick('b');
    await settle();
    playing.resolve();
    await settle();
    expect(log().at(-1)).toBe(
      'a: playAction {"statusCode":200,"currentStep":0}'
    );
    expect(record('a')).toBeNull();
    expect(record('b')).toBeNull();
  });
});

describe('while a graphic is put back on air', () => {
  it('no call gets in before it is: not a button, not an edit with Update on change', async () => {
    const restoring = deferred();
    let hold = false;
    const a = graphic('a', {
      playAction: async () => {
        if (hold) await restoring.promise;
        return { statusCode: 200, currentStep: 0 };
      },
    });
    await open([a]);
    button('Play').click();
    setting('Update on change').click();
    await settle();
    hold = true;
    change(setting('Shadow root'), 'open');
    await settle();
    expect(a.of('playAction').at(-1)).toEqual({ goto: 0, skipAnimation: true });

    for (const label of ['Play', 'Stop', 'Update', 'Flash']) {
      expect(button(label).disabled, label).toBe(true);
    }
    // The send goes through the check the buttons and shortcuts do.
    change(nameField(), 'Kim', 'input');
    await settle();
    expect(a.of('updateAction')).toEqual([]);
    expect(log().at(-1)).toBe('!updateAction not mounted');

    restoring.resolve();
    await settle();
    expect(button('Update').disabled).toBe(false);
    change(nameField(), 'Alex', 'input');
    await settle();
    expect(a.of('updateAction')).toMatchObject([{ data: { name: 'Alex' } }]);
  });

  it('and picking another then leaves the new one off air', async () => {
    sessionStorage.setItem('taktful:edit-reload', '1');
    sessionStorage.setItem('taktful:a', '{"onAir":true,"step":0}');
    const restoring = deferred();
    const a = graphic('a', { playAction: () => restoring.promise });
    const b = graphic('b');
    await open([a, b]);
    expect(a.of('playAction')).toHaveLength(1);
    pick('b');
    await settle();
    restoring.resolve();
    await settle();
    expect(b.of('playAction')).toEqual([]);
    expect(button('Play').disabled).toBe(false);
  });
});

describe('a load that fails', () => {
  it('is logged, with nothing mounted, and with storage blocked the data is kept for the next', async () => {
    vi.spyOn(globalThis, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    let fails = false;
    const a = graphic('a', {
      load: () => {
        if (fails) throw new Error('no picture');
        return { statusCode: 200 };
      },
    });
    await open([a]);
    change(nameField(), 'Kim', 'input');
    button('Update').click();
    await settle();

    fails = true;
    change(setting('Resolution'), '1280x720');
    await settle();
    expect(a.of('load').at(-1)).toMatchObject({ data: { name: 'Kim' } });
    expect(log().at(-1)).toBe('!load threw Error: no picture');
    expect($('.canvas').childElementCount).toBe(0);
    expect(button('Update').disabled).toBe(true);
    expect(button('Reload').disabled).toBe(false);
    // The panel was drawn again: the form has what was written.
    expect(nameField().value).toBe('Kim');

    fails = false;
    button('Reload').click();
    await settle();
    expect(a.of('load').at(-1)).toMatchObject({ data: { name: 'Kim' } });
    expect(canvas()).toBe('a');
    expect(button('Update').disabled).toBe(false);
  });

  it('by answering so does not put it on air', async () => {
    sessionStorage.setItem('taktful:edit-reload', '1');
    sessionStorage.setItem('taktful:a', '{"onAir":true,"step":0}');
    const a = graphic('a', { load: () => ({ statusCode: 400 }) });
    await open([a]);
    expect(log()).toEqual(['!load {"statusCode":400}']);
    expect(a.of('playAction')).toEqual([]);
  });

  it('for its module logs that', async () => {
    const a = graphic('a');
    a.main.mockRejectedValue(new Error('404'));
    await open([a]);
    expect(log()).toEqual(['!load threw Error: 404']);
    expect(title()).toBe('A');
  });
});

describe('non-real time', () => {
  const nonRealTime = (id: string, methods: Record<string, Method> = {}) =>
    graphic(id, methods, { supportsNonRealTime: true });
  const text = () => $<HTMLTextAreaElement>('.panel textarea');
  const slider = () => $<HTMLInputElement>('.panel input[type="range"]');
  const times = (g: Graphic) =>
    g.of('goToTime').map((p) => (p as { timestamp: number }).timestamp);

  it('a schedule of the wrong shape is an error at its field, neither stored nor sent', async () => {
    const a = nonRealTime('a');
    await open([a], '?render=non-realtime');
    const stored = record('a');
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    const error = $('#schedule-error');
    expect(error.hidden).toBe(true);
    expect(text().getAttribute('aria-describedby')).toBe(error.id);

    for (const [wrong, says] of [
      ['{}', 'Not a list'],
      ['[null]', 'Entry 1 is not an object'],
      ['[', 'Not valid JSON'],
    ] as const) {
      change(text(), wrong, 'input');
      expect(error.hidden).toBe(true);
      button('Apply').click();
      await settle();
      expect(error.hidden).toBe(false);
      expect(error.textContent).toContain(says);
      expect(text().getAttribute('aria-invalid')).toBe('true');
    }
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    expect(record('a')).toEqual(stored);

    change(text(), '[]', 'input');
    expect(text().hasAttribute('aria-invalid')).toBe(false);
    button('Apply').click();
    await settle();
    expect(a.of('setActionsSchedule').at(-1)).toEqual({ schedule: [] });
    expect(record('a')).toEqual({ schedule: '[]' });
  });

  it('a seek asked for before another graphic is picked never reaches the new one', async () => {
    const first = deferred();
    const a = nonRealTime('a', {
      goToTime: ({ timestamp }: { timestamp: number }) =>
        timestamp === 1000 ? first.promise : undefined,
    });
    const b = nonRealTime('b');
    await open([a, b], '?render=non-realtime');
    change(slider(), '1000', 'input');
    change(slider(), '2000', 'input');
    await settle();
    expect(times(a)).toEqual([0, 1000]);
    pick('b');
    await settle();
    expect(slider().disabled || text().disabled).toBe(false);
    // Not held up by the seek the one before has not answered.
    expect(times(b)).toEqual([2000]);
    first.resolve();
    await settle();
    expect(times(a)).toEqual([0, 1000]);
    expect(times(b)).toEqual([2000]);
  });

  it('a schedule set after another graphic is picked is not followed by a seek', async () => {
    const setting = deferred();
    const manifest = deferred();
    const a = nonRealTime('a', { setActionsSchedule: () => setting.promise });
    const b = nonRealTime('b');
    const descriptor = b.descriptor.getMockImplementation()!;
    b.descriptor.mockImplementation(() => manifest.promise.then(descriptor));
    await open([a, b], '?render=non-realtime');
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    pick('b');
    // While b's manifest is imported, with a still in the canvas.
    setting.resolve();
    await settle();
    expect(canvas()).toBe('a');
    expect(times(a)).toEqual([]);
    expect(slider().disabled).toBe(true);

    manifest.resolve();
    await settle();
    expect(canvas()).toBe('b');
    expect(times(a)).toEqual([]);
    expect(times(b)).toEqual([0]);
    expect(slider().disabled).toBe(false);
  });

  it('no seek gets in before the schedule is set, and the slider is disabled until then', async () => {
    const setting = deferred();
    const a = nonRealTime('a', { setActionsSchedule: () => setting.promise });
    await open([a], '?render=non-realtime');
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    expect(slider().disabled).toBe(true);
    // One that gets in all the same.
    slider().dispatchEvent(new Event('input'));
    await settle();
    expect(times(a)).toEqual([]);

    setting.resolve();
    await settle();
    // The one that follows the schedule.
    expect(times(a)).toEqual([0]);
    expect(slider().disabled).toBe(false);
    change(slider(), '1234', 'input');
    await settle();
    expect(times(a)).toEqual([0, 1234]);
  });

  it('a seek that fails is logged and stops the playback, and the next one runs', async () => {
    const a = nonRealTime('a', {
      goToTime: ({ timestamp }: { timestamp: number }) => {
        if (timestamp > 0 && timestamp < 1000) throw new Error('no frame');
      },
    });
    await open([a], '?render=non-realtime');
    button('Play').click();
    await vi.waitFor(() =>
      expect(log().at(-1)).toBe('!goToTime threw Error: no frame')
    );
    expect(button('Play')).toBeTruthy();
    change(slider(), '3000', 'input');
    await settle();
    expect(times(a).at(-1)).toBe(3000);
  });

  it('playback stops when another graphic is picked, or this one reloaded', async () => {
    const a = nonRealTime('a');
    const b = nonRealTime('b');
    await open([a, b], '?render=non-realtime');
    const played = async (g: Graphic) => {
      const before = times(g).length;
      await vi.waitFor(() =>
        expect(times(g).length).toBeGreaterThan(before + 1)
      );
    };
    const still = async (g: Graphic) => {
      const before = times(g).length;
      await new Promise((r) => setTimeout(r, 80));
      expect(times(g).length).toBe(before);
    };
    button('Play').click();
    await played(a);
    button('Reload').click();
    await settle();
    expect(button('Pause')).toBeUndefined();
    await still(a);

    button('Play').click();
    await played(a);
    pick('b');
    await settle();
    expect(button('Pause')).toBeUndefined();
    await still(b);
    // And the button starts it, on the new one, at the first click.
    button('Play').click();
    await played(b);
    button('Pause').click();
    await settle();
    await still(b);
  });
});
