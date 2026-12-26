// @vitest-environment happy-dom
import {
  defineGraphic,
  Type,
  type TObject,
  type TSchema,
} from '@taktful/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOT_LISTED_PATH,
  PROBLEMS_PATH,
  type ProblemsSnapshot,
} from '../../src/dev-paths.ts';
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
  {
    stepCount = 1,
    supportsNonRealTime = false,
    fields = {} as Record<string, TSchema>,
    /** What the schema asks of the fields together. */
    rules = {} as Record<string, unknown>,
    payload = undefined as TObject | undefined,
  } = {}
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
    customActions: [{ id: 'flash', name: 'Flash', schema: payload }],
    schema: Type.Object(
      { name: Type.String({ default: id }), ...fields },
      rules
    ),
  };
  return {
    id,
    name: manifest.name,
    folder: `src/${id}`,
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
const picker = () => $<HTMLInputElement>('.picker input');
const nameField = () => $<HTMLInputElement>('.field[data-key="name"] input');
const change = (el: HTMLElement, value: string, type = 'change') => {
  (el as HTMLInputElement).value = value;
  el.dispatchEvent(new Event(type));
};
const pick = (id: string) => {
  change(picker(), id, 'input');
  press(picker(), { key: 'Enter' });
};
const setting = (label: string) =>
  [...document.querySelectorAll('.panel label')]
    .find((el) => el.textContent.trim().startsWith(label))!
    .querySelector<HTMLSelectElement | HTMLInputElement>('select, input')!;
/** What the dev server answers with: the problems and warnings, by id. */
const checked = (
  problems: Record<string, string[]>,
  warnings: Record<string, string[]> = {}
): ProblemsSnapshot => ({
  revision: 1,
  graphics: Object.fromEntries(
    Object.entries(problems).map(([id, found]) => [
      id,
      { problems: found, warnings: warnings[id] ?? [] },
    ])
  ),
});
/** The log, oldest first: `method mark result`, `!` before a failed call. */
const log = () =>
  [...document.querySelectorAll('.log li')].reverse().map((li) => {
    const method = li.querySelector('code')!.textContent.split('(')[0]!;
    const how = [...li.querySelectorAll('.outcome, .result')]
      .map((el) => el.textContent)
      .filter(Boolean);
    return `${li.classList.contains('failed') ? '!' : ''}${[method, ...how].join(' ')}`;
  });
const record = (id: string) =>
  JSON.parse(sessionStorage.getItem(`taktful:${id}`) ?? 'null') as unknown;
const inUrl = () => new URLSearchParams(location.search).get('graphic');
// The page's timers run only when a test has them (rest()).
const wait = setTimeout;
/** Lets what is ready to run, run. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => wait(r, 0));
};
/** Lets the typing rest, so it is sent and stored. */
const rest = async () => {
  vi.advanceTimersByTime(200);
  await settle();
};

const dataForm = () =>
  [...document.querySelectorAll<HTMLElement>('.panel .form')].at(-1)!;
/** The control of a data field, or another part of its row. */
const part = <T extends HTMLElement = HTMLInputElement>(
  key: string,
  name = 'control'
) =>
  dataForm().querySelector<T>(
    `.field[data-key="${key}"] [data-part="${name}"]`
  )!;
const type = (key: string, text: string) => change(part(key), text, 'input');
const mark = (key: string) => {
  const el = dataForm().querySelector<HTMLElement>(
    `.field[data-key="${key}"] .mark`
  )!;
  return el.hidden ? '' : el.textContent;
};
/** The line under a form. */
const status = (form = dataForm()) =>
  form.querySelector('[role="status"]')!.textContent;
const press = (el: HTMLElement, init: KeyboardEventInit) =>
  el.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  );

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

/** Loads the page again, as the user or Vite does. */
async function reload(graphics: Graphic[]) {
  leave();
  await open(graphics, location.search);
}
/** What the page last opened does when it is left. */
let leave: () => void;

/** What the pages opened in a test listen to on the window. */
const listening: [type: string, listener: () => void][] = [];

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  leave = () => {};
  const listen = window.addEventListener.bind(window);
  vi.spyOn(globalThis, 'addEventListener').mockImplementation(
    (type: string, listener: unknown) => {
      if (type === 'pagehide') leave = listener as () => void;
      else {
        listen(type, listener as () => void);
        listening.push([type, listener as () => void]);
      }
    }
  );
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no dev server')));
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  for (const [type, listener] of listening.splice(0)) {
    window.removeEventListener(type, listener);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a graphic the URL asks for', () => {
  it('that the project does not have falls back to the first, with a note until another is picked', async () => {
    // Set for an edit's reload, and on air: not put back, it was not asked for.
    sessionStorage.setItem('taktful/edit-reload', '1');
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
  beforeEach(() => {
    const json: Record<string, unknown> = {
      [PROBLEMS_PATH]: checked({ bad: ['the checks stopped: no title'] }),
      [NOT_LISTED_PATH]: [
        { folder: 'src/crash', kind: 'import', why: 'no data' },
      ],
    };
    vi.stubGlobal('fetch', async (path: string) => ({
      json: async () => json[path],
    }));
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
      // In the console with its stack, and not in the log as a page error.
      expect(errors).toHaveBeenCalledTimes(1);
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
      expect(errors).toHaveBeenCalledTimes(1);
      expect(log().join()).not.toContain('page error');
    }
  );

  it('leaves nothing in the canvas: not the graphic before it, nor itself as it was before', async () => {
    const [a, bad] = [graphic('a'), graphic('bad')];
    await open([a, bad]);
    const readable = bad.descriptor.getMockImplementation()!;
    const broken = () => Promise.reject(new Error('no'));
    bad.descriptor.mockImplementation(broken);
    pick('bad');
    await settle();
    const text = () => $('.panel').textContent;
    expect(text()).toContain('Cannot read the manifest of bad: ');
    expect($('.canvas').childElementCount).toBe(0);
    expect(a.of('dispose')).toHaveLength(1);

    pick('a');
    bad.descriptor.mockImplementation(readable);
    pick('bad');
    await settle();
    expect(canvas()).toBe('bad');
    bad.descriptor.mockImplementation(broken);
    change(setting('Resolution'), '1280x720');
    await settle();
    expect(text()).toContain('Cannot read the manifest of bad: ');
    expect($('.canvas').childElementCount).toBe(0);
    expect(bad.of('dispose')).toHaveLength(1);
  });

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
      '!updateAction status 400 no',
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

describe('the picker', () => {
  it('stays, with the focus and what is typed in it, while the panel changes below', async () => {
    const b = graphic('b');
    const manifest = deferred();
    const descriptor = b.descriptor.getMockImplementation()!;
    b.descriptor.mockImplementation(() => manifest.promise.then(descriptor));
    await open([graphic('a'), b, graphic('c')]);
    const field = picker();
    field.focus();
    pick('b');
    change(field, 'src/c', 'input');
    manifest.resolve();
    await settle();
    expect(title()).toBe('B');
    expect(picker()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('src/c');
    press(field, { key: 'Enter' });
    await settle();
    expect(title()).toBe('C');
    expect(field.value).toBe('c');
  });

  it('imports only the graphic shown', async () => {
    const [a, b] = [graphic('a'), graphic('b')];
    await open([a, b]);
    picker().click();
    expect($('.picker ul').textContent).toContain('B · src/b');
    expect(a.descriptor).toHaveBeenCalled();
    expect(b.descriptor).not.toHaveBeenCalled();
    expect(b.main).not.toHaveBeenCalled();
  });

  it('mounts nothing again for the graphic shown, but puts it in the URL when another was asked for', async () => {
    const a = graphic('a');
    await open([a, graphic('b')]);
    pick('a');
    await settle();
    expect(a.of('load')).toHaveLength(1);

    await open([graphic('a'), graphic('b')], '?graphic=gone');
    pick('a');
    await settle();
    expect(inUrl()).toBe('a');
    expect($('.panel .note').hidden).toBe(true);
  });

  it('counts the problems the dev server has found, also while it is open', async () => {
    const answer = deferred<Response>();
    vi.stubGlobal('fetch', (path: string) =>
      path === PROBLEMS_PATH
        ? answer.promise
        : Promise.reject(new Error('no dev server'))
    );
    await open([graphic('a'), graphic('b')]);
    picker().click();
    expect($('.picker .tag')).toBeNull();
    answer.resolve(
      Response.json(
        checked({ a: [], b: ['no data', 'no step'] }, { a: ['odd'] })
      )
    );
    await settle();
    expect($('.picker [data-id="a"] .tag')).toBeNull();
    expect($('.picker [data-id="b"] .tag').textContent.trim()).toMatch(
      /^2\s+problems$/
    );
  });

  it('is left out for a project with one graphic', async () => {
    await open([graphic('a')]);
    expect(picker()).toBeNull();
    expect($('.panel header strong').textContent).toBe('a');
  });
});

describe('the warnings of the dev server', () => {
  it('are above the controls of their graphic, apart from its problems', async () => {
    vi.stubGlobal('fetch', (path: string) =>
      path === PROBLEMS_PATH
        ? Promise.resolve(
            Response.json(
              checked(
                { a: [], b: ['no data'], c: [] },
                { a: ['odd'], b: ['old'] }
              )
            )
          )
        : Promise.reject(new Error('no dev server'))
    );
    await open([graphic('a'), graphic('b'), graphic('c')]);
    const shown = () =>
      ['.problems', '.warnings'].map((box) => {
        const el = $(`.panel ${box}`);
        return el.hidden
          ? ''
          : [...el.querySelectorAll('h2, li')]
              .map((part) => part.textContent)
              .join(': ');
      });
    expect(shown()).toEqual(['', 'Warnings: odd']);
    pick('b');
    await settle();
    expect(shown()).toEqual(['Would not build: no data', 'Warnings: old']);
    pick('c');
    await settle();
    expect(shown()).toEqual(['', '']);
  });
});

describe('an error nothing caught', () => {
  const uncaught = (error: unknown, init: ErrorEventInit = {}) =>
    window.dispatchEvent(new ErrorEvent('error', { ...init, error }));
  const rejected = (reason: unknown) =>
    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason })
    );
  /** The log, newest first, with how often each came. */
  const entries = () =>
    [...document.querySelectorAll('.log li')].map((li) =>
      ['code', '.result', '.ms']
        .map((part) => li.querySelector(part)!.textContent.trim())
        .join('|')
    );

  it('is in the log as a page error, with what was thrown', async () => {
    await open([graphic('a')]);
    uncaught(new TypeError('no such ref'));
    uncaught(undefined, { message: 'Script error.' });
    rejected(new Error('no picture'));
    rejected('late');
    rejected({ code: 4 });
    rejected(undefined);
    expect(log().slice(1)).toEqual([
      '!page error TypeError: no such ref',
      '!page error Script error.',
      '!page error Error: no picture',
      '!page error late',
      '!page error {"code":4}',
      '!page error undefined',
    ]);
    // The browser reports it in the console.
    expect(errors).not.toHaveBeenCalled();
  });

  /** One thrown at a line of the graphic's, a new object each time. */
  const at = (line: number, message: string) =>
    Object.assign(new Error(message), {
      stack: `Error: ${message}\n    at frame (/src/a/graphic.ts:${line}:5)`,
    });

  it('that comes again is counted, and leaves the calls in the log', async () => {
    await open([graphic('a')]);
    for (let i = 0; i < 60; i++) uncaught(at(1, 'every frame'));
    expect(entries()).toEqual([
      'page error|Error: every frame|60 times',
      expect.stringMatching(/^load\(/),
    ]);
    // Another one is another entry; the first is the newest once it is back.
    rejected(at(1, 'other'));
    expect(entries()[0]).toBe('page error|Error: other|');
    uncaught(at(1, 'every frame'));
    expect(entries().slice(0, 2)).toEqual([
      'page error|Error: every frame|61 times',
      'page error|Error: other|',
    ]);
    expect(entries()).toHaveLength(3);
  });

  it('with the text of another, thrown elsewhere, has an entry of its own', async () => {
    await open([graphic('a')]);
    uncaught(at(1, 'no such ref'));
    uncaught(at(2, 'no such ref'));
    rejected(at(2, 'no such ref'));
    expect(entries().slice(0, -1)).toEqual([
      'page error|Error: no such ref|2 times',
      'page error|Error: no such ref|',
    ]);

    // Without a stack: by the file, the line and the column.
    await open([graphic('a')]);
    const place = { filename: '/src/a/graphic.ts', lineno: 3, colno: 5 };
    uncaught('late', place);
    uncaught('late', place);
    uncaught('late', { ...place, filename: '/src/a/other.ts' });
    uncaught('late', { ...place, lineno: 4 });
    uncaught('late', { ...place, colno: 6 });
    expect(entries().slice(0, -1)).toEqual([
      'page error|late|',
      'page error|late|',
      'page error|late|',
      'page error|late|2 times',
    ]);
  });

  it('is said to be of its element when the event has no error', async () => {
    await open([graphic('a')]);
    const img = document.createElement('img');
    img.setAttribute('src', 'images/a.png');
    $('.canvas').append(img);
    img.dispatchEvent(new Event('error', { bubbles: true }));
    $('.canvas').dispatchEvent(new Event('error', { bubbles: true }));
    window.dispatchEvent(new Event('error'));
    expect(log().slice(1)).toEqual([
      '!page error an error event from <img src="images/a.png">',
      '!page error an error event from <div>',
      '!page error an error event',
    ]);
  });
});

describe('an entry of the log', () => {
  const entry = (at = 0) =>
    document.querySelectorAll<HTMLElement>('.log > li')[at]!;
  /** Opens an entry, the newest first, and gives it. */
  const opened = async (at = 0) => {
    const el = entry(at);
    const details = el.querySelector('details')!;
    if (!details.open) el.querySelector('summary')!.click();
    await settle();
    expect(details.open).toBe(true);
    return el;
  };
  const inEntry = (el: HTMLElement, name: string) =>
    el.querySelector<HTMLButtonElement>(`[data-part="${name}"]`)!;
  const update = async (name: string) => {
    type('name', name);
    button('Update').click();
    await settle();
  };
  const names = (a: Graphic) =>
    a
      .of('updateAction')
      .map((params) => (params as { data: { name?: string } }).data.name);

  it('is one line, and has the call and its answer in full once opened', async () => {
    const a = graphic('a');
    await open([a]);
    await update('Kim '.repeat(200));
    expect(entry().querySelector('code')!.textContent.length).toBeLessThan(500);
    expect(entry().querySelector('pre')).toBeNull();
    const [given, answer] = (await opened()).querySelectorAll('pre');
    expect(JSON.parse(given!.textContent)).toEqual({
      method: 'updateAction',
      params: { data: { name: 'Kim '.repeat(200) } },
    });
    expect(answer!.textContent).toBe('{\n  "statusCode": 200\n}');
    // Closed and opened again, it has them once.
    entry().querySelector('summary')!.click();
    await settle();
    expect((await opened()).querySelectorAll('pre')).toHaveLength(2);
  });

  it('marks a success with a message, and not as failed', async () => {
    const a = graphic('a', {
      updateAction: () => ({ statusCode: 200, statusMessage: 'no such team' }),
    });
    await open([a]);
    await update('Kim');
    expect(log().at(-1)).toBe('updateAction message no such team');
    expect(entry().querySelector('.outcome')!.className).toContain('warning');
    expect((await opened()).querySelectorAll('pre')[1]!.textContent).toContain(
      '"statusCode": 200'
    );
  });

  it('says what was thrown, also when it is no Error', async () => {
    const a = graphic('a', { stopAction: () => Promise.reject({ code: 4 }) });
    await open([a]);
    button('Stop').click();
    await settle();
    expect(log().at(-1)).toBe('!stopAction threw {"code":4}');
    expect((await opened()).querySelectorAll('pre')[1]!.textContent).toBe(
      '{"code":4}'
    );
  });

  it('has the params as they were given, whatever the graphic does to them', async () => {
    const a = graphic('a', {
      updateAction: ({ data }: { data: Record<string, unknown> }) => {
        data.name = 'changed';
      },
    });
    await open([a]);
    await update('Kim');
    expect(entry().querySelector('code')!.textContent).toContain('"Kim"');
    const [given, answer] = (await opened()).querySelectorAll('pre');
    expect(given!.textContent).toContain('"name": "Kim"');
    expect(answer!.textContent).toBe('Nothing');
  });

  it('is copied as JSON, its method and params, and says when it cannot be', async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue();
    await open([graphic('a')]);
    button('Play').click();
    await settle();
    const el = await opened();
    inEntry(el, 'copy').click();
    await settle();
    expect(el.querySelector('[role="status"]')!.textContent).toBe('Copied');
    const copied = writeText.mock.calls[0]![0];
    expect(copied).toBe(el.querySelector('pre')!.textContent);
    expect(JSON.parse(copied)).toEqual({ method: 'playAction', params: {} });
    writeText.mockRejectedValue(new Error('no'));
    inEntry(el, 'copy').click();
    await settle();
    expect(el.querySelector('[role="status"]')!.textContent).toContain(
      'Not copied'
    );
    // Only data can be loaded.
    expect(inEntry(el, 'load')).toBeNull();
  });

  it('of an update puts its data in the form, which can be undone', async () => {
    const a = graphic(
      'a',
      {},
      { fields: { note: Type.Optional(Type.String()) } }
    );
    await open([a]);
    await update('Kim');
    type('note', 'x');
    await update('Alex');
    const first = await opened(1);
    inEntry(first, 'load').click();
    expect(part('name').value).toBe('Kim');
    // The whole form is that update's: it had no note.
    expect(part('note').value).toBe('');
    expect(status()).toContain('The data of the call put in the form.');
    expect(names(a)).toEqual(['Kim', 'Alex']);

    dataForm().querySelector<HTMLButtonElement>('[data-part="undo"]')!.click();
    expect(part('name').value).toBe('Alex');
    expect(part('note').value).toBe('x');

    // Again after an edit: the entry has what was sent, not the edit.
    inEntry(first, 'load').click();
    type('name', 'Kim B');
    inEntry(first, 'load').click();
    expect(part('name').value).toBe('Kim');
    button('Update').click();
    await settle();
    expect(names(a)).toEqual(['Kim', 'Alex', 'Kim']);
  });

  it('does not put its data over text that is not a value yet', async () => {
    const a = graphic(
      'a',
      {},
      { fields: { count: Type.Number({ default: 1 }) } }
    );
    await open([a]);
    await update('Kim');
    type('name', 'Alex');
    type('count', '1e');
    inEntry(await opened(), 'load').click();
    expect(status()).toBe(
      'The data of the call was not put in the form: count: not a number'
    );
    expect(part('name').value).toBe('Alex');
    expect(part('count').value).toBe('1e');
  });

  it('of an update is sent as it is loaded, with Update on change', async () => {
    const a = graphic('a');
    await open([a]);
    await update('Kim');
    await update('Alex');
    setting('Update on change').click();
    await settle();
    inEntry(await opened(1), 'load').click();
    await settle();
    expect(names(a)).toEqual(['Kim', 'Alex', 'Kim']);
  });

  it('of another graphic can be copied, not loaded, until that one is shown', async () => {
    const [a, b] = [graphic('a'), graphic('b')];
    await open([a, b]);
    await update('Kim');
    const el = await opened();
    expect(inEntry(el, 'load').disabled).toBe(false);
    pick('b');
    await settle();
    expect(title()).toBe('B');
    expect(inEntry(el, 'copy').disabled).toBe(false);
    expect(inEntry(el, 'load').disabled).toBe(true);
    const why = [...el.querySelectorAll<HTMLElement>('.hint')].find(
      (hint) => hint.textContent === 'Data of a'
    )!;
    expect(why.hidden).toBe(false);
    // The same for one opened now: the load of a.
    const load = await opened([...$('.log').children].length - 1);
    expect(inEntry(load, 'copy').disabled).toBe(false);
    pick('a');
    await settle();
    expect(inEntry(el, 'load').disabled).toBe(false);
    expect(why.hidden).toBe(true);
    await update('Alex');
    inEntry(el, 'load').click();
    expect(part('name').value).toBe('Kim');
  });

  it('of a load in non-real time puts its data in the form, for the next one', async () => {
    const a = graphic('a', {}, { supportsNonRealTime: true });
    await open([a], '?render=non-realtime');
    const loaded = () =>
      a
        .of('load')
        .map((params) => (params as { data?: { name?: string } }).data?.name);
    for (const name of ['Kim', 'Alex']) {
      type('name', name);
      button('Reload with data').click();
      await settle();
    }
    const before = loaded();
    expect(before.slice(-2)).toEqual(['Kim', 'Alex']);
    // Each load has the calls after it above it: a schedule, a time.
    const at = [...document.querySelectorAll('.log > li')].findIndex((el) =>
      /^load\(.*"Kim"/.test(el.querySelector('code')!.textContent)
    );
    inEntry(await opened(at), 'load').click();
    await settle();
    expect(part('name').value).toBe('Kim');
    expect(status()).toContain('The data of the call put in the form.');
    expect(loaded()).toEqual(before);
    button('Reload with data').click();
    await settle();
    expect(loaded()).toEqual([...before, 'Kim']);
  });

  it('says why it cannot be loaded while a manifest is imported', async () => {
    const [a, b] = [graphic('a'), graphic('b')];
    const manifest = deferred();
    const descriptor = b.descriptor.getMockImplementation()!;
    b.descriptor.mockImplementation(() => manifest.promise.then(descriptor));
    await open([a, b]);
    await update('Kim');
    const el = await opened();
    const why = () =>
      [...el.querySelectorAll<HTMLElement>('.row .hint:not([hidden])')]
        .map((hint) => hint.textContent)
        .filter(Boolean);
    expect(why()).toEqual([]);
    pick('b');
    expect(inEntry(el, 'load').disabled).toBe(true);
    expect(inEntry(el, 'copy').disabled).toBe(false);
    expect(why()).toEqual(['A graphic is loading']);
    manifest.resolve();
    await settle();
    expect(title()).toBe('B');
    expect(why()).toEqual(['Data of a']);
  });

  it('goes when 50 newer have come', async () => {
    await open([graphic('a')]);
    for (let i = 0; i < 55; i++) {
      button('Play').click();
      await settle();
    }
    expect(log()).toHaveLength(50);
    expect(log().every((text) => text.startsWith('playAction'))).toBe(true);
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
    // The shortcut goes through the check the buttons do.
    press(nameField(), { key: 'Enter', ctrlKey: true });
    await settle();
    expect(log().at(-1)).toBe('!updateAction not mounted');
    type('name', 'Kim');
    await rest();
    expect(a.of('updateAction')).toEqual([]);

    restoring.resolve();
    await settle();
    expect(button('Update').disabled).toBe(false);
    expect(a.of('updateAction')).toMatchObject([{ data: { name: 'Kim' } }]);
  });

  it('and picking another then leaves the new one off air', async () => {
    sessionStorage.setItem('taktful/edit-reload', '1');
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
    sessionStorage.setItem('taktful/edit-reload', '1');
    sessionStorage.setItem('taktful:a', '{"onAir":true,"step":0}');
    const a = graphic('a', { load: () => ({ statusCode: 400 }) });
    await open([a]);
    expect(log()).toEqual(['!load status 400 {"statusCode":400}']);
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
  const list = () => $('.panel .field[data-key="schedule"]');
  const slider = () => $<HTMLInputElement>('.panel input[type="range"]');
  const times = (g: Graphic) =>
    g.of('goToTime').map((p) => (p as { timestamp: number }).timestamp);

  it('a schedule of the wrong shape is an error in its form, neither stored nor sent', async () => {
    const a = nonRealTime('a');
    await open([a], '?render=non-realtime');
    const stored = record('a');
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    list().querySelector<HTMLButtonElement>('[data-part="json"]')!.click();
    const text = () => list().querySelector('textarea')!;
    const status = () => $('.panel .form [role="status"]').textContent;

    for (const [wrong, says] of [
      ['[', 'Not set: Actions (not valid JSON'],
      ['{}', 'Not set: Not a list'],
      ['[null]', 'Not set: Row 1 is not an object'],
    ] as const) {
      change(text(), wrong, 'input');
      expect(status()).not.toContain('Not set');
      // Not the one of the JSON, which is above it.
      $('.panel .form .foot .primary').click();
      await settle();
      expect(status()).toContain(says);
    }
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    expect(record('a')).toEqual(stored);
  });

  it('sets, stores and brings back the schedule of the form', async () => {
    const a = nonRealTime('a');
    await open([a], '?render=non-realtime');
    const [play, stop] = [500, 5000].map((timestamp, i) => ({
      timestamp,
      action: { type: i ? 'stopAction' : 'playAction', params: {} },
    }));
    expect(a.of('setActionsSchedule')).toEqual([{ schedule: [play, stop] }]);
    expect(slider().max).toBe('15000');

    const time = () =>
      list().querySelector<HTMLInputElement>('[data-key="timestamp"] input')!;
    change(time(), '7000', 'input');
    // Not before Apply.
    await settle();
    expect(a.of('setActionsSchedule')).toHaveLength(1);
    time().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    await settle();
    const schedule = [{ ...play, timestamp: 7000 }, stop];
    expect(a.of('setActionsSchedule').at(-1)).toEqual({ schedule });
    expect(slider().max).toBe('17000');
    expect(record('a')).toEqual({ schedule: JSON.stringify(schedule) });

    button('Reload').click();
    await settle();
    expect(a.of('setActionsSchedule').at(-1)).toEqual({ schedule });
    const again = nonRealTime('a');
    await open([again], '?render=non-realtime');
    expect(again.of('setActionsSchedule')).toEqual([{ schedule }]);
    expect(time().value).toBe('7000');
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
    expect(slider().disabled || button('Apply').disabled).toBe(false);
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
      await new Promise((r) => wait(r, 80));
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

/** Fields beside `name`. */
const fields = {
  note: Type.Optional(Type.String()),
  count: Type.Optional(Type.Number()),
  live: Type.Optional(Type.Boolean()),
};
const auto = '?auto=1';

describe('what is stored', () => {
  it('adds up what the graphic took, and a field left out is still loaded', async () => {
    const a = graphic('a', {}, { fields });
    await open([a]);
    type('name', 'Kim');
    type('note', 'x');
    button('Update').click();
    await settle();
    part('note', 'unset').click();
    type('name', 'Alex');
    button('Update').click();
    await settle();
    expect(a.of('updateAction').at(-1)).toMatchObject({
      data: { name: 'Alex' },
    });
    expect(record('a')).toMatchObject({ data: { name: 'Alex', note: 'x' } });

    await reload([a]);
    expect(a.of('load').at(-1)).toMatchObject({
      data: { name: 'Alex', note: 'x' },
    });
    // The form is as it was left, not what the graphic has.
    expect(part('note').value).toBe('');
    expect(dataForm().textContent).toContain(
      'Left out: the graphic keeps its value'
    );
  });

  it('loses what an edited schema refuses with the next update that succeeds, also one of nothing', async () => {
    sessionStorage.setItem('taktful:a', '{"data":{"count":"old","live":true}}');
    let statusCode = 409;
    const a = graphic(
      'a',
      { updateAction: () => ({ statusCode }) },
      { fields: { name: Type.Optional(Type.String()), ...fields } }
    );
    await open([a]);
    expect(mark('count')).toBe('refused');
    for (const key of ['count', 'live', 'name']) {
      const unset = part<HTMLButtonElement>(key, 'unset');
      if (!unset.disabled) unset.click();
    }
    const stored = () => (record('a') as { data: unknown }).data;
    button('Update').click();
    await settle();
    expect(stored()).toEqual({ count: 'old', live: true });
    statusCode = 200;
    button('Update').click();
    await settle();
    expect(a.of('updateAction')).toMatchObject([{ data: {} }, { data: {} }]);
    expect(stored()).toEqual({ live: true });
  });

  it('is not what an update that is refused, or throws in the graphic, sent', async () => {
    let answer: unknown;
    const a = graphic('a', { updateAction: () => answer });
    await open([a]);
    for (const statusCode of [409, 500]) {
      answer = { statusCode };
      type('name', `Kim ${statusCode}`);
      button('Update').click();
      await settle();
      expect(record('a')).not.toHaveProperty('data');
      expect(mark('name')).toBe('refused');
      expect(status()).toBe(`{"statusCode":${statusCode}}`);
    }
    await reload([a]);
    expect(a.of('load').at(-1)).toMatchObject({ data: undefined });
    expect(nameField().value).toBe('Kim 500');
    expect(mark('name')).toBe('not sent');
  });

  it('has the form only while it is not what the data and the defaults give', async () => {
    const a = graphic('a', {}, { fields });
    await open([a]);
    await rest();
    expect(record('a')).toBeNull();
    type('name', 'Kim');
    expect(record('a')).toBeNull();
    await rest();
    expect(record('a')).toMatchObject({ record: { value: { name: 'Kim' } } });
    type('name', 'a');
    await rest();
    expect(record('a')).toEqual({});
    type('count', '1e');
    await rest();
    await reload([a]);
    expect(part('count').value).toBe('1e');
    type('count', '1e3');
    button('Update').click();
    await settle();
    expect(record('a')).toEqual({ data: { name: 'a', count: 1000 } });
  });

  it('lets a default edited in the manifest show', async () => {
    const a = graphic('a');
    await open([a]);
    await rest();
    const edited = graphic(
      'a',
      {},
      {
        fields: { name: Type.String({ default: 'new' }) },
      }
    );
    await reload([edited]);
    expect(nameField().value).toBe('new');
  });

  it('may be a record of before there was a form in it, or one that is broken', async () => {
    for (const form of ['', ',"record":5', ',"record":{"value":[]}']) {
      sessionStorage.setItem('taktful:a', `{"data":{"name":"Kim"}${form}}`);
      const a = graphic('a');
      await open([a]);
      expect(nameField().value).toBe('Kim');
      expect(a.of('load')).toMatchObject([{ data: { name: 'Kim' } }]);
      expect(mark('name')).toBe('');
    }
  });

  it('is kept as the page is left, before the typing rests', async () => {
    const a = graphic('a');
    await open([a]);
    type('name', 'Kim');
    await reload([a]);
    expect(nameField().value).toBe('Kim');
    expect(mark('name')).toBe('not sent');
    expect(a.of('updateAction')).toEqual([]);
  });

  it('with storage blocked is kept while the page is there', async () => {
    vi.spyOn(globalThis, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const a = graphic('a');
    await open([a, graphic('b')]);
    type('name', 'Kim');
    pick('b');
    await settle();
    pick('a');
    await settle();
    expect(nameField().value).toBe('Kim');
  });

  it('in non-real time is what the load took', async () => {
    let statusCode = 200;
    const a = graphic(
      'a',
      { load: () => ({ statusCode }) },
      { fields, supportsNonRealTime: true }
    );
    await open([a], '?render=non-realtime');
    type('note', 'x');
    button('Reload with data').click();
    await settle();
    expect(record('a')).toMatchObject({ data: { name: 'a', note: 'x' } });
    part('note', 'unset').click();
    type('name', 'Kim');
    button('Reload with data').click();
    await settle();
    const data = { name: 'Kim', note: 'x' };
    expect(a.of('load').at(-1)).toMatchObject({ data });
    expect(record('a')).toMatchObject({ data });
    expect(mark('name')).toBe('');

    statusCode = 400;
    type('name', 'no');
    button('Reload with data').click();
    await settle();
    expect(record('a')).toMatchObject({ data });
    expect(dataForm().textContent).toContain('The graphic is not loaded');
    statusCode = 200;
    button('Reload').click();
    await settle();
    expect(a.of('load').at(-1)).toMatchObject({ data });
    expect(mark('name')).toBe('not sent');
  });
});

describe('a graphic with the name of something the page keeps for itself', () => {
  it.each(['edit-reload', 'panel-width'])(
    '%s: has its data after a reload, off air',
    async (id) => {
      const a = graphic(id);
      await open([a]);
      type('name', 'Kim');
      button('Update').click();
      await settle();
      button('Play').click();
      await settle();
      await reload([a]);
      expect(nameField().value).toBe('Kim');
      expect(a.of('load').at(-1)).toMatchObject({ data: { name: 'Kim' } });
      expect(a.of('playAction')).toHaveLength(1);
    }
  );
});

describe('Reset to defaults', () => {
  it('without an update is gone after a page load, not after a renderer setting', async () => {
    const a = graphic('a');
    await open([a]);
    type('name', 'Kim');
    button('Update').click();
    await settle();
    button('Reset to defaults').click();
    expect(nameField().value).toBe('a');
    expect(mark('name')).toBe('not sent');
    expect(a.of('load')).toHaveLength(1);

    change(setting('Shadow root'), 'open');
    await settle();
    expect(nameField().value).toBe('a');
    await rest();
    expect(record('a')).toEqual({ data: { name: 'Kim' } });
    await reload([a]);
    expect(nameField().value).toBe('Kim');
    expect(a.of('load').at(-1)).toMatchObject({ data: { name: 'Kim' } });
  });

  it('is not over with a fold or a JSON view, only with an edit', async () => {
    const box = Type.Object({ in: Type.Object({ x: Type.String() }) });
    const a = graphic('a', {}, { fields: { box } });
    await open([a]);
    type('name', 'Kim');
    button('Update').click();
    await settle();
    button('Reset to defaults').click();
    const details = dataForm().querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    button('JSON').click();
    button('Cancel').click();
    button('JSON').click();
    button('Form').click();
    await rest();
    expect(record('a')).not.toHaveProperty('record');
    button('JSON').click();
    const view =
      dataForm().querySelector<HTMLTextAreaElement>('[data-part="view"]')!;
    change(view, '{"name":"Al"', 'input');
    await rest();
    expect(record('a')).toHaveProperty('record');
  });

  it('then an edit and an update: a field without a default stays loaded, and left out', async () => {
    const a = graphic('a', {}, { fields });
    await open([a]);
    type('name', 'Kim');
    type('note', 'x');
    button('Update').click();
    await settle();
    button('Reset to defaults').click();
    type('count', '2');
    button('Update').click();
    await settle();
    expect(a.of('updateAction').at(-1)).toMatchObject({
      data: { name: 'a', count: 2 },
    });
    await reload([a]);
    expect(a.of('load').at(-1)).toMatchObject({
      data: { name: 'a', note: 'x', count: 2 },
    });
    expect([nameField().value, part('note').value]).toEqual(['a', '']);
  });

  it('is sent with Update on change', async () => {
    const a = graphic('a');
    sessionStorage.setItem('taktful:a', '{"data":{"name":"Kim"}}');
    await open([a], auto);
    button('Reset to defaults').click();
    await settle();
    expect(a.of('updateAction')).toMatchObject([{ data: { name: 'a' } }]);
  });
});

describe('Update on change', () => {
  it('is in the URL', async () => {
    const a = graphic('a');
    await open([a]);
    setting('Update on change').click();
    await reload([a]);
    expect((setting('Update on change') as HTMLInputElement).checked).toBe(
      true
    );
  });

  it('sends typing once it rests, and a change made in one go at once', async () => {
    const a = graphic('a', {}, { fields });
    await open([a], auto);
    type('name', 'K');
    vi.advanceTimersByTime(150);
    type('name', 'Ki');
    vi.advanceTimersByTime(150);
    await settle();
    expect(a.of('updateAction')).toEqual([]);
    await rest();
    expect(a.of('updateAction')).toMatchObject([{ data: { name: 'Ki' } }]);

    type('name', 'Kim');
    part('live').click();
    await settle();
    expect(a.of('updateAction')).toHaveLength(2);
    await rest();
    expect(a.of('updateAction')).toHaveLength(2);
    expect(a.of('updateAction').at(-1)).toMatchObject({
      data: { name: 'Kim', live: true },
    });
  });

  it('sends an example of the whole data at once, and its Undo', async () => {
    const examples = [{ name: 'Kim', live: true }];
    const a = graphic('a', {}, { fields, rules: { examples } });
    await open([a], auto);
    change($('.views select.example'), '0');
    await settle();
    expect(a.of('updateAction')).toMatchObject([{ data: examples[0] }]);
    button('Undo').click();
    await settle();
    expect(a.of('updateAction')).toHaveLength(2);
    expect(a.of('updateAction').at(-1)).toMatchObject({ data: { name: 'a' } });
  });

  it('leaves the control being typed in alone when what it sent is answered', async () => {
    const texts = {
      name: Type.String({ default: 'a', maxLength: 20 }),
      count: Type.Optional(Type.Number()),
      any: Type.Unknown({ default: [] }),
    };
    const a = graphic('a', {}, { fields: texts });
    await open([a], auto);
    for (const [key, first, then, sent] of [
      ['name', 'Kim', 'Kim A', 'Kim A'],
      ['count', '1', '1e2', 100],
      ['any', '["x"]', '["x", "y"]', ['x', 'y']],
    ] as const) {
      const control = part(key);
      control.focus();
      for (const text of [first, then]) {
        type(key, text);
        control.setSelectionRange(0, 1);
        await rest();
        expect(part(key)).toBe(control);
        expect(control.isConnected).toBe(true);
        expect(document.activeElement).toBe(control);
        expect(control.value).toBe(text);
        expect([control.selectionStart, control.selectionEnd]).toEqual([0, 1]);
        expect(mark(key)).toBe('');
      }
      expect(a.of('updateAction').at(-1)).toMatchObject({
        data: { [key]: sent },
      });
    }
    expect(a.of('updateAction')).toHaveLength(6);
  });

  it('sends nothing when no value has changed: a view opened, text that is no number, a field unset', async () => {
    const a = graphic('a', {}, { fields });
    await open([a], auto);
    button('JSON').click();
    await rest();
    button('Form').click();
    await rest();
    type('count', '1e');
    await rest();
    type('name', 'K');
    type('name', 'a');
    await rest();
    part('name', 'unset').click();
    await rest();
    expect(a.of('updateAction')).toEqual([]);
    expect(status()).toBe('');
  });

  it('does not send a form brought back, until it is edited', async () => {
    const a = graphic('a', {}, { fields });
    sessionStorage.setItem(
      'taktful:a',
      '{"record":{"value":{"name":"Kim"},"pending":{},"views":{},"open":[]}}'
    );
    await open([a], auto);
    await rest();
    expect(nameField().value).toBe('Kim');
    expect(a.of('updateAction')).toEqual([]);
    type('count', '1');
    await rest();
    expect(a.of('updateAction')).toMatchObject([
      { data: { name: 'Kim', count: 1 } },
    ]);
  });

  it('while the graphic loads: sent once it is ready, as the form is then', async () => {
    const loading = deferred();
    const a = graphic('a', {
      load: () => loading.promise.then(() => ({ statusCode: 200 })),
    });
    await open([a], auto);
    type('name', 'K');
    await rest();
    type('name', 'Kim');
    await rest();
    expect(a.of('updateAction')).toEqual([]);
    loading.resolve();
    await settle();
    expect(a.of('updateAction')).toMatchObject([{ data: { name: 'Kim' } }]);
    await rest();
    expect(a.of('updateAction')).toHaveLength(1);
  });

  it('while the graphic loads, and it is then turned off or another is picked: not sent', async () => {
    for (const turnOff of [true, false]) {
      const loading = deferred();
      const a = graphic('a', {
        load: () => loading.promise.then(() => ({ statusCode: 200 })),
      });
      const b = graphic('b');
      sessionStorage.clear();
      await open([a, b], auto);
      type('name', 'Kim');
      if (turnOff) setting('Update on change').click();
      else {
        pick('b');
        await settle();
        pick('a');
      }
      loading.resolve();
      await settle();
      await rest();
      expect(a.of('updateAction')).toEqual([]);
      expect(b.of('updateAction')).toEqual([]);
      expect(nameField().value).toBe('Kim');
      expect(mark('name')).toBe('not sent');
    }
  });

  it('a renderer setting changed while the graphic loads: sent in real time only', async () => {
    for (const [label, value, sent] of [
      ['Shadow root', 'open', 1],
      ['Render', 'non-realtime', 0],
    ] as const) {
      const loading = deferred();
      const a = graphic(
        'a',
        { load: () => loading.promise.then(() => ({ statusCode: 200 })) },
        { supportsNonRealTime: true }
      );
      sessionStorage.clear();
      await open([a], auto);
      type('name', 'Kim');
      change(setting(label), value);
      loading.resolve();
      await settle();
      await rest();
      expect(a.of('updateAction')).toHaveLength(sent);
      expect(a.of('load')).toHaveLength(2);
      expect(nameField().value).toBe('Kim');
    }
  });

  it('a reload before the typing rests: not sent, and marked', async () => {
    const a = graphic('a');
    await open([a], auto);
    type('name', 'Kim');
    button('Reload').click();
    await rest();
    expect(log()).toHaveLength(2);
    expect(a.of('updateAction')).toEqual([]);
    expect(mark('name')).toBe('not sent');
  });

  it('another graphic picked before the typing rests: sent to neither, and kept', async () => {
    const a = graphic('a');
    const b = graphic('b');
    await open([a, b], auto);
    type('name', 'Kim');
    pick('b');
    await rest();
    expect(a.of('updateAction')).toEqual([]);
    expect(b.of('updateAction')).toEqual([]);
    expect(record('a')).toMatchObject({ record: { value: { name: 'Kim' } } });
    expect(record('b')).toBeNull();
  });
});

describe('Update on change with problems', () => {
  const xy = {
    x: Type.Optional(Type.Number()),
    y: Type.Optional(Type.Number()),
  };
  const yNeedsX = { fields: xy, rules: { dependentRequired: { y: ['x'] } } };
  const sent = (a: Graphic) =>
    a.of('updateAction').map((params) => (params as { data: unknown }).data);
  const line = (name: string) => {
    const el = dataForm().querySelector<HTMLElement>(`.${name}`)!;
    return el.hidden ? '' : el.textContent.replace(/\s+/g, ' ').trim();
  };

  it('holds a field with one back while the others are sent, until it has none', async () => {
    const list = {
      list: Type.Array(Type.Number(), { default: [], maxItems: 2 }),
    };
    const a = graphic('a', {}, { fields: { ...xy, ...list } });
    await open([a], auto);
    part('list', 'json').click();
    change(part('list', 'view'), '[1, 2, 3]', 'input');
    part('list', 'apply').click();
    await rest();
    expect(sent(a)).toEqual([]);
    expect(mark('list')).toBe('not sent');
    expect(line('counted-problems')).toBe(
      '1 problem Held back from Update on change: list'
    );
    type('x', '1');
    await rest();
    expect(sent(a)).toEqual([{ name: 'a', x: 1 }]);
    part('list', 'remove').click();
    await rest();
    expect(sent(a).at(-1)).toEqual({ name: 'a', x: 1, list: [2, 3] });
    expect(line('counted-problems')).toBe('');
  });

  it('sends it at the button, where the graphic has the last word', async () => {
    const a = graphic(
      'a',
      { updateAction: () => ({ statusCode: 200, statusMessage: 'x: no' }) },
      { fields: { x: Type.Optional(Type.Number({ maximum: 5 })) } }
    );
    await open([a], auto);
    type('x', '9');
    button('Update').click();
    await settle();
    expect(sent(a)).toEqual([{ name: 'a', x: 9 }]);
    expect(mark('x')).toBe('refused');
    expect(status()).toBe('x: no');
    // Nothing new to send for it.
    await rest();
    expect(sent(a)).toHaveLength(1);
  });

  it.each(['held', 'the button'])(
    'waits while the graphic would refuse all of it, and looks again at each answer: %s',
    async (how) => {
      const answers = Array.from({ length: 3 }, () => deferred<unknown>());
      let count = 0;
      const a = graphic(
        'a',
        { updateAction: () => answers[count++]!.promise },
        yNeedsX
      );
      await open([a]);
      type('x', '1');
      type('y', '2');
      button('Update').click();
      part('x', 'unset').click();
      setting('Update on change').click();
      expect(sent(a)).toEqual([{ name: 'a', x: 1, y: 2 }]);
      // The first still animates in: the graphic has no x yet.
      type('y', '3');
      await rest();
      expect(sent(a)).toHaveLength(1);
      expect(mark('y')).toBe('not sent');
      expect(line('whole')).toBe(
        'Update on change is paused: the graphic would refuse all of it: x is required with y'
      );
      if (how === 'the button') {
        button('Update').click();
        expect(sent(a)).toHaveLength(2);
      }
      answers[0]!.resolve({ statusCode: 200 });
      await settle();
      expect(sent(a)).toHaveLength(2);
      expect(sent(a)[1]).toEqual({ name: 'a', y: 3 });
      expect(line('whole')).toBe('');
      answers[1]!.resolve({ statusCode: 200 });
      await settle();
      expect(record('a')).toEqual({
        data: { name: 'a', x: 1, y: 3 },
        record: expect.anything() as unknown,
      });
      expect(mark('y')).toBe('');
      expect(sent(a)).toHaveLength(2);
    }
  );

  it('goes on waiting after an update that failed, until an edit mends it', async () => {
    const answers = [deferred<unknown>(), deferred<unknown>()];
    let count = 0;
    const a = graphic(
      'a',
      { updateAction: () => answers[count++]!.promise },
      yNeedsX
    );
    await open([a]);
    type('x', '1');
    button('Update').click();
    part('x', 'unset').click();
    setting('Update on change').click();
    type('y', '3');
    await rest();
    answers[0]!.resolve({ statusCode: 400, statusMessage: 'busy' });
    await settle();
    expect(sent(a)).toHaveLength(1);
    expect(status()).toBe('busy');
    expect(line('whole')).toContain('is paused');
    type('x', '2');
    await rest();
    expect(sent(a)[1]).toEqual({ name: 'a', x: 2, y: 3 });
  });

  it('is not said to be paused with nothing new to send', async () => {
    const a = graphic(
      'a',
      { updateAction: () => ({ statusCode: 400, statusMessage: 'no' }) },
      yNeedsX
    );
    await open([a], auto);
    type('y', '3');
    await rest();
    expect(sent(a)).toEqual([]);
    expect(line('whole')).toContain('Update on change is paused');
    button('Update').click();
    await settle();
    expect(sent(a)).toHaveLength(1);
    expect(line('whole')).toBe(
      'The graphic will refuse all of it: x is required with y'
    );
  });

  it('turned off while it waits, sends nothing more, and says what Update does', async () => {
    const answer = deferred<unknown>();
    const a = graphic('a', { updateAction: () => answer.promise }, yNeedsX);
    await open([a]);
    type('x', '1');
    button('Update').click();
    part('x', 'unset').click();
    setting('Update on change').click();
    type('y', '3');
    await rest();
    setting('Update on change').click();
    expect(line('whole')).toBe(
      'The graphic will refuse all of it: x is required with y'
    );
    answer.resolve({ statusCode: 200 });
    await settle();
    expect(sent(a)).toHaveLength(1);
    expect(line('whole')).toBe('');
    expect(mark('y')).toBe('not sent');
  });

  it('while the graphic loads: sends what has none once it is ready, unless all would be refused', async () => {
    for (const [typed, expected] of [
      [{ x: '1', y: '9' }, [{ name: 'a', x: 1 }]],
      [{ y: '2' }, []],
    ] as [Record<string, string>, unknown[]][]) {
      const loading = deferred();
      const a = graphic(
        'a',
        { load: () => loading.promise.then(() => ({ statusCode: 200 })) },
        {
          fields: { ...xy, y: Type.Optional(Type.Number({ maximum: 5 })) },
          rules: yNeedsX.rules,
        }
      );
      sessionStorage.clear();
      await open([a], auto);
      for (const [key, text] of Object.entries(typed)) type(key, text);
      loading.resolve();
      await settle();
      await rest();
      expect(sent(a)).toEqual(expected);
      expect(line('whole') !== '').toBe(expected.length === 0);
    }
  });

  it('in non-real time says what the load would refuse', async () => {
    const a = graphic(
      'a',
      {},
      {
        supportsNonRealTime: true,
        fields: { ...xy, z: Type.Optional(Type.Number({ maximum: 5 })) },
        rules: yNeedsX.rules,
      }
    );
    await open([a], '?auto=1&render=non-realtime');
    type('z', '9');
    expect(line('counted-problems')).toBe(
      '1 problem The graphic will load without z'
    );
    expect(line('whole')).toBe('');
    type('y', '1');
    expect(line('whole')).toBe(
      'The graphic will refuse all of it and load its defaults: x is required with y'
    );
    await rest();
    expect(a.of('load')).toHaveLength(1);
  });
});

describe('an update without an answer yet', () => {
  it('does not hold up the next, and answers in any order: the last sent is stored and shown', async () => {
    const answers = [deferred<unknown>(), deferred<unknown>()];
    let sent = 0;
    const a = graphic('a', { updateAction: () => answers[sent++]!.promise });
    await open([a]);
    type('name', 'first');
    button('Update').click();
    expect(mark('name')).toBe('sending');
    type('name', 'second');
    button('Update').click();
    await settle();
    expect(a.of('updateAction')).toHaveLength(2);
    answers[1]!.resolve({ statusCode: 200, statusMessage: 'second in' });
    await settle();
    expect(status()).toBe('second in');
    answers[0]!.resolve({ statusCode: 200, statusMessage: 'first in' });
    await settle();
    expect(status()).toBe('second in');
    expect(record('a')).toEqual({ data: { name: 'second' } });
    expect(mark('name')).toBe('');
  });

  it('when another graphic is picked is stored for neither, nor shown', async () => {
    const answer = deferred<unknown>();
    const a = graphic('a', { updateAction: () => answer.promise });
    await open([a, graphic('b')]);
    type('name', 'Kim');
    button('Update').click();
    pick('b');
    await settle();
    answer.resolve({ statusCode: 200, statusMessage: 'late' });
    await settle();
    expect(record('a')).not.toHaveProperty('data');
    expect(record('b')).toBeNull();
    expect(status()).toBe('');
  });
});

describe('Ctrl or Cmd and Enter', () => {
  it('in the data form is Update, once for a key held down', async () => {
    const a = graphic('a', {}, { fields });
    await open([a]);
    type('name', 'Kim');
    press(nameField(), { key: 'Enter' });
    press(nameField(), { key: 'k', ctrlKey: true });
    expect(a.of('updateAction')).toEqual([]);
    press(nameField(), { key: 'Enter', ctrlKey: true });
    press(nameField(), { key: 'Enter', ctrlKey: true, repeat: true });
    press(part('note'), { key: 'Enter', metaKey: true });
    await settle();
    expect(a.of('updateAction')).toMatchObject([
      { data: { name: 'Kim' } },
      { data: { name: 'Kim' } },
    ]);
  });

  it('in the form of an action runs that, and in non-real time loads the data', async () => {
    const a = graphic(
      'a',
      {},
      {
        payload: Type.Object({ team: Type.String({ default: 'home' }) }),
        supportsNonRealTime: true,
      }
    );
    await open([a]);
    press($('.custom-action input'), { key: 'Enter', ctrlKey: true });
    await settle();
    expect(a.of('customAction')).toMatchObject([
      { id: 'flash', payload: { team: 'home' } },
    ]);
    expect(a.of('updateAction')).toEqual([]);

    change(setting('Render'), 'non-realtime');
    await settle();
    type('name', 'Kim');
    press(nameField(), { key: 'Enter', ctrlKey: true });
    await settle();
    expect(a.of('load').at(-1)).toMatchObject({ data: { name: 'Kim' } });
  });
});

describe('what a call says', () => {
  it('is under the form: the statusMessage, or how it failed; and goes with the next', async () => {
    let answer: () => unknown = () => ({});
    const a = graphic('a', { updateAction: () => answer() });
    await open([a]);
    const said = async (next: typeof answer) => {
      answer = next;
      button('Update').click();
      await settle();
      return status();
    };
    expect(
      await said(() => ({ statusCode: 200, statusMessage: 'name: too long' }))
    ).toBe('name: too long');
    expect(
      await said(() => {
        throw new Error('broke');
      })
    ).toBe('threw Error: broke');
    expect(await said(() => undefined)).toBe('');
  });

  it('a field that is not a value is left out of an update, which says so when nothing is left', async () => {
    const a = graphic('a', {}, { fields });
    await open([a]);
    type('count', '1e');
    button('Update').click();
    await settle();
    expect(a.of('updateAction')).toMatchObject([{ data: { name: 'a' } }]);
    part('name', 'unset').click();
    button('Update').click();
    await settle();
    expect(a.of('updateAction')).toHaveLength(1);
    expect(status()).toBe('Nothing sent: count (not a number)');
  });

  it('an action with a payload that is not finished is not run, and says why', async () => {
    const a = graphic(
      'a',
      {
        customAction: () => ({ statusCode: 200, statusMessage: 'flashed' }),
      },
      { payload: Type.Object({ times: Type.Number({ default: 1 }) }) }
    );
    await open([a]);
    const form = $('.custom-action .form');
    const times = $<HTMLInputElement>('.custom-action input');
    change(times, '-', 'input');
    button('Flash').click();
    await settle();
    expect(a.of('customAction')).toEqual([]);
    expect(status(form)).toBe('Flash not sent: times (not a number)');
    change(times, '-5', 'input');
    button('Flash').click();
    await settle();
    expect(a.of('customAction')).toMatchObject([{ payload: { times: -5 } }]);
    expect(status(form)).toBe('flashed');
  });

  it('a load that fails is under the form, with no field marked', async () => {
    const a = graphic('a', {
      load: () => {
        throw new Error('no picture');
      },
    });
    await open([a]);
    type('name', 'Kim');
    expect(status()).toBe('threw Error: no picture');
    expect(dataForm().textContent).toContain('The graphic is not loaded');
    expect(mark('name')).toBe('');
  });
});
