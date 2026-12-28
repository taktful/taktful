import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, inspect } from 'node:util';
import type { Page } from '@playwright/test';
import { Window } from 'happy-dom';
import { build } from 'vite';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
} from 'vitest';
import { createWgslShader } from '../../tempo/src/shader.ts';
import {
  GPUValidationError,
  taggedCanvas,
} from '../../tempo/test/support/fake-gpu.ts';
import {
  flush,
  gpuTexture,
  ready,
  setUp,
  tearDown,
  type Env,
} from '../../tempo/test/support/wgsl-harness.ts';
import { taktful } from '../src/index.ts';
import { outputName } from '../src/output-name.ts';
import {
  checkCanvases,
  exportFrameAt,
  frameOf,
  liveRefusal,
  mediaGuardMessage,
  mount,
  ografThumbnail,
  answerForm,
  answerKey,
  playingMediaOf,
  problemsLiveDidNotGive,
  recheckCanvases,
  renderThumbnail,
  unreadSeekMessage,
  type MountedGraphic,
  type TempoProbeRecord,
} from '../src/testing.ts';

// Projects made in the package, so `@taktful/schema` resolves from its
// node_modules.
const packageDir = fileURLToPath(new URL('..', import.meta.url));

/** A graphic mounted for export, as exportFrameAt() reads it. */
const mounted = (
  status: number,
  frame: string,
  drops: TempoProbeRecord['drops'] = [],
  statusMessage?: string
) => ({
  id: 'counter',
  goToTime: async () =>
    statusMessage === undefined
      ? { statusCode: status }
      : { statusCode: status, statusMessage },
  frame: async () => frame,
  tempoProbe: async (): Promise<TempoProbeRecord> => ({ candidates: 2, drops }),
});

// Issue 1, item 56: live-equals-export takes a problem with the schedule
// that live answered the action with, and fails on any other.
describe('problemsLiveDidNotGive', () => {
  const actions = [
    [1000, 'playAction'],
    [1500, 'updateAction', { data: { n: 'x' } }],
    [2000, 'customAction', { id: 'flash' }],
  ] as const;
  const kept = 'n must be integer, kept 0';
  const results = [
    { statusCode: 200 },
    { statusCode: 200, statusMessage: kept },
    { statusCode: 400, statusMessage: 'No custom action "flash"' },
  ];

  it('takes no report, and a field live kept with a 200', () => {
    expect(problemsLiveDidNotGive(undefined, actions, results)).toEqual([]);
    expect(
      problemsLiveDidNotGive(
        { v_problems: [`At 1500 ms: ${kept}`] },
        actions,
        results
      )
    ).toEqual([]);
  });

  it('takes one part of a message with several, and an action left out that live refused', () => {
    const both = [
      results[0],
      { statusCode: 200, statusMessage: `${kept}; m must be text, kept ''` },
      results[2],
    ];
    expect(
      problemsLiveDidNotGive(
        {
          v_problems: [
            `At 1500 ms: ${kept}`,
            "At 1500 ms: m must be text, kept ''",
            'At 2000 ms: No custom action "flash"; left out',
          ],
        },
        actions,
        both
      )
    ).toEqual([]);
  });

  // Opus, round 1: an update with a kept field that a hook refuses. Export
  // reports the kept field when the schedule is set; live answers only the
  // refusal.
  it('takes a kept field on an update live refused, by prepare() (left out) and on air (no line for it)', () => {
    const update = [
      [1000, 'playAction'],
      [1500, 'updateAction', { data: { share: 'x', text: 'no' } }],
    ] as const;
    expect(
      problemsLiveDidNotGive(
        {
          v_problems: [
            'At 1500 ms: share must be number, kept 0.2',
            'At 1500 ms: No no; left out unless merged with a later update',
          ],
        },
        update,
        [{ statusCode: 200 }, { statusCode: 422, statusMessage: 'No no' }]
      )
    ).toEqual([]);
    expect(
      problemsLiveDidNotGive(
        { v_problems: ['At 1500 ms: share must be number, kept 0.2'] },
        update,
        [{ statusCode: 200 }, { statusCode: 400, statusMessage: 'No update' }]
      )
    ).toEqual([]);
  });

  // Sol, round 1: a left-out line needs a refusal live gave.
  it('fails on a left-out line where live took the action, or refused it otherwise', () => {
    const lines = [`At 1500 ms: ${kept}; left out`];
    expect(
      problemsLiveDidNotGive({ v_problems: lines }, actions, results)
    ).toEqual(lines);
    const other = ['At 2000 ms: No custom action "pulse"; left out'];
    expect(
      problemsLiveDidNotGive({ v_problems: other }, actions, results)
    ).toEqual(other);
    // A data problem at a refused custom action: not an update's.
    const data = ['At 2000 ms: n must be integer, kept 0'];
    expect(
      problemsLiveDidNotGive({ v_problems: data }, actions, results)
    ).toEqual(data);
  });

  it('fails on a report live did not give: another time, another text, a part of a part, no live message', () => {
    const lines = [
      `At 1000 ms: ${kept}`,
      'At 1500 ms: n must be number, kept 0',
      'At 1500 ms: n must be integer',
      'At 1000 ms: No take; left out',
      'An entry without a timestamp in ms or an action; left out',
    ];
    expect(
      problemsLiveDidNotGive({ v_problems: lines }, actions, results)
    ).toEqual(lines);
    expect(
      problemsLiveDidNotGive({ v_problems: [`At 1500 ms: ${kept}`] }, actions, [
        { statusCode: 200 },
        { statusCode: 200 },
        results[2],
      ])
    ).toEqual([`At 1500 ms: ${kept}`]);
  });
});

// Sol and Opus, round 2: an answer compared whole, its result's keys in any
// order, arrays in order; as the page runs it too, from its source.
describe('answerKey', () => {
  const refused = (result: unknown) => ({
    statusCode: 400,
    statusMessage: 'not now',
    result,
  });
  const a = refused({ allowed: ['B'], later: true, at: { ms: 1 } });
  const b = {
    result: { at: { ms: 1 }, later: true, allowed: ['B'] },
    statusMessage: 'not now',
    statusCode: 400,
  };
  const other = [
    refused({ allowed: ['B'], later: false, at: { ms: 1 } }),
    refused({ allowed: ['B', 'C'], later: true, at: { ms: 1 } }),
    // Arrays in order.
    refused({ allowed: ['B', 'C'].reverse(), later: true, at: { ms: 1 } }),
    refused(undefined),
    // A Date as its JSON form (Sol, Opus, round 3).
    refused({ allowed: ['B'], later: true, at: new Date('2026-01-01') }),
  ];
  const fromSource = new Function(
    'a',
    `return (${answerKey.toString()})(a)`
  ) as (a: unknown) => string;

  for (const [how, key] of [
    ['here', answerKey],
    ['from its source', fromSource],
  ] as const) {
    it(`takes the same result in another key order as equal, and another result as not (${how})`, () => {
      expect(key(b)).toBe(key(a));
      for (const o of other) expect(key(o)).not.toBe(key(a));
    });
    it(`tells two dates apart, and takes the same date as equal (${how})`, () => {
      const at = (date: string) => refused({ at: new Date(date) });
      expect(key(at('2026-01-01'))).not.toBe(key(at('2026-02-01')));
      expect(key(at('2026-01-01'))).toBe(key(at('2026-01-01')));
    });
  }
});

// Round 4: an answer's form, the same wherever it is taken: its JSON form,
// an Error as its name and message, toJSON() called. Here and from its
// source, as the page runs it.
describe('answerForm', () => {
  class Stamp {
    readonly hidden = 'not in the JSON form';
    toJSON() {
      return { stamp: 1 };
    }
  }
  class Other {
    toJSON() {
      return { stamp: 2 };
    }
  }
  const fromSource = new Function(
    'a',
    `return (${answerForm.toString()})(a)`
  ) as (a: unknown) => unknown;
  for (const [how, form] of [
    ['here', answerForm],
    ['from its source', fromSource],
  ] as const) {
    const key = (result: unknown) =>
      answerKey(form({ statusCode: 400, statusMessage: 'no', result }));
    it(`gives the JSON form, an Error as its name and message (${how})`, () => {
      expect(
        form({
          statusCode: 400,
          result: {
            e: new Error('same'),
            list: [new TypeError('t'), new Stamp()],
            at: new Date('2026-01-01T00:00:00Z'),
            gone: undefined,
          },
        })
      ).toEqual({
        statusCode: 400,
        result: {
          e: { name: 'Error', message: 'same' },
          list: [{ name: 'TypeError', message: 't' }, { stamp: 1 }],
          at: '2026-01-01T00:00:00.000Z',
        },
      });
      expect(form(undefined)).toBeUndefined();
    });
    it(`compares an Error by its message, a toJSON() value by what it gives, a Date, a plain value (${how})`, () => {
      expect(key({ e: new Error('same') })).toBe(key({ e: new Error('same') }));
      expect(key({ e: new Error('same') })).not.toBe(
        key({ e: new Error('other') })
      );
      expect(key({ e: new Error('same') })).not.toBe(key({ e: {} }));
      expect(key({ v: new Stamp() })).toBe(key({ v: new Stamp() }));
      expect(key({ v: new Stamp() })).not.toBe(key({ v: new Other() }));
      expect(key(new Date('2026-01-01'))).toBe(key(new Date('2026-01-01')));
      expect(key(new Date('2026-01-01'))).not.toBe(key(new Date('2026-02-01')));
      expect(key({ a: [1, { b: 2 }] })).toBe(key({ a: [1, { b: 2 }] }));
      expect(key({ a: [1, { b: 2 }] })).not.toBe(key({ a: [1, { b: 3 }] }));
    });
    it(`keeps JSON.stringify()'s rules: boxed values unboxed, toJSON() called once (${how})`, () => {
      expect(key(new Number(1))).not.toBe(key(new Number(2)));
      expect(key(new Number(1))).toBe(key(1));
      expect(form({ b: new Boolean(false), s: new String('x') })).toEqual({
        b: false,
        s: 'x',
      });
      const self = {
        value: 3,
        toJSON() {
          return this;
        },
      };
      expect(form(self)).toEqual({ value: 3 });
      let calls = 0;
      const counted = {
        toJSON() {
          calls++;
          return { value: 3, toJSON: () => ({ value: 4 }) };
        },
      };
      expect(form(counted)).toEqual({ value: 3 });
      expect(calls).toBe(1);
    });
    it(`throws for a cyclic answer, as JSON.stringify() does (${how})`, () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      expect(() => form({ result: cyclic })).toThrow(TypeError);
    });
  }
});

it('a live 500 is not a refusal that a seek may answer (issue 1, item 172)', () => {
  expect(
    liveRefusal([[100, 'playAction']], [{ statusCode: 500 }])
  ).toBeUndefined();
});

describe('exportFrameAt', () => {
  const drop = { at: 500, error: 'Error: skipped Seed', loadThrew: false };

  it('fails on a drop at the seek before the frame is compared, though the seek answered 200', async () => {
    await expect(
      exportFrameAt(
        mounted(200, 'a frame unlike live', [drop]),
        500,
        'at 500 ms'
      )
    ).rejects.toThrow(
      '"counter": export dropped its checkpoints at 500 ms: Error: skipped Seed'
    );
  });

  it('fails on a drop at the seek that failed, with the drop', async () => {
    await expect(
      exportFrameAt(mounted(500, '', [drop]), 500, 'at 500 ms')
    ).rejects.toThrow('export dropped its checkpoints at 500 ms');
  });

  it('fails on a status other than 200 with no drop', async () => {
    await expect(
      exportFrameAt(mounted(500, ''), 500, 'at 500 ms')
    ).rejects.toThrow('at 500 ms: goToTime answered {"statusCode":500}');
  });

  // Issue 1, item 82: a seek past an action live refused answers the
  // refusal, with the frame drawn.
  it("takes live's refusal at or after its time, and no other answer", async () => {
    const refusal = { at: 1000, statusCode: 400, statusMessage: 'not now' };
    await expect(
      exportFrameAt(
        mounted(400, 'f', [], 'not now'),
        1000,
        'at 1000 ms',
        refusal
      )
    ).resolves.toEqual({ frame: 'f', candidates: 2 });
    await expect(
      exportFrameAt(mounted(400, 'f', [], 'not now'), 980, 'at 980 ms', refusal)
    ).rejects.toThrow('at 980 ms: goToTime answered');
    await expect(
      exportFrameAt(
        mounted(400, 'f', [], 'another'),
        1200,
        'at 1200 ms',
        refusal
      )
    ).rejects.toThrow('at 1200 ms: goToTime answered');
    await expect(
      exportFrameAt(
        mounted(500, 'f', [], 'not now'),
        1200,
        'at 1200 ms',
        refusal
      )
    ).rejects.toThrow('at 1200 ms: goToTime answered');
    // Whole: the result too (Sol, round 1).
    const withResult = { ...refusal, result: { later: true } };
    const answering = (result: unknown) => ({
      ...mounted(400, 'f'),
      goToTime: async () => ({
        statusCode: 400,
        statusMessage: 'not now',
        result,
      }),
    });
    await expect(
      exportFrameAt(answering({ later: true }), 1200, 'at 1200 ms', withResult)
    ).resolves.toEqual({ frame: 'f', candidates: 2 });
    await expect(
      exportFrameAt(answering({ later: false }), 1200, 'at 1200 ms', withResult)
    ).rejects.toThrow('at 1200 ms: goToTime answered');
    // An Error in the result, on both sides: compared by its message
    // (round 4).
    const failing = { ...refusal, result: { e: new Error('same') } };
    await expect(
      exportFrameAt(
        answering({ e: new Error('same') }),
        1200,
        'at 1200 ms',
        failing
      )
    ).resolves.toEqual({ frame: 'f', candidates: 2 });
    await expect(
      exportFrameAt(
        answering({ e: new Error('other') }),
        1200,
        'at 1200 ms',
        failing
      )
    ).rejects.toThrow('at 1200 ms: goToTime answered');
    // Its keys in another order: the same result (round 2).
    const two = { ...refusal, result: { allowed: ['B'], later: true } };
    await expect(
      exportFrameAt(
        answering({ later: true, allowed: ['B'] }),
        1200,
        'at 1200 ms',
        two
      )
    ).resolves.toEqual({ frame: 'f', candidates: 2 });
  });

  it('gives the frame and the candidates; a drop at another seek is not this one', async () => {
    await expect(
      exportFrameAt(mounted(200, 'f', [drop]), 600, 'at 600 ms')
    ).resolves.toEqual({ frame: 'f', candidates: 2 });
  });
});

// taktful with a shader graphic: with canvases whose drawVerdict the test
// resolves (no WebGPU), frame()'s read and the thumbnail's checks. The page
// functions run here, on a happy-dom window whose globals the tests install
// (the file stays in Node: in the happy-dom environment Vite transforms
// testing.ts as page code).

const DOM_GLOBALS = [
  'window',
  'document',
  'HTMLCanvasElement',
  'KeyframeEffect',
  'getComputedStyle',
] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let dom: Window;
beforeAll(() => {
  dom = new Window({ url: 'http://localhost/' });
  for (const name of DOM_GLOBALS) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      value:
        name === 'window'
          ? dom
          : name === 'getComputedStyle'
            ? dom.getComputedStyle.bind(dom)
            : dom[name],
      configurable: true,
      writable: true,
    });
  }
});
afterAll(async () => {
  for (const name of DOM_GLOBALS) {
    const before = saved.get(name);
    if (before) Object.defineProperty(globalThis, name, before);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  await dom.happyDOM.close();
});

const VERDICT = Symbol.for('tempo.drawVerdict');
const FAILURE = Symbol.for('tempo.drawFailure');

/** A keyed canvas's stand-in: a draw is a new verdict, pending until settled. */
function keyedCanvas(pixels = 'keyed') {
  const canvas = document.createElement('canvas');
  const disposed = Promise.resolve(undefined);
  let verdict: Promise<unknown> = Promise.resolve(undefined);
  const k = {
    canvas,
    failure: undefined as unknown,
    pixels,
    calls: 0,
    /** Reads of the method under the key. */
    lookups: 0,
    /** Calls of toDataURL(). */
    reads: 0,
    /** Runs inside each call of the method, before it answers (a hook that draws). */
    onCall: undefined as (() => void) | undefined,
    /** Runs inside each toDataURL(), before it answers (a hook that draws). */
    onRead: undefined as (() => void) | undefined,
    draw() {
      let settle!: (f: unknown) => void;
      verdict = new Promise((resolve) => (settle = resolve));
      return settle;
    },
    drawn(f: unknown = undefined) {
      verdict = Promise.resolve(f);
    },
    dispose() {
      verdict = disposed;
      k.failure = undefined;
    },
  };
  const method = () => {
    k.calls++;
    k.onCall?.();
    return verdict;
  };
  Object.defineProperty(canvas, VERDICT, {
    get: () => {
      k.lookups++;
      return method;
    },
  });
  Object.defineProperty(canvas, FAILURE, { get: () => k.failure });
  canvas.toDataURL = () => {
    k.reads++;
    k.onRead?.();
    return `data:${k.pixels}`;
  };
  return k;
}

/** A canvas without the key (GLSL-like). */
function plainCanvas(pixels = 'plain') {
  const canvas = document.createElement('canvas');
  const p = { canvas, failure: undefined as unknown, reads: 0, pixels };
  Object.defineProperty(canvas, FAILURE, {
    get: () => {
      p.reads++;
      return typeof p.failure === 'function'
        ? (p.failure as () => unknown)()
        : p.failure;
    },
  });
  canvas.toDataURL = () => `data:${p.pixels}`;
  return p;
}

/** A graphic element with an open shadow root holding the canvases. */
function graphicWith(...canvases: { canvas: HTMLCanvasElement }[]) {
  const el = document.createElement('div');
  const root = el.attachShadow({ mode: 'open' });
  // happy-dom's shadow root may lack getAnimations(); frame() reads none.
  if (typeof root.getAnimations !== 'function') {
    (root as unknown as { getAnimations(): Animation[] }).getAnimations =
      () => [];
  }
  for (const c of canvases) root.append(c.canvas);
  document.body.append(el);
  return el;
}

const failure = (message: string) =>
  Object.assign(new Error(message), { name: 'TempoError', code: 'draw' });
const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  document.body.replaceChildren();
});

/** A <video> keyed as a media target keys it: a verdict it settles later. */
function keyedVideo(time = 0) {
  const el = document.createElement('video');
  let verdict: Promise<unknown> = Promise.resolve(undefined);
  const v = {
    canvas: el as unknown as HTMLCanvasElement,
    failure: undefined as unknown,
    time,
    calls: 0,
    draw() {
      let settle!: (f: unknown) => void;
      verdict = new Promise((resolve) => (settle = resolve));
      return settle;
    },
  };
  Object.defineProperty(el, 'currentTime', { get: () => v.time });
  Object.defineProperty(el, 'paused', { get: () => true });
  Object.defineProperty(el, VERDICT, {
    value: () => {
      v.calls++;
      return verdict;
    },
  });
  Object.defineProperty(el, FAILURE, { get: () => v.failure });
  return v;
}

describe('frame() with media elements (item 11)', () => {
  it("settles a media element's verdict before it reads, and holds each one's currentTime and paused", async () => {
    const v = keyedVideo(1.02);
    const settle = v.draw();
    const graphic = graphicWith(v);
    const frame = frameOf(graphic);
    expect(frame).toBeInstanceOf(Promise);
    // Read only after the verdict: the time the seek reached.
    v.time = 1.06;
    settle(undefined);
    await expect(frame).resolves.toContain('currentTime=1.06;paused=true');
  });

  it("throws for a media element's failed verdict, naming the element", async () => {
    const v = keyedVideo();
    const settle = v.draw();
    const frame = frameOf(graphicWith(v));
    settle(failure('media: the seek to frame 3 did not reach seeked'));
    await expect(frame).rejects.toThrow(
      'frame(): a <video> does not show its current frame: media: the seek to frame 3 did not reach seeked'
    );
  });

  it('reads a failure that stands after the verdicts settle', async () => {
    const v = keyedVideo();
    v.failure = failure('media: the element failed');
    await expect(frameOf(graphicWith(v))).rejects.toThrow(
      'frame(): a <video> does not show its current frame: media: the element failed'
    );
  });

  it("the thumbnail's check lists media elements beside canvases, naming a <video>", async () => {
    const v = keyedVideo();
    const settle = v.draw();
    const graphic = graphicWith(v);
    const check = checkCanvases(graphic, 'thumb');
    settle(failure('media: no animation frame came'));
    await expect(check).rejects.toThrow(
      'renderThumbnail: a <video> of "thumb" does not show its current frame: media: no animation frame came'
    );
  });

  it('throws a media failure recorded while the animations are read (Sol)', async () => {
    const v = keyedVideo();
    const g = graphicWith(v);
    const label = document.createElement('span');
    g.shadowRoot!.append(label);
    const effect = new KeyframeEffect(label, [{ opacity: 0 }, { opacity: 1 }]);
    const getKeyframes = effect.getKeyframes.bind(effect);
    effect.getKeyframes = () => {
      v.failure = failure('media: animation inspection failed');
      return getKeyframes();
    };
    (g.shadowRoot as unknown as { getAnimations(): unknown[] }).getAnimations =
      () => [{ playState: 'paused', effect }];
    await expect(frameOf(g)).rejects.toThrow(
      'frame(): a <video> does not show its current frame: media: animation inspection failed'
    );
  });

  it('waits for a media draw started while the animations are read, and reads again (Sol)', async () => {
    const v = keyedVideo(1);
    const g = graphicWith(v);
    let drew = false;
    let finish: (value: unknown) => void = () => {};
    (g.shadowRoot as unknown as { getAnimations(): unknown[] }).getAnimations =
      () => {
        if (!drew) {
          drew = true;
          finish = v.draw();
          v.time = 1.5;
        }
        return [];
      };
    let ended = false;
    const frame = Promise.resolve(frameOf(g));
    void frame.then(() => {
      ended = true;
    });
    await tick();
    expect(ended).toBe(false);
    v.time = 2;
    finish(undefined);
    expect(await frame).toContain('currentTime=2;paused=true');
  });

  it('a media element that draws at every read fails the read as kept drawing', async () => {
    const v = keyedVideo();
    const g = graphicWith(v);
    (g.shadowRoot as unknown as { getAnimations(): unknown[] }).getAnimations =
      () => {
        v.draw()(undefined);
        return [];
      };
    await expect(Promise.resolve(frameOf(g))).rejects.toThrow(
      'frame(): a media element kept drawing while it was read'
    );
  });

  it('a media element without a verdict is in the frame, read at once', () => {
    const el = document.createElement('video');
    const frame = frameOf(graphicWith({ canvas: el as never }));
    expect(typeof frame).toBe('string');
    expect(frame).toContain('currentTime=0;paused=true');
  });
});

describe('frame() with keyed canvases (§7, "Export")', () => {
  it('reads canvases without the key synchronously, with no verdict taken', () => {
    const p = plainCanvas();
    const frame = frameOf(graphicWith(p));
    expect(typeof frame).toBe('string');
    expect(frame).toContain('data:plain');
    expect(p.reads).toBe(1);
  });

  it('gives a promise with a keyed canvas, the pixels read in the same turn as the verdicts, and passes once they succeed', async () => {
    const k = keyedCanvas();
    const settle = k.draw();
    const frame = frameOf(graphicWith(k));
    expect(frame).toBeInstanceOf(Promise);
    // Read in the call: a later change of pixels is not in the frame.
    k.pixels = 'later';
    settle(undefined);
    await expect(frame).resolves.toContain('data:keyed');
    // Taken before the pixels and after them, the method looked up in each.
    expect([k.calls, k.lookups]).toEqual([2, 2]);
  });

  it('throws for a captured draw whose verdict is a failure, also when a later draw has ended the failure before the verdict came (two canvases, the second late)', async () => {
    const a = keyedCanvas('a');
    const b = keyedCanvas('b');
    const settleA = a.draw();
    const settleB = b.draw();
    const frame = frameOf(graphicWith(a, b)) as Promise<string>;
    const f = failure('shader: the upload failed');
    // A draws again and succeeds; its failure has ended.
    a.drawn();
    settleA(f);
    await tick();
    settleB(undefined);
    const e = await frame.then(
      () => null,
      (x: unknown) => x as Error
    );
    expect(e?.message).toBe(
      'frame(): a canvas does not show its current frame: shader: the upload failed'
    );
    expect(e?.cause).toBe(f);
  });

  it('with a failed GLSL-like canvas and a tainted canvas, throws the failure, not a SecurityError', () => {
    const tainted = plainCanvas();
    tainted.canvas.toDataURL = () => {
      throw new DOMException('tainted', 'SecurityError');
    };
    const glsl = plainCanvas();
    const f = failure('shader: INVALID_OPERATION after the draw');
    glsl.failure = f;
    let thrown: unknown;
    try {
      frameOf(graphicWith(tainted, glsl));
    } catch (e) {
      thrown = e;
    }
    expect((thrown as Error).cause).toBe(f);
  });

  it('right after a draw that recovers from a failure, throws that failure while the draw is unsettled, and passes once it has settled', async () => {
    const k = keyedCanvas();
    const f = failure('shader: the earlier draw failed');
    k.failure = f;
    const settle = k.draw();
    const g = graphicWith(k);
    expect(() => frameOf(g)).toThrow(
      'frame(): a canvas does not show its current frame: shader: the earlier draw failed'
    );
    settle(undefined);
    k.failure = undefined;
    await expect(frameOf(g)).resolves.toContain('data:keyed');
  });

  it('reads again when a hook drew during the read, and throws after three reads with draws during each', async () => {
    const k = keyedCanvas();
    let reads = 0;
    k.onRead = () => {
      if (++reads === 1) k.drawn();
    };
    const g = graphicWith(k);
    await expect(frameOf(g)).resolves.toContain('data:keyed');
    expect(reads).toBe(2);
    expect(k.lookups).toBe(4);

    k.onRead = () => k.drawn();
    k.lookups = 0;
    expect(() => frameOf(g)).toThrow(
      'frame(): a canvas kept drawing while it was read'
    );
    expect(k.lookups).toBe(6);
  });

  it('looks the method up in each capture and calls it on the canvas: one a draw during the pixel read installs gives the verdict taken after it', async () => {
    const canvas = document.createElement('canvas');
    const receivers: unknown[] = [];
    const settled: Promise<unknown> = Promise.resolve(undefined);
    let method = function (this: unknown): Promise<unknown> {
      receivers.push(this);
      return settled;
    };
    let lookups = 0;
    Object.defineProperty(canvas, VERDICT, {
      get: () => {
        lookups++;
        return method;
      },
    });
    const f = failure('shader: the draw during the read failed');
    let pixels = 'old';
    let reads = 0;
    canvas.toDataURL = () => {
      if (++reads === 1) {
        // A hook draws: new pixels, and a new method with the new verdict.
        pixels = 'new';
        const fresh = Promise.resolve(f);
        method = function (this: unknown) {
          receivers.push(this);
          return fresh;
        };
      }
      return `data:${pixels}`;
    };
    const frame = frameOf(graphicWith({ canvas })) as Promise<string>;
    await expect(frame).rejects.toThrow(
      'frame(): a canvas does not show its current frame: shader: the draw during the read failed'
    );
    // Read again, as the verdict taken after the first read changed.
    expect([reads, lookups]).toEqual([2, 4]);
    expect(receivers.every((r) => r === canvas)).toBe(true);
  });

  it('collects the animations for each read: a read again after a hook drew holds what that read showed', async () => {
    const k = keyedCanvas();
    const g = graphicWith(k);
    const label = document.createElement('span');
    label.textContent = 'label';
    g.shadowRoot!.append(label);
    const animations: unknown[] = [];
    (g.shadowRoot as unknown as { getAnimations(): unknown[] }).getAnimations =
      () => animations;
    let reads = 0;
    k.onRead = () => {
      if (++reads > 1) return;
      // The redraw adds a paused animation of the label's opacity.
      k.drawn();
      animations.push({
        playState: 'paused',
        effect: new KeyframeEffect(label, [{ opacity: 0 }, { opacity: 1 }]),
      });
    };
    const retried = await frameOf(g);
    expect(reads).toBe(2);
    expect(retried).toContain('{opacity:');
    expect(retried).toBe(await frameOf(g));
  });

  it("collects the animations before reading drawFailure, as on main: a failure that reading an effect's keyframes records fails a frame without keyed canvases", () => {
    const p = plainCanvas();
    const g = graphicWith(p);
    const label = document.createElement('span');
    g.shadowRoot!.append(label);
    const effect = new KeyframeEffect(label, [{ opacity: 0 }, { opacity: 1 }]);
    const keyframes = effect.getKeyframes.bind(effect);
    effect.getKeyframes = () => {
      p.failure = failure('upload failed');
      return keyframes();
    };
    (g.shadowRoot as unknown as { getAnimations(): unknown[] }).getAnimations =
      () => [{ playState: 'paused', effect }];
    expect(() => frameOf(g)).toThrow('upload failed');
  });

  it('a verdict method that draws once on a keyed canvas listed after it: the frame holds the new pixels with the new verdict, read once', async () => {
    const a = keyedCanvas('a');
    const b = keyedCanvas('b');
    const f = failure('shader: the draw the verdict made failed');
    a.onCall = () => {
      if (a.calls > 1) return;
      b.pixels = 'b-new';
      b.drawn();
    };
    await expect(frameOf(graphicWith(a, b))).resolves.toContain('data:b-new');
    expect([a.reads, b.reads]).toEqual([1, 1]);

    // The verdict is the new draw's: a failing one fails the frame.
    const c = keyedCanvas('c');
    const d = keyedCanvas('d');
    c.onCall = () => {
      if (c.calls === 1) d.drawn(f);
    };
    await expect(frameOf(graphicWith(c, d))).rejects.toThrow(
      'shader: the draw the verdict made failed'
    );
    expect(d.reads).toBe(1);
  });

  it('a verdict method that draws on a keyed canvas listed after it at every call: frame() throws as kept drawing', () => {
    const a = keyedCanvas('a');
    const b = keyedCanvas('b');
    a.onCall = () => b.drawn();
    expect(() => frameOf(graphicWith(a, b))).toThrow(
      'frame(): a canvas kept drawing while it was read'
    );
    expect(b.reads).toBe(3);
  });

  for (const keyed of [false, true]) {
    it(`a failure whose message cannot be read still fails it, with the failure as cause (${keyed ? 'a verdict' : 'a getter'})`, async () => {
      const f = Object.create(null) as object;
      const k = keyedCanvas();
      const p = plainCanvas();
      if (keyed) k.drawn(f);
      else p.failure = f;
      const g = graphicWith(keyed ? k : p);
      const e = await Promise.resolve()
        .then(() => frameOf(g))
        .then(
          () => null,
          (x: unknown) => x as Error
        );
      expect(e?.message).toContain(
        'a thrown object whose message cannot be read'
      );
      expect(e?.cause).toBe(f);
    });
  }
});

describe('frame() with a WGSL shader on the fake WebGPU', () => {
  let env: Env;
  beforeEach(() => {
    env = setUp({ timers: false });
  });
  afterEach(() => tearDown());

  /** A WGSL shader whose canvas's pixels name the frames the fake drew. */
  async function wgsl(tex = gpuTexture()) {
    const canvas = document.createElement('canvas');
    canvas.toDataURL = () => `data:wgsl-${env.fake.frames.length}`;
    const shader = createWgslShader({
      canvas,
      width: 4,
      height: 4,
      fragment:
        'struct Uniforms { glow: f32 }\n@fragment fn f(@location(0) uv: vec2f) -> @location(0) vec4f { return textureSampleLevel(tex, smp, uv, 0.0) * u.glow; }',
      uniforms: { glow: 1 },
      textures: { tex: { texture: tex, source: 'A' } },
      onError: () => {},
    });
    await ready(shader);
    return { canvas, shader, tex };
  }

  it('a verdict promise given an own then by a test is refused (frozen), and frame() sees the failure', async () => {
    const w = await wgsl();
    env.fake.hold = (p) => p.label === 'draw';
    w.shader.set({ glow: 0.5 });
    const frame = frameOf(graphicWith(w)) as Promise<string>;
    const verdict = (w.canvas as unknown as Record<symbol, () => unknown>)[
      VERDICT
    ]!();
    const then = (resolve: (v: unknown) => void) => resolve(undefined);
    expect(() =>
      Object.defineProperty(verdict, 'then', { value: then })
    ).toThrow(TypeError);
    env.fake.hold = () => false;
    for (const set of env.fake.pending('draw')) {
      set.resolve(new GPUValidationError('late'));
    }
    await flush();
    await expect(frame).rejects.toThrow(
      'frame(): a canvas does not show its current frame: shader: GPU validation error: late'
    );
  });

  it("a custom keyed canvas whose drawVerdict draws on a WGSL canvas listed after it: once, the frame holds the WGSL canvas's new pixels and that draw's verdict; at every capture, frame() throws as kept drawing", async () => {
    const w = await wgsl();
    const a = keyedCanvas('a');
    a.onCall = () => {
      if (a.calls === 1) w.shader.set({ glow: 0.25 });
    };
    const drawn = env.fake.frames.length;
    const frame = await frameOf(graphicWith(a, w));
    expect(frame).toContain(`data:wgsl-${drawn + 1}`);
    expect(env.fake.frames.length).toBe(drawn + 1);

    // The new draw fails late: the frame fails with it.
    const b = keyedCanvas('b');
    b.onCall = () => {
      if (b.calls !== 1) return;
      env.fake.device.failNext('writeBuffer', {
        kind: 'validation',
        message: 'the draw the verdict made',
      });
      w.shader.set({ glow: 0.5 });
    };
    await expect(frameOf(graphicWith(b, w))).rejects.toThrow(
      'shader: GPU validation error: the draw the verdict made'
    );

    // A draw that succeeds ends the failure.
    w.shader.set({ glow: 1 });
    await flush();
    const c = keyedCanvas('c');
    c.onCall = () => w.shader.set({ glow: 0.75 });
    expect(() => frameOf(graphicWith(c, w))).toThrow(
      'frame(): a canvas kept drawing while it was read'
    );
  });

  it("a texture's refused canvas (webgl2) fails frame() at once, by drawFailure; an upload that fails late for two draws fails the frame of the second", async () => {
    const w = await wgsl();
    w.tex.hook = (s) => (s === 'gl' ? taggedCanvas('gl', 'webgl2') : undefined);
    w.shader.set({ tex: 'gl' });
    expect(() => frameOf(graphicWith(w))).toThrow('whose context is not 2D');
    w.tex.hook = undefined;
    w.shader.set({ tex: 'A' });
    await flush();
    env.fake.hold = (pop) => pop.label === 'upload';
    w.shader.set({ tex: 'B' });
    w.shader.set({ glow: 0.5 });
    const frame = frameOf(graphicWith(w)) as Promise<string>;
    env.fake.hold = () => false;
    for (const set of env.fake.pending('upload')) {
      set.resolve(new GPUValidationError('upload failed'));
    }
    await flush();
    await expect(frame).rejects.toThrow('GPU validation error: upload failed');
  });
});

describe('renderThumbnail() checks what it captures (§7, "Thumbnails and capture")', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'taktful-thumb-'));
  const id = 'thumb';
  writeFileSync(
    join(outDir, `${outputName(id)}.ograf.json`),
    JSON.stringify({ main: `${outputName(id)}.mjs` })
  );
  afterAll(() => rmSync(outDir, { recursive: true, force: true }));

  interface Setup {
    canvases?: { canvas: HTMLCanvasElement }[];
    load?: number;
    play?: number;
    goToTime?: number;
    /** Runs in the graphic's play or goToTime. */
    onShow?: () => void;
    /** Runs inside the screenshot. */
    onShot?: () => void;
    /** Gets the page's 'close' handlers. */
    closers?: (() => void)[];
  }

  /**
   * A Page whose evaluate() runs the page functions here: the mount's gives
   * the graphic, the scaling's a fixed PNG; the screenshot runs onShot.
   */
  const pageFor = (setup: Setup) => {
    const graphic = graphicWith(
      ...(setup.canvases ?? [])
    ) as unknown as HTMLElement &
      Record<string, (p: unknown) => Promise<unknown>>;
    const answer = (statusCode = 200) => {
      setup.onShow?.();
      return Promise.resolve({ statusCode });
    };
    graphic.playAction = () => answer(setup.play);
    graphic.goToTime = () => answer(setup.goToTime);
    graphic.setActionsSchedule = async () => undefined;
    const win = window as unknown as { __graphics?: unknown[] };
    const page = {
      goto: async () => null,
      once: (event: string, fn: () => void) => {
        if (event === 'close') setup.closers?.push(fn);
        return page;
      },
      evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => {
        if (arg && typeof arg === 'object' && 'main' in arg) {
          win.__graphics = [graphic];
          return {
            index: 0,
            loadResult: { statusCode: setup.load ?? 200 },
            selfDefined: [],
          };
        }
        if (arg && typeof arg === 'object' && 'shot' in arg) return 'AAAA';
        return fn(arg);
      },
      locator: () => ({
        screenshot: async () => {
          setup.onShot?.();
          return Buffer.from('');
        },
      }),
    };
    return page as unknown as Page;
  };
  const thumbnail = (
    setup: Setup,
    options: Parameters<typeof renderThumbnail>[2] = {}
  ) =>
    renderThumbnail(pageFor(setup), id, { outDir, ...options }).then(
      () => 'passed',
      (e: unknown) => (e as Error).message
    );
  const modes = ['realtime', 'non-realtime'] as const;

  it('passes a graphic whose canvases are well, in both modes', async () => {
    for (const renderType of modes) {
      const k = keyedCanvas();
      const p = plainCanvas();
      const settle = k.draw();
      expect(
        await thumbnail(
          {
            canvases: [k, p],
            onShow: () => setTimeout(() => settle(undefined), 0),
          },
          { renderType }
        ),
        renderType
      ).toBe('passed');
    }
  });

  // Issue 1, item 73: the frame after a failed seek can't be relied on, so
  // one the test never reads is printed when the page closes.
  describe("goToTime()'s answer", () => {
    const warnings = async (run: (g: MountedGraphic) => Promise<void>) => {
      const closers: (() => void)[] = [];
      const g = await mount(pageFor({ goToTime: 500, closers }), id, {
        outDir,
      });
      await run(g);
      const warned: string[] = [];
      const warn = console.warn;
      console.warn = (...args: unknown[]) => void warned.push(args.join(' '));
      try {
        for (const close of closers) close();
      } finally {
        console.warn = warn;
      }
      return warned;
    };

    it('warns, as the page closes, of a failed seek whose answer the test never read', async () => {
      expect(
        await warnings(async (g) => {
          await g.goToTime(250);
        })
      ).toEqual([unreadSeekMessage(id, 250, { statusCode: 500 })]);
      expect(unreadSeekMessage(id, 250, { statusCode: 500 })).toBe(
        'taktful/testing: "thumb": goToTime(250) answered {"statusCode":500}, and the test never read the answer. ' +
          "A seek answers other than 200 when it failed, and then what the graphic shows can't be relied on (it may still show the frame before the seek), or, with the frame drawn, when the time is at or after a scheduled action the graphic refused; either way what the test read or screenshotted after it may not be what it expected. " +
          'Check what goToTime() answers: expect(await g.goToTime(t)).toMatchObject({ statusCode: 200 }).'
      );
    });

    it('does not warn of an answer the test read, later or at once, by expect() or a property; the answer is as the graphic gave it', async () => {
      expect(
        await warnings(async (g) => {
          const later = await g.goToTime(100);
          expect(await g.goToTime(200)).toMatchObject({ statusCode: 500 });
          expect(await g.goToTime(300)).toEqual({ statusCode: 500 });
          expect(JSON.stringify(await g.goToTime(400))).toBe(
            '{"statusCode":500}'
          );
          expect(
            ((await g.goToTime(500)) as { statusCode: number }).statusCode
          ).toBe(500);
          expect(later).not.toMatchObject({ statusCode: 200 });
        })
      ).toEqual([]);
    });

    it('gives a failed answer that clones, spreads, compares and turns into JSON as the plain answer does', async () => {
      let answer: unknown;
      const warned = await warnings(async (g) => {
        answer = await g.goToTime(100);
        expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
        expect(structuredClone(answer)).toStrictEqual({ statusCode: 500 });
      });
      expect(warned).toEqual([]);
      expect({ ...(answer as object) }).toStrictEqual({ statusCode: 500 });
      expect(answer).toStrictEqual({ statusCode: 500 });
      expect(Object.keys(answer as object)).toEqual(['statusCode']);
      expect(JSON.stringify(answer)).toBe('{"statusCode":500}');
      expect(inspect(answer)).toBe(inspect({ statusCode: 500 }));
    });

    it('counts console.log() as reading it, and not its truthiness, its keys alone or toBe()', async () => {
      // Formatted as console.log() formats it, and not printed.
      const log = console.log;
      console.log = (...args: unknown[]) => void format(...args);
      try {
        expect(
          await warnings(async (g) => {
            console.log(await g.goToTime(100));
          })
        ).toEqual([]);
      } finally {
        console.log = log;
      }
      expect(
        await warnings(async (g) => {
          const answer = await g.goToTime(250);
          expect(answer).toBeTruthy();
          expect(answer).toBe(answer);
          expect(Object.keys(answer as object)).toHaveLength(1);
        })
      ).toEqual([unreadSeekMessage(id, 250, { statusCode: 500 })]);
    });

    it('reads the answer of a seek exportFrameAt() fails with a drop, so it is not also warned of', async () => {
      let failure: unknown;
      expect(
        await warnings(async (g) => {
          failure = await exportFrameAt(
            {
              id: g.id,
              goToTime: g.goToTime,
              frame: async () => '',
              tempoProbe: async () => ({
                candidates: 2,
                drops: [{ at: 250, error: 'boom', loadThrew: true }],
              }),
            },
            250,
            'at 250 ms'
          ).catch((error: unknown) => error);
        })
      ).toEqual([]);
      expect(String(failure)).toContain(
        'export dropped its checkpoints at 250 ms'
      );
    });

    it('does not watch a seek that answered 200', async () => {
      const closers: (() => void)[] = [];
      const g = await mount(pageFor({ closers }), id, { outDir });
      await g.goToTime(250);
      expect(closers).toEqual([]);
    });
  });

  it('fails a mount whose load() answers other than 200, a default play() other than 200, and a goToTime(0) that answers 500', async () => {
    expect(await thumbnail({ load: 500 })).toBe(
      'renderThumbnail: "thumb": load() answered {"statusCode":500}'
    );
    expect(await thumbnail({ play: 400 })).toBe(
      'renderThumbnail: "thumb": play() answered {"statusCode":400}'
    );
    expect(
      await thumbnail({ goToTime: 500 }, { renderType: 'non-realtime' })
    ).toBe('renderThumbnail: "thumb": goToTime(0) answered {"statusCode":500}');
  });

  it('fails for a late failure during show, in real time and in non-real time', async () => {
    for (const renderType of modes) {
      const k = keyedCanvas();
      const f = failure('shader: a late GPU error');
      expect(
        await thumbnail(
          {
            canvases: [k],
            onShow: () => {
              const settle = k.draw();
              setTimeout(() => settle(f), 0);
            },
          },
          { renderType }
        ),
        renderType
      ).toBe(
        'renderThumbnail: a canvas of "thumb" does not show its current frame: shader: a late GPU error'
      );
    }
  });

  it('fails a GLSL-like canvas with a failure after show, which passed on main', async () => {
    const p = plainCanvas();
    expect(
      await thumbnail({
        canvases: [p],
        onShow: () =>
          (p.failure = failure('shader: the WebGL context is lost')),
      })
    ).toContain(
      'does not show its current frame: shader: the WebGL context is lost'
    );
  });

  describe('after a custom show', () => {
    it('that drops a seek’s 500: a canvas whose verdict fails fails it', async () => {
      const k = keyedCanvas();
      const settle = k.draw();
      const result = await thumbnail(
        { canvases: [k], goToTime: 500 },
        {
          renderType: 'non-realtime',
          show: async (g) => {
            await g.goToTime(100); // its 500 dropped
            settle(failure('shader: the seek’s draw failed'));
          },
        }
      );
      expect(result).toContain('shader: the seek’s draw failed');
    });

    it('that draws after its last seek: the draw’s failing verdict fails it', async () => {
      const k = keyedCanvas();
      const result = await thumbnail(
        { canvases: [k] },
        {
          renderType: 'non-realtime',
          show: async (g) => {
            await g.goToTime(100);
            const settle = k.draw();
            setTimeout(
              () => settle(failure('shader: drawn after the seek')),
              0
            );
          },
        }
      );
      expect(result).toContain('shader: drawn after the seek');
    });

    it('that does not seek at all: a canvas with a failure fails it', async () => {
      const p = plainCanvas();
      p.failure = failure('shader: never drawn well');
      const result = await thumbnail(
        { canvases: [p] },
        { renderType: 'non-realtime', show: async () => {} }
      );
      expect(result).toContain('shader: never drawn well');
    });
  });

  it('fails, in both modes, for a draw made between the check and the screenshot whose verdict fails after the screenshot, also when the canvas leaves the stage after it', async () => {
    for (const renderType of modes) {
      for (const leaves of [false, true]) {
        const k = keyedCanvas();
        const f = failure('shader: drawn inside the screenshot');
        const result = await thumbnail(
          {
            canvases: [k],
            onShot: () => {
              const settle = k.draw();
              if (leaves) k.canvas.remove();
              setTimeout(() => settle(f), 0);
            },
          },
          { renderType }
        );
        expect(result, `${renderType}, leaves ${leaves}`).toBe(
          'renderThumbnail: a canvas of "thumb" does not show its captured frame: shader: drawn inside the screenshot'
        );
      }
    }
  });

  it('the check waits on a canvas swapped in during it, and bounds a canvas that keeps drawing at three waits', async () => {
    const a = keyedCanvas();
    const b = keyedCanvas();
    const g = graphicWith(a);
    const settleA = a.draw();
    const settleB = b.draw();
    const checking = checkCanvases(g, 'swap').then(
      () => 'passed',
      (e: unknown) => (e as Error).message
    );
    a.canvas.replaceWith(b.canvas);
    settleA(undefined);
    await tick();
    settleB(failure('shader: B failed'));
    expect(await checking).toContain('shader: B failed');

    // A new promise at every call: a canvas that draws at every task.
    const busy = document.createElement('canvas');
    Object.defineProperty(busy, VERDICT, {
      value: () => Promise.resolve(undefined),
    });
    const h = graphicWith({ canvas: busy });
    await expect(checkCanvases(h, 'busy')).rejects.toThrow(
      'renderThumbnail: a canvas of "busy" kept drawing during the check'
    );
  });

  it('after a wait, the check sweeps also when the last keyed canvas has left: a failed canvas without the key swapped in for it fails it, also when it leaves before the screenshot', async () => {
    const a = keyedCanvas();
    const p = plainCanvas();
    const f = failure('shader: the swapped canvas failed');
    p.failure = f;
    const g = graphicWith(a);
    const settle = a.draw();
    const checking = checkCanvases(g, 'swap');
    a.canvas.replaceWith(p.canvas);
    settle(undefined);
    await expect(checking).rejects.toThrow(
      'renderThumbnail: a canvas of "swap" does not show its current frame: shader: the swapped canvas failed'
    );

    for (const renderType of modes) {
      const b = keyedCanvas();
      const q = plainCanvas();
      q.failure = f;
      expect(
        await thumbnail(
          {
            canvases: [b],
            onShow: () => {
              const settleB = b.draw();
              setTimeout(() => {
                b.canvas.replaceWith(q.canvas);
                settleB(undefined);
              }, 0);
            },
            onShot: () => q.canvas.remove(),
          },
          { renderType }
        ),
        renderType
      ).toBe(
        'renderThumbnail: a canvas of "thumb" does not show its current frame: shader: the swapped canvas failed'
      );
    }
  });

  it('the check takes the verdicts again after the final sweep: a getter that starts a draw on a keyed canvas that passed is waited on, and its failing verdict fails it', async () => {
    const a = keyedCanvas();
    const p = plainCanvas();
    const g = graphicWith(a, p);
    const late = failure('shader: the getter started a draw');
    let started = false;
    // The sweep is the second read of the getter in the check.
    p.failure = () => {
      if (p.reads === 2 && !started) {
        started = true;
        const settle = a.draw();
        setTimeout(() => settle(late), 0);
      }
      return undefined;
    };
    await expect(checkCanvases(g, 'sweep')).rejects.toThrow(
      'renderThumbnail: a canvas of "sweep" does not show its current frame: shader: the getter started a draw'
    );
    expect(started).toBe(true);
  });

  // Issue 1, item 36: an argument for host() and eval()'s function, which
  // is sent as source text (the page functions run here, as in the page);
  // item 44: the graphic's index.
  describe('the mount handle', () => {
    it('host() and eval() hand arg to fn as its second argument, with its type inferred', async () => {
      const k = keyedCanvas();
      const page = pageFor({ canvases: [k] });
      const g = await mount(page, id, { outDir });
      const host = g.host((el, a) => `${el.tagName}:${a.n + 1}`, { n: 1 });
      expectTypeOf(host).toEqualTypeOf<Promise<string>>();
      expect(await host).toBe('DIV:2');
      const evaluated = g.eval(
        'canvas',
        (el, [a, b]) => el.tagName.length + a * b,
        [2, 3] as [number, number]
      );
      expectTypeOf(evaluated).toEqualTypeOf<Promise<number>>();
      expect(await evaluated).toBe(12);
      // @ts-expect-error: arg must be what fn takes
      void g.host((el, a: number) => a, 'one');
      // An async fn's promise is awaited, in the page as by Playwright.
      expectTypeOf(g.host(async (_el, n) => n + 1, 1)).toEqualTypeOf<
        Promise<number>
      >();
      expectTypeOf(g.host(async () => 'one')).toEqualTypeOf<Promise<string>>();
      expectTypeOf(g.eval('canvas', async (_el, n) => n + 1, 1)).toEqualTypeOf<
        Promise<number>
      >();
      expectTypeOf(g.eval('canvas', async () => 'one')).toEqualTypeOf<
        Promise<string>
      >();
      expect(await g.host(async (_el, n) => n + 1, 1)).toBe(2);
    });

    it("gives the graphic's index in window.__graphics", async () => {
      const page = pageFor({});
      const g = await mount(page, id, { outDir });
      expect(g.index).toBe(0);
      expect(
        (window as unknown as { __graphics: unknown[] }).__graphics[g.index]
      ).toBe(await g.host((el) => el));
    });

    it('host() and eval() keep the one-argument forms', async () => {
      const page = pageFor({ canvases: [keyedCanvas()] });
      const g = await mount(page, id, { outDir });
      expect(await g.host((el) => el.shadowRoot?.mode)).toBe('open');
      expect(await g.eval('canvas', (el) => el.tagName)).toBe('CANVAS');
    });

    it("host()'s fn does not reach a variable it closes over: pass it as arg", async () => {
      const page = pageFor({});
      const g = await mount(page, id, { outDir });
      const x = 1;
      await expect(g.host(() => x)).rejects.toThrow(ReferenceError);
      expect(await g.host((_el, y) => y, x)).toBe(1);
    });
  });

  // Issue 1, item 52: the stage watch on in non-real-time mounts.
  describe("mount()'s stage watch", () => {
    /** What mount() hands the page for `options`. */
    const handed = async (options: Parameters<typeof mount>[2]) => {
      let arg: { tempo?: object } | undefined;
      const page = {
        goto: async () => null,
        evaluate: async (_fn: unknown, a: { tempo?: object }) => {
          arg = a;
          return { index: 0, loadResult: { statusCode: 200 }, selfDefined: [] };
        },
      } as unknown as Page;
      await mount(page, id, { outDir, ...options });
      return arg?.tempo;
    };

    it("asks for 'watch' of the hooks only in non-real time, not in real time", async () => {
      expect(await handed({ renderType: 'non-realtime' })).toEqual({
        checkpoints: 'watch',
        hooksOnly: true,
      });
      expect(
        await handed({ renderType: 'non-realtime', tempo: { probe: true } })
      ).toEqual({ checkpoints: 'watch', hooksOnly: true, probe: true });
      expect(await handed({})).toEqual({});
      expect(await handed({ renderType: 'realtime' })).toEqual({});
    });

    it("keeps checkpoints and probe as given, 'check' included", async () => {
      expect(
        await handed({
          renderType: 'non-realtime',
          tempo: { checkpoints: 'check', probe: true },
        })
      ).toEqual({ checkpoints: 'check', probe: true });
      // 'watch' asked for watches the stage between calls too.
      expect(
        await handed({
          renderType: 'non-realtime',
          tempo: { checkpoints: 'watch' },
        })
      ).toEqual({ checkpoints: 'watch' });
      expect(
        await handed({
          renderType: 'realtime',
          tempo: { checkpoints: 'watch' },
        })
      ).toEqual({ checkpoints: 'watch' });
    });

    it('is turned off with stageWatch: false, which refuses checkpoints', async () => {
      expect(
        await handed({
          renderType: 'non-realtime',
          tempo: { stageWatch: false, probe: true },
        })
        // The kept-loop check stays on (issue 1, item 150).
      ).toEqual({ probe: true, keptLoops: true });
      await expect(
        handed({
          renderType: 'non-realtime',
          tempo: { stageWatch: false, checkpoints: 'watch' },
        })
      ).rejects.toThrow(
        "mount: tempo.checkpoints 'watch' watches the stage, so it cannot go with stageWatch: false"
      );
    });
  });

  // Issue 1, item 11: the media guard of non-real-time mounts.
  describe("mount()'s media guard", () => {
    /** What mount() hands the page for the guard, given `options`. */
    const handed = async (options: Parameters<typeof mount>[2]) => {
      let arg: { guard?: { id: string }; mediaGuard?: unknown } | undefined;
      const page = {
        goto: async () => null,
        evaluate: async (_fn: unknown, a: typeof arg) => {
          arg = a;
          return { index: 0, loadResult: { statusCode: 200 }, selfDefined: [] };
        },
      } as unknown as Page;
      await mount(page, id, { outDir, ...options });
      // The option itself stays in Node.
      expect(arg && 'mediaGuard' in arg).toBe(false);
      return arg?.guard?.id;
    };

    it('is on in non-real time, off in real time and with mediaGuard: false', async () => {
      expect(await handed({ renderType: 'non-realtime' })).toBe(id);
      expect(
        await handed({ renderType: 'non-realtime', mediaGuard: true })
      ).toBe(id);
      // Beside the stage watch's opt-out, which leaves it on.
      expect(
        await handed({
          renderType: 'non-realtime',
          tempo: { stageWatch: false },
        })
      ).toBe(id);
      expect(
        await handed({ renderType: 'non-realtime', mediaGuard: false })
      ).toBeUndefined();
      expect(await handed({})).toBeUndefined();
      expect(await handed({ renderType: 'realtime' })).toBeUndefined();
    });

    /** A media element, playing or paused. */
    const media = (
      tag: 'video' | 'audio',
      playing: boolean,
      attributes: Record<string, string> = {}
    ) => {
      const el = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) {
        el.setAttribute(name, value);
      }
      Object.defineProperty(el, 'paused', { get: () => !playing });
      return el;
    };

    it('finds playing media in the element, its shadow root and the shadow roots inside', () => {
      const graphic = document.createElement('div');
      const root = graphic.attachShadow({ mode: 'open' });
      const inner = document.createElement('div');
      inner.className = 'card';
      const nested = inner.attachShadow({ mode: 'open' });
      const sourced = media('video', true, { class: 'wipe' });
      const source = document.createElement('source');
      source.setAttribute('src', '/assets/wipe.webm');
      sourced.append(source);
      nested.append(sourced);
      // Two shadow roots down: both hosts are named.
      const deep = document.createElement('span');
      deep.id = 'deep';
      deep
        .attachShadow({ mode: 'open' })
        .append(media('video', true, { src: 'deep.webm' }));
      nested.append(deep);
      root.append(
        media('video', false, { src: 'still.webm' }),
        media('video', true, {
          id: 'bg',
          class: 'loop wide',
          src: 'a/b/loop.webm',
        }),
        inner
      );
      graphic.append(media('audio', true, { src: 'bed.ogg' }));
      // Closed: not reached.
      const shut = document.createElement('div');
      shut.attachShadow({ mode: 'closed' }).append(media('audio', true));
      root.append(shut);
      expect(playingMediaOf(graphic)).toEqual([
        '<audio> (bed.ogg)',
        '<video#bg.loop.wide> (loop.webm)',
        '<video.wipe> (wipe.webm) in the shadow root of <div.card>',
        '<video> (deep.webm) in the shadow root of <span#deep> in the shadow root of <div.card>',
      ]);
      // As it runs in the page, from its source.
      const fromSource = new Function(
        `return (${playingMediaOf.toString()})`
      )();
      expect(fromSource(graphic)).toEqual(playingMediaOf(graphic));
    });

    it('finds nothing when every medium is paused', () => {
      const graphic = document.createElement('div');
      graphic
        .attachShadow({ mode: 'open' })
        .append(media('video', false), media('audio', false));
      expect(playingMediaOf(graphic)).toEqual([]);
    });

    it('names the graphic, the seek and what to do', () => {
      expect(mediaGuardMessage('flick', 250, ['<video> (clip.webm)'])).toBe(
        'taktful/testing: "flick": <video> (clip.webm) is playing after the seek to 250 ms. ' +
          'A seek in non-real time draws the frame its time gives, and playing media moves on a clock of its own, which no seek sets and the stage watch cannot see, so the export would show another frame than live. ' +
          'Set supportsNonRealTime: false in the manifest, or make no video and show a still image when graphic.renderType is \'non-realtime\' (the docs, "Video in an export"). ' +
          'Or mount with mediaGuard: false in a test that means it.'
      );
      expect(
        mediaGuardMessage('flick', 40, ['<video> (clip.webm)'], true)
      ).toBe(
        'taktful/testing: "flick": <video> (clip.webm) is playing after advance() to 40 ms. ' +
          'A manual clock is not real time: it draws the frame its time gives, and playing media moves on a clock of its own, which the manual clock does not move, so a frame would not be what the time gives. ' +
          'Drive the media from the timeline with createMedia(), which seeks it to each frame of a manual clock (the docs, "Video"). ' +
          "Holding it paused in non-real time is not enough: a manual-clock mount given no renderType, as the conformance tests' is, loads the graphic with renderType 'realtime', so a video it starts with play() in real time plays there. " +
          'Or mount with mediaGuard: false in a test that means it.'
      );
      expect(mediaGuardMessage('x', 0, ['<video>', '<audio>'])).toContain(
        '<video>, <audio> are playing'
      );
    });
  });

  // Issue 1, item 13: the default file is in the Vite root
  // playwrightConfig({ root }) gives, not under the working directory.
  describe('ografThumbnail()', () => {
    const base = mkdtempSync(join(tmpdir(), 'taktful-thumb-root-'));
    afterAll(() => rmSync(base, { recursive: true, force: true }));
    /** Declares the test on `testInfo`'s config and runs it. */
    const run = async (
      testInfo: object,
      options: Parameters<typeof ografThumbnail>[2] = { outDir }
    ) => {
      let body!: (fixtures: object, info: object) => Promise<void>;
      const test = ((_title: string, fn: typeof body) => {
        body = fn;
      }) as unknown as Parameters<typeof ografThumbnail>[0];
      ografThumbnail(test, id, options);
      const annotations: { type: string; description?: string }[] = [];
      await body(
        { page: pageFor({}) },
        { annotations, project: { metadata: {} }, ...testInfo }
      );
      return annotations;
    };
    const project = join(base, 'fixture');
    mkdirSync(join(project, 'src/promo/card'), { recursive: true });
    writeFileSync(
      join(project, 'src/promo/card/manifest.ts'),
      `export default ${JSON.stringify({ id, name: id, schema: { type: 'object' } })};\n`
    );
    writeFileSync(join(project, 'src/promo/card/graphic.ts'), '');
    const written = join(project, 'src/promo/card/thumbnail.png');
    afterEach(() => rmSync(written, { force: true }));

    it("writes it into the graphic's folder in the root the config's metadata names, relative to the config file", async () => {
      // The config in base/, the tests run from this package's folder.
      const annotations = await run({
        config: {
          configFile: join(base, 'playwright.config.ts'),
          metadata: { taktfulRoot: 'fixture' },
          updateSnapshots: 'missing',
        },
      });
      expect(existsSync(written)).toBe(true);
      expect(annotations).toEqual([
        {
          type: 'thumbnail',
          description: `wrote ${relative(process.cwd(), written)}; build again to list it in the manifest`,
        },
      ]);
    });

    it("takes a project's own metadata first, and the config file's folder for the root '.'", async () => {
      await run({
        config: {
          configFile: join(project, 'playwright.config.ts'),
          metadata: { taktfulRoot: 'elsewhere' },
          updateSnapshots: 'missing',
        },
        project: { metadata: { taktfulRoot: '.' } },
      });
      expect(existsSync(written)).toBe(true);
    });

    // The config in base/ with root 'fixture', as packages/vite's own runs
    // e2e/fixture: the build is read from fixture/dist, not ./dist.
    const config = {
      configFile: join(base, 'playwright.config.ts'),
      metadata: { taktfulRoot: 'fixture' },
      updateSnapshots: 'missing',
    };

    it('reads the build from dist in that root when no outDir is given', async () => {
      mkdirSync(join(project, 'dist'), { recursive: true });
      writeFileSync(
        join(project, 'dist', `${outputName(id)}.ograf.json`),
        JSON.stringify({ main: `${outputName(id)}.mjs` })
      );
      try {
        await run({ config }, {});
        expect(existsSync(written)).toBe(true);
      } finally {
        rmSync(join(project, 'dist'), { recursive: true, force: true });
      }
    });

    it('resolves a given relative outDir against that root', async () => {
      mkdirSync(join(project, 'custom-build'), { recursive: true });
      writeFileSync(
        join(project, 'custom-build', `${outputName(id)}.ograf.json`),
        JSON.stringify({ main: `${outputName(id)}.mjs` })
      );
      try {
        await run({ config }, { outDir: 'custom-build' });
        expect(existsSync(written)).toBe(true);
      } finally {
        rmSync(join(project, 'custom-build'), { recursive: true, force: true });
      }
    });

    // Issue 1, item 63: the build lists each graphic's folder, so a project
    // with the plugin's graphics option needs no file.
    it("finds the folder of a graphic outside src/, listed in the plugin's graphics option, in the build's list", async () => {
      const listed = mkdtempSync(join(packageDir, '.test-project-'));
      try {
        mkdirSync(join(listed, 'graphics/thumb'), { recursive: true });
        writeFileSync(
          join(listed, 'graphics/thumb/manifest.ts'),
          `import { defineGraphic, gdd } from '@taktful/schema';
export default defineGraphic({ id: ${JSON.stringify(id)}, name: 'Thumb', schema: gdd.object({}) });
`
        );
        writeFileSync(
          join(listed, 'graphics/thumb/graphic.ts'),
          'export default class extends HTMLElement {}\n'
        );
        await build({
          root: listed,
          configFile: false,
          logLevel: 'silent',
          plugins: [taktful({ graphics: ['graphics/thumb'] })],
        });
        await run(
          {
            config: {
              configFile: join(listed, 'playwright.config.ts'),
              metadata: { taktfulRoot: '.' },
              updateSnapshots: 'missing',
            },
          },
          {}
        );
        expect(existsSync(join(listed, 'graphics/thumb/thumbnail.png'))).toBe(
          true
        );
      } finally {
        rmSync(listed, { recursive: true, force: true });
      }
    });

    it("fails for an id the build's list does not have, naming the ids it has", async () => {
      const built = join(project, 'listed-build');
      mkdirSync(built, { recursive: true });
      writeFileSync(
        join(built, 'taktful-graphics.json'),
        JSON.stringify({ graphics: [{ id: 'other', folder: 'src/other' }] })
      );
      try {
        await expect(
          run({ config }, { outDir: 'listed-build' })
        ).rejects.toThrow(
          `ografThumbnail: the build has no graphic "${id}": ${relative(process.cwd(), join(built, 'taktful-graphics.json'))}, its list of graphics, has "other"`
        );
      } finally {
        rmSync(built, { recursive: true, force: true });
      }
    });

    it('resolves a given file against that root too', async () => {
      const given = join(project, 'src/promo/other.png');
      try {
        const annotations = await run(
          { config },
          {
            outDir,
            file: 'src/promo/other.png',
          }
        );
        expect(existsSync(given)).toBe(true);
        expect(annotations[0]?.description).toBe(
          `wrote ${relative(process.cwd(), given)}; build again to list it in the manifest`
        );
      } finally {
        rmSync(given, { force: true });
      }
    });
  });

  it('the recheck awaits only a verdict that changed since the check', async () => {
    const k = keyedCanvas();
    const g = graphicWith(k);
    await checkCanvases(g, 'same');
    k.draw(); // pending for good, but taken after the check: a change
    const pending = recheckCanvases(g, 'same');
    const raced = await Promise.race([
      pending.then(() => 'settled'),
      new Promise((r) => setTimeout(() => r('waiting'), 20)),
    ]);
    expect(raced).toBe('waiting');
    const j = keyedCanvas();
    const h = graphicWith(j);
    const settle = j.draw();
    setTimeout(() => settle(undefined), 0);
    await checkCanvases(h, 'same'); // ends with j's settled verdict
    await expect(recheckCanvases(h, 'same')).resolves.toBeUndefined();
  });
});
