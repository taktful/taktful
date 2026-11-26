// What the on-air checkpoints cost (ONAIR.md §7, "Memory"; §5.6): the
// searches a rewind makes, the reads a mark's places make, what the program
// holds, counted from the outside, each against the frame the build without
// checkpoints draws.
import { fromTo, marker, set, timeline } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import type { TempoProbe } from '../src/tempo.ts';
import { hosts, makeGraphic } from './support/harness.ts';
import { buildSteps, resetCounts } from './support/onair.ts';
import {
  type Action,
  at,
  counted,
  counts,
  type Data,
  exportOf,
  liveEqualsExport,
  log,
  type O,
  say,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 120_000 });

/**
 * Counts the entries `indexOf` and `lastIndexOf` visit in the arrays
 * `which` accepts until `restore()`: the position found from the side
 * searched, or the whole length on a miss.
 */
function countArraySearches(
  which: (array: unknown[], item: unknown) => boolean
) {
  const original = {
    indexOf: Array.prototype.indexOf,
    lastIndexOf: Array.prototype.lastIndexOf,
  };
  let visited = 0;
  for (const method of ['indexOf', 'lastIndexOf'] as const) {
    Array.prototype[method] = function (
      this: unknown[],
      item: unknown,
      ...rest: [number?]
    ) {
      const i = original[method].call(this, item, ...rest);
      if (which(this, item)) {
        visited +=
          i < 0 ? this.length : method === 'indexOf' ? i + 1 : this.length - i;
      }
      return i;
    };
  }
  return {
    get visited() {
      return visited;
    },
    restore() {
      Object.assign(Array.prototype, original);
    },
  };
}

/**
 * Counts the elements the array searches visit for the items `is` picks
 * (indexOf and includes from the front, lastIndexOf from the end), while
 * `on()` is true, until `restore()`.
 */
function countSearches(is: (item: unknown) => boolean, on = () => true) {
  const proto = Array.prototype as unknown as Record<
    'indexOf' | 'lastIndexOf' | 'includes',
    (this: unknown[], item: unknown, ...rest: unknown[]) => unknown
  >;
  const real = {
    indexOf: proto.indexOf,
    lastIndexOf: proto.lastIndexOf,
    includes: proto.includes,
  };
  const counter = {
    visited: 0,
    restore() {
      Object.assign(proto, real);
    },
  };
  const counts = (item: unknown) => on() && is(item);
  proto.indexOf = function (item, ...rest) {
    const i = real.indexOf.call(this, item, ...rest) as number;
    if (counts(item)) counter.visited += i < 0 ? this.length : i + 1;
    return i;
  };
  proto.lastIndexOf = function (item, ...rest) {
    const i = real.lastIndexOf.call(this, item, ...rest) as number;
    if (counts(item)) counter.visited += i < 0 ? this.length : this.length - i;
    return i;
  };
  proto.includes = function (item, ...rest) {
    if (counts(item)) {
      const i = real.indexOf.call(this, item) as number;
      counter.visited += i < 0 ? this.length : i + 1;
    }
    return real.includes.call(this, item, ...rest);
  };
  return counter;
}

/** A mark's record (export.ts, MarkRec), by its shape. */
const isMarkRec = (x: unknown) =>
  typeof x === 'object' &&
  x !== null &&
  'mark' in x &&
  'segment' in x &&
  'placed' in x;

/** A program's period (program.ts), by its shape. */
const isPeriod = (x: unknown) =>
  typeof x === 'object' &&
  x !== null &&
  (x as { awake?: unknown }).awake instanceof Set &&
  (x as { dormant?: unknown }).dormant instanceof Set &&
  (x as { byTarget?: unknown }).byTarget instanceof Map;

const emptyTakeCachedRow: O['hooks'] = (box) => {
  const row = document.createElement('i');
  row.textContent = 'A';
  return {
    render(data: Data) {
      box.dataset.text = data.text;
      if (data.text.startsWith('out')) box.replaceChildren();
      else box.replaceChildren(row);
    },
    take: () => undefined,
    takeout: () => undefined,
    update: () => ({
      in: () =>
        fromTo(
          row,
          { opacity: 0 },
          { opacity: 1, duration: 100, ease: 'linear' }
        ),
    }),
  };
};

function emptyTakeSchedule(n: number) {
  const schedule: ScheduledAction[] = [
    at(5, 'updateAction', { data: { text: 'in0' } }),
  ];
  const seeks: number[] = [];
  for (let p = 0; p < n; p++) {
    const t = p * 4000;
    schedule.push(at(t + 105, 'playAction'));
    schedule.push(at(t + 1005, 'updateAction', { data: { text: `out${p}` } }));
    schedule.push(
      at(t + 2005, 'updateAction', { data: { text: `in${p + 1}` } })
    );
    schedule.push(at(t + 3005, 'stopAction'));
    seeks.push(t + 1500);
  }
  return { schedule, seeks };
}

const rowHooks =
  (remake: boolean): O['hooks'] =>
  (box) => {
    let row: HTMLElement | undefined;
    const ensure = () => {
      if (!row || !row.isConnected) {
        row = document.createElement('i');
        box.append(row);
      }
      return row;
    };
    return {
      render(data: Data) {
        box.querySelector('span')!.textContent = data.text;
        // A text with Z makes the row again: the bound one leaves the page.
        if (remake && data.text.includes('Z') && row) {
          row.remove();
          row = undefined;
        }
        ensure().textContent = data.text;
      },
      take: () =>
        timeline()
          .fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 300, ease: 'linear' }
          )
          .fromTo(
            ensure(),
            { x: -10 },
            { x: 0, duration: 300, ease: 'linear' },
            0
          ),
      takeout: () =>
        fromTo(
          box,
          { opacity: 1 },
          { opacity: 0, duration: 200, ease: 'linear' }
        ),
      hold: (() => undefined) as never,
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              in: () =>
                fromTo(
                  ensure(),
                  { y: 5 },
                  { y: 0, duration: 200, ease: 'linear' }
                ),
            }
          : undefined,
    };
  };

const periodCounts = '200,800'.split(',').map(Number);

const deadHooks: O['hooks'] = (box) => {
  let row: HTMLElement | undefined;
  const ensure = () => {
    if (!row || !row.isConnected) {
      row = document.createElement('i');
      box.append(row);
    }
    return row;
  };
  return {
    render(data: Data) {
      box.querySelector('span')!.textContent = data.text;
      if (data.text.includes('Z') && row) {
        row.remove();
        row = undefined;
      }
      ensure().textContent = data.text;
    },
    take: () =>
      fromTo(
        box,
        { opacity: 0 },
        { opacity: 1, duration: 300, ease: 'linear' }
      ),
    hold: (() => undefined) as never,
    update: (prev: Data, next: Data) =>
      prev.mode === next.mode
        ? {
            // Lets go, so the program keeps no placement per update (§5.7).
            in: () =>
              fromTo(
                ensure(),
                { y: 5 },
                { y: 0, duration: 200, ease: 'linear', fill: 'none' }
              ),
          }
        : undefined,
  };
};

const updateCounts = '800,3200'.split(',').map(Number);

// On-air review round 3 (Astra): N marker placements before the mark, and
// N dropped after it that all have markers or none do. The rewind searched
// the marker list from the front for every dropped placement, marker-free
// ones too: 98,432 entries at N = 256 with markers, 65,536 without.
for (const markers of [true, false]) {
  test(`a rewind past N custom actions ${markers ? 'with' : 'without'} markers, behind N with markers: the marker lists searched grow with N, not N²`, async () => {
    const run = async (n: number, checkpoints: boolean) => {
      let rewinding = false;
      let rewinds = 0;
      const g = makeGraphic({
        renderType: 'non-realtime',
        hooks: (box) =>
          ({
            ...(checkpoints ? {} : { checkpoints: false }),
            hold: () => undefined,
            take: () => undefined,
            update: () => ({ in: () => undefined }),
            actions: {
              flash: () => timeline().marker('m'),
              nothing: () => timeline().set(box, { opacity: 1 }),
            },
          }) as never,
        characteristics: {
          v_tempoProbe: (p: TempoProbe) => {
            if (p.entered?.how === 'rewind') rewinds++;
            const program = p.program;
            if (!program) return;
            const real = program.rewind.bind(program);
            program.rewind = (...a: Parameters<typeof real>) => {
              rewinding = true;
              try {
                return real(...a);
              } finally {
                rewinding = false;
              }
            };
          },
        },
      });
      hosts.push(g.host);
      expect(await g.loaded).toEqual({ statusCode: 200 });
      const schedule = [at(5, 'playAction')];
      for (let i = 0; i < n; i++) {
        schedule.push(at(10 + i, 'customAction', { id: 'flash' }));
      }
      schedule.push(at(1000, 'updateAction', { data: { text: 'A' } }));
      for (let i = 0; i < n; i++) {
        schedule.push(
          at(1100 + i, 'customAction', { id: markers ? 'flash' : 'nothing' })
        );
      }
      schedule.push(at(1700, 'updateAction', { data: { text: 'B' } }));
      await g.graphic.setActionsSchedule({ schedule });
      expect(await g.graphic.goToTime({ timestamp: 2000 })).toEqual({
        statusCode: 200,
      });
      rewinds = 0;
      const counter = countArraySearches(
        (array, item) =>
          rewinding &&
          (item as { kind?: string })?.kind === 'place' &&
          array ===
            (item as { period: { withMarkers: unknown[] } }).period.withMarkers
      );
      try {
        expect(await g.graphic.goToTime({ timestamp: 1005 })).toEqual({
          statusCode: 200,
        });
      } finally {
        counter.restore();
      }
      const frame = g.styles();
      await g.graphic.dispose();
      g.host.remove();
      return { visited: counter.visited, rewinds, frame };
    };
    const seen = [];
    for (const n of [64, 128, 256]) {
      const off = await run(n, false);
      const on = await run(n, true);
      expect(on.frame).toBe(off.frame);
      expect(on.rewinds).toBe(1);
      seen.push({ n, visited: on.visited });
    }
    console.log(JSON.stringify(seen));
    expect(seen[2]!.visited, JSON.stringify(seen)).toBeLessThan(10 * 256);
  });
}

// On-air review round 3 (Sol): an export whose updates each place a marker
// (the marker list), or each bind a new attribute channel on one fixed
// bound target (its channel list): a rewind from after N updates to the
// first searched those lists from the front, N²/2 entries.
for (const kind of ['marker', 'channel'] as const) {
  test(`one fixed bound target and N updates that each ${kind === 'marker' ? 'place a marker' : 'bind a new attribute channel on it'}: a rewind from the last to the first searches N ${kind === 'marker' ? 'marker' : 'channel'}-list entries, not N²`, async () => {
    const seen = [];
    for (const n of [64, 128, 256]) {
      let visits = 0;
      const entered: unknown[] = [];
      const g = makeGraphic({
        renderType: 'non-realtime',
        hooks: (box) =>
          ({
            take: () =>
              fromTo(box, { opacity: 1 }, { opacity: 1, duration: 1 }),
            hold: () => undefined,
            update: (_prev: unknown, next: { text: string }) => ({
              in: () =>
                kind === 'marker'
                  ? marker('update')
                  : fromTo(
                      box,
                      { ['attr:data-' + next.text]: 0 },
                      { ['attr:data-' + next.text]: 1, duration: 0 }
                    ),
            }),
          }) as never,
        characteristics: {
          v_tempoProbe: (q: TempoProbe) => {
            if (q.entered) entered.push(q.entered);
            const p = q.program;
            if (!p) return;
            const rewind = p.rewind.bind(p);
            p.rewind = (m) => {
              const lists = new Set<unknown[]>(
                kind === 'marker'
                  ? p.core.periods.map((x) => x.withMarkers)
                  : [...p.core.period.byTarget.values()]
              );
              const counter = countArraySearches((array) => lists.has(array));
              try {
                const result = rewind(m);
                // No index keeps a dropped placement.
                const kept = new Set(p.core.period.placements);
                expect(
                  [...p.core.period.byChan.values()].every((list) =>
                    list.every((entry) => kept.has(entry))
                  )
                ).toBe(true);
                return result;
              } finally {
                counter.restore();
                visits += counter.visited;
              }
            };
          },
        },
      });
      hosts.push(g.host);
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: [
          at(5, 'playAction'),
          ...Array.from({ length: n }, (_, i) =>
            at(105 + 100 * i, 'updateAction', { data: { text: `U${i}` } })
          ),
        ],
      });
      expect(await g.graphic.goToTime({ timestamp: 105 + 100 * n })).toEqual({
        statusCode: 200,
      });
      visits = 0;
      entered.length = 0;
      expect(await g.graphic.goToTime({ timestamp: 150 })).toEqual({
        statusCode: 200,
      });
      expect(entered).toMatchObject([{ how: 'rewind' }]);
      seen.push({ n, visits });
      await g.graphic.dispose();
      g.host.remove();
      expect(visits, JSON.stringify(seen)).toBeLessThanOrEqual(n);
    }
    console.log(JSON.stringify(seen));
  });
}

// On-air review round 3 (Astra): a bound host element, after 4000
// unrelated siblings. Its place is a fixed ancestor token, but placeOf()
// scanned the siblings before it on its way toward the root first: 164,165
// sibling reads for 40 updates.
test('a bound host element after S unrelated siblings: the sibling reads its places cost do not grow with S', async () => {
  const run = async (siblings: number, checkpoints: boolean) => {
    const outside = document.createElement('section');
    document.body.append(outside);
    for (let i = 0; i < siblings; i++) {
      outside.append(document.createElement('i'));
    }
    let rewinds = 0;
    const g = makeGraphic({
      renderType: 'non-realtime',
      hooks: (box) => {
        const host = (box.getRootNode() as ShadowRoot).host;
        return {
          ...(checkpoints ? {} : { checkpoints: false }),
          hold: () => undefined,
          take: () => fromTo(host, { opacity: 0 }, { opacity: 1, duration: 1 }),
          update: () => ({ in: () => undefined }),
        } as never;
      },
      characteristics: {
        v_tempoProbe: (p: TempoProbe) => {
          if (p.entered?.how === 'rewind') rewinds++;
        },
      },
    });
    hosts.push(g.host);
    outside.append(g.host);
    expect(await g.loaded).toEqual({ statusCode: 200 });
    const schedule = [at(5, 'playAction')];
    for (let i = 0; i < 40; i++) {
      schedule.push(
        at(105 + 10 * i, 'updateAction', { data: { text: `U${i}` } })
      );
    }
    await g.graphic.setActionsSchedule({ schedule });
    const d = Object.getOwnPropertyDescriptor(Node.prototype, 'nextSibling')!;
    let steps = 0;
    Object.defineProperty(Node.prototype, 'nextSibling', {
      ...d,
      get(this: Node) {
        steps++;
        return d.get!.call(this);
      },
    });
    try {
      expect(await g.graphic.goToTime({ timestamp: 1000 })).toEqual({
        statusCode: 200,
      });
    } finally {
      Object.defineProperty(Node.prototype, 'nextSibling', d);
    }
    const frame = g.styles();
    await g.graphic.dispose();
    g.host.remove();
    outside.remove();
    return { steps, frame, rewinds };
  };
  const seen = [];
  for (const size of [0, 1000, 4000]) {
    const off = await run(size, false);
    const on = await run(size, true);
    expect(on.frame).toBe(off.frame);
    expect(on.rewinds).toBeGreaterThan(0);
    seen.push({ size, extra: on.steps - off.steps });
  }
  console.log(JSON.stringify(seen));
  expect(seen[2]!.extra, JSON.stringify(seen)).toBeLessThan(1000);
});

// Implementation review round 4 (Fable): a bound element outside the stage
// that is not one of its ancestors, after S unrelated siblings. Its
// candidates are dead, yet placeOf() walked it toward the root, reading
// every sibling before it at each level, at every candidate: 160,240 extra
// sibling reads beside the host and 320,320 in the shadow root beside the
// stage, for S = 4000 and 40 updates.
for (const where of [
  'beside the host',
  'in the shadow root beside the stage',
] as const) {
  test(`a bound element ${where} after S unrelated siblings: the sibling reads its places cost do not grow with S`, async () => {
    const run = async (siblings: number, checkpoints: boolean) => {
      const outside = document.createElement('section');
      document.body.append(outside);
      for (let i = 0; i < siblings; i++) {
        outside.append(document.createElement('i'));
      }
      const beside = document.createElement('aside');
      const g = makeGraphic({
        renderType: 'non-realtime',
        hooks: (box) => {
          if (where === 'in the shadow root beside the stage') {
            const root = box.getRootNode() as ShadowRoot;
            for (let i = 0; i < siblings; i++) {
              root.append(document.createElement('i'));
            }
            root.append(beside);
          }
          return {
            ...(checkpoints ? {} : { checkpoints: false }),
            hold: () => undefined,
            take: () =>
              fromTo(beside, { opacity: 0 }, { opacity: 1, duration: 1 }),
            update: () => ({ in: () => undefined }),
          } as never;
        },
      });
      hosts.push(g.host);
      outside.append(g.host);
      if (where === 'beside the host') outside.append(beside);
      expect(await g.loaded).toEqual({ statusCode: 200 });
      const schedule = [at(5, 'playAction')];
      for (let i = 0; i < 40; i++) {
        schedule.push(
          at(105 + 10 * i, 'updateAction', { data: { text: `U${i}` } })
        );
      }
      await g.graphic.setActionsSchedule({ schedule });
      const d = Object.getOwnPropertyDescriptor(Node.prototype, 'nextSibling')!;
      let steps = 0;
      Object.defineProperty(Node.prototype, 'nextSibling', {
        ...d,
        get(this: Node) {
          steps++;
          return d.get!.call(this);
        },
      });
      try {
        expect(await g.graphic.goToTime({ timestamp: 555 })).toEqual({
          statusCode: 200,
        });
        expect(await g.graphic.goToTime({ timestamp: 530 })).toEqual({
          statusCode: 200,
        });
      } finally {
        Object.defineProperty(Node.prototype, 'nextSibling', d);
      }
      const frame = g.styles() + '|' + beside.getAttribute('style');
      await g.graphic.dispose();
      g.host.remove();
      outside.remove();
      return { steps, frame };
    };
    const seen = [];
    for (const size of [0, 4000]) {
      const off = await run(size, false);
      const on = await run(size, true);
      expect(on.frame).toBe(off.frame);
      seen.push({ size, extra: on.steps - off.steps });
    }
    console.log(JSON.stringify(seen));
    expect(seen[1]!.extra, JSON.stringify(seen)).toBeLessThanOrEqual(
      seen[0]!.extra
    );
    expect(seen[1]!.extra, JSON.stringify(seen)).toBeLessThan(1000);
  });
}

// Implementation review round 4 (Sol): a stage whose host sits in D
// wrappers. Every bound node under the stage walked the stage's own
// ancestors in placeOf() before its path from the stage: 18,432 extra
// parent reads on the wrappers for 16 bound rows, D = 128 and 8 updates.
test("bound nodes under a stage whose host sits in D wrappers: the wrappers' parent reads do not grow with D", async () => {
  const run = async (depth: number, checkpoints: boolean) => {
    const outer = document.createElement('section');
    document.body.append(outer);
    const wrappers = new Set<Node>();
    let parent: HTMLElement = outer;
    for (let i = 0; i < depth; i++) {
      const next = document.createElement('div');
      parent.append(next);
      wrappers.add(next);
      parent = next;
    }
    let rewinds = 0;
    const g = makeGraphic({
      renderType: 'non-realtime',
      hooks: (box) => {
        const rows = Array.from({ length: 16 }, () =>
          document.createElement('i')
        );
        box.append(...rows);
        return {
          ...(checkpoints ? {} : { checkpoints: false }),
          hold: () => undefined,
          take: () => fromTo(rows, { opacity: 0 }, { opacity: 1, duration: 1 }),
          update: () => ({ in: () => undefined }),
        } as never;
      },
      characteristics: {
        v_tempoProbe: (p: TempoProbe) => {
          if (p.entered?.how === 'rewind') rewinds++;
        },
      },
    });
    hosts.push(g.host);
    parent.append(g.host);
    expect(await g.loaded).toEqual({ statusCode: 200 });
    await g.graphic.setActionsSchedule({
      schedule: [
        at(5, 'playAction'),
        ...Array.from({ length: 8 }, (_, i) =>
          at(105 + 10 * i, 'updateAction', { data: { text: `U${i}` } })
        ),
      ],
    });
    const d = Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode')!;
    let reads = 0;
    Object.defineProperty(Node.prototype, 'parentNode', {
      ...d,
      get(this: Node) {
        if (wrappers.has(this)) reads++;
        return d.get!.call(this);
      },
    });
    try {
      expect(await g.graphic.goToTime({ timestamp: 500 })).toEqual({
        statusCode: 200,
      });
    } finally {
      Object.defineProperty(Node.prototype, 'parentNode', d);
    }
    const frame = g.styles();
    await g.graphic.dispose();
    g.host.remove();
    outer.remove();
    return { reads, rewinds, frame };
  };
  const seen = [];
  for (const depth of [0, 128]) {
    const off = await run(depth, false);
    const on = await run(depth, true);
    expect(on.frame).toBe(off.frame);
    expect(on.rewinds).toBeGreaterThan(0);
    seen.push({ depth, extra: on.reads - off.reads });
  }
  console.log(JSON.stringify(seen));
  expect(seen[1]!.extra, JSON.stringify(seen)).toBeLessThanOrEqual(
    seen[0]!.extra
  );
});

// ------------------------------------------------------------------------
// The on-air checkpoint implementation's review (ONAIR.md), round 1, as
// regression tests: a thrown build step drops its unfinished mark (Sol); the
// stage watch's error in the step a rewind entered fails the seek and is
// never a miss (Astra).

describe("a mark's places cost the targets bound (§7, Memory)", () => {
  // Siblings under one parent, `bound` of them (from the first) bound by the
  // take, and N updates in place whose in() binds the label.
  const siblings = (count: number, bound: number) => (box: HTMLDivElement) => {
    const wrap = document.createElement('p');
    box.append(wrap);
    const letters: HTMLElement[] = [];
    for (let i = 0; i < count; i++) {
      const el = document.createElement('b');
      wrap.append(el);
      letters.push(el);
    }
    return {
      render(data: { text: string }) {
        box.querySelector('span')!.textContent = data.text;
      },
      take: () =>
        fromTo(
          letters.slice(0, bound),
          { opacity: 0 },
          { opacity: 1, duration: 300 }
        ),
      hold: () => undefined,
      update: () => ({
        in: () =>
          fromTo(
            box.querySelector('span')!,
            { y: 5 },
            { y: 0, duration: 200, ease: 'linear', fill: 'none' }
          ),
      }),
    };
  };
  const N = 40;
  /**
   * The sibling steps of the first seek at the end of N updates: each child
   * a read of a child list hands over (what a scan of it may visit), and
   * each read of a first child or a next sibling.
   */
  const run = async (
    hooks: (box: HTMLDivElement) => object,
    checkpoints: boolean,
    mode?: 'check',
    n = N
  ) => {
    const schedule: ScheduledAction[] = [at(55, 'playAction')];
    for (let i = 0; i < n; i++) {
      schedule.push(
        at(1005 + 500 * i, 'updateAction', { data: { text: `Z${i}` } })
      );
    }
    const entered: string[] = [];
    const g = makeGraphic({
      renderType: 'non-realtime',
      hooks: (box) =>
        ({
          ...hooks(box),
          ...(checkpoints ? {} : { checkpoints: false }),
        }) as never,
      characteristics: {
        v_tempoCheckpoints: mode,
        v_tempoProbe: (p: TempoProbe) => {
          if (p.entered) entered.push(p.entered.how);
        },
      },
    });
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.setActionsSchedule({ schedule });
    const getters = {
      childNodes: Object.getOwnPropertyDescriptor(
        Node.prototype,
        'childNodes'
      )!,
      firstChild: Object.getOwnPropertyDescriptor(
        Node.prototype,
        'firstChild'
      )!,
      nextSibling: Object.getOwnPropertyDescriptor(
        Node.prototype,
        'nextSibling'
      )!,
    };
    let steps = 0;
    for (const [name, d] of Object.entries(getters)) {
      Object.defineProperty(Node.prototype, name, {
        configurable: true,
        get(this: Node) {
          const value = d.get!.call(this) as unknown;
          steps += name === 'childNodes' ? (value as NodeList).length : 1;
          return value;
        },
      });
    }
    try {
      expect(
        await g.graphic.goToTime({ timestamp: 1005 + 500 * n + 500 })
      ).toEqual({ statusCode: 200 });
    } finally {
      for (const [name, d] of Object.entries(getters)) {
        Object.defineProperty(Node.prototype, name, d);
      }
    }
    const frame = g.styles();
    await g.graphic.dispose();
    for (const host of hosts.splice(0)) host.remove();
    return { steps, frame, entered };
  };

  test('200 bound siblings under one parent and 40 updates in place: the sibling steps of the first seek at the end grow with the targets, not their square, in the test mode too', async () => {
    const B = 200;
    const hooks = siblings(B, B);
    const off = await run(hooks, false);
    const on = await run(hooks, true);
    console.log(
      `${B} bound siblings, ${N} updates: sibling steps ${on.steps}, with checkpoints: false ${off.steps}`
    );
    expect(on.frame).toBe(off.frame);
    expect(on.entered).toContain('rewind');
    // Each step's places walk the siblings once: B per pass and a few
    // passes per update. A scan per target walks them B times a pass.
    expect(on.steps - off.steps).toBeLessThan(2 * N * (B + 10));
    // The test mode's samples (stageText) place every bound target too,
    // four times a sample, walking the siblings once each.
    const n = 4;
    const check = await run(hooks, true, 'check', n);
    console.log(`the test mode, ${n} updates: sibling steps ${check.steps}`);
    expect(check.steps).toBeLessThan(100 * n * (B + 10));
  });

  test('one bound target, the first of S siblings, and 40 updates in place: the sibling steps of the first seek at the end do not grow with S', async () => {
    // Not in the test mode: its samples hash the whole stage, every sibling.
    const seen: { S: number; extra: number }[] = [];
    for (const S of [1000, 4000]) {
      const hooks = siblings(S, 1);
      const off = await run(hooks, false);
      const on = await run(hooks, true);
      expect(on.frame).toBe(off.frame);
      expect(on.entered).toContain('rewind');
      seen.push({ S, extra: on.steps - off.steps });
    }
    console.log(
      `one bound target among S siblings, ${N} updates: ${seen.map((r) => `S ${r.S}: sibling steps ${r.extra}, more than with checkpoints: false`).join('; ')}`
    );
    // A pass walks each parent it crosses only to the highest position
    // asked: the bound target is first, so a few steps a pass. A read of
    // every child walks S a pass.
    for (const r of seen) expect(r.extra).toBeLessThan(20 * N);
  });
});

// ------------------------------------------------------------------------
// The on-air checkpoint implementation's review (ONAIR.md), round 2, as
// regression tests that count the work, not the time (Astra): a mark
// dropped right after its step is removed from the end of the marks, not
// found from the front; a rewind across resets removes the periods from
// the end and sweeps only the period it keeps; the test mode copies the
// fingerprints of the steps it replays, after its budget has paid for them.

describe('a dead candidate drops its mark from the end of the marks (§7, Memory)', () => {
  test('one bound target, N usable updates, then N that take it out of the page: the marks searched grow with N, not N²', async () => {
    const results: { n: number; visited: number; frame: string }[] = [];
    for (const n of [64, 128, 256]) {
      for (const checkpoints of [false, true]) {
        const g = makeGraphic({
          renderType: 'non-realtime',
          hooks: (box) => {
            const row = box.querySelector('span')!;
            return {
              ...(checkpoints ? {} : { checkpoints: false }),
              hold: () => undefined,
              render(data: { text: string }) {
                // D: the bound row out of the page right after the step.
                if (data.text.startsWith('D')) row.remove();
                else {
                  if (!row.isConnected) box.append(row);
                  row.textContent = data.text;
                }
                box.dataset.text = data.text;
              },
              take: () =>
                fromTo(row, { opacity: 0 }, { opacity: 1, duration: 1 }),
              update: () => ({ in: () => undefined }),
            } as never;
          },
        });
        hosts.push(g.host);
        expect(await g.loaded).toEqual({ statusCode: 200 });
        const schedule = [at(5, 'playAction')];
        for (let i = 0; i < 2 * n; i++) {
          const text = `${i < n ? 'A' : 'D'}${i}`;
          schedule.push(at(100 + 10 * i, 'updateAction', { data: { text } }));
        }
        await g.graphic.setActionsSchedule({ schedule });
        const counter = countSearches(isMarkRec);
        try {
          expect(await g.graphic.goToTime({ timestamp: 100 + 20 * n })).toEqual(
            { statusCode: 200 }
          );
        } finally {
          counter.restore();
        }
        results.push({ n, visited: counter.visited, frame: g.styles() });
        await g.graphic.dispose();
        for (const host of hosts.splice(0)) host.remove();
      }
    }
    console.log(
      results
        .filter((_, i) => i % 2 === 1)
        .map((r) => `${r.n}: marks searched ${r.visited}`)
        .join(', ')
    );
    for (let i = 0; i < results.length; i += 2) {
      expect(results[i + 1]!.frame).toBe(results[i]!.frame);
      // Each dead candidate's mark is the last: a search from the front
      // visits the N usable marks before it, N² in all.
      expect(results[i + 1]!.visited).toBeLessThan(10 * results[i + 1]!.n);
    }
  });
});

test('the same graphic with three dead candidates among nine updates: export draws what live draws, in every seek order', async () => {
  const actions: Parameters<typeof liveEqualsExport>[0] = [
    [5, (g) => g.playAction()],
  ];
  for (let i = 0; i < 9; i++) {
    const text = `${i >= 3 && i < 6 ? 'D' : 'A'}${i}`;
    actions.push([105 + 100 * i, (g) => g.updateAction({ data: { text } })]);
  }
  await liveEqualsExport(actions, 1000, {
    hooks: (box) => {
      const row = box.querySelector('span')!;
      return {
        hold: () => undefined,
        render(data: { text: string }) {
          if (data.text.startsWith('D')) row.remove();
          else {
            if (!row.isConnected) box.append(row);
            row.textContent = data.text;
          }
          box.dataset.text = data.text;
        },
        take: () => fromTo(row, { opacity: 0 }, { opacity: 1, duration: 1 }),
        update: () => ({ in: () => undefined }),
      } as never;
    },
  });
});

describe('a rewind across resets removes the periods from the end (§5.6)', () => {
  // Play, update A, stop, then N plays and stops, each a reset whose period
  // the marks keep; the seek rewinds to A's mark across them all.
  const run = async (schedule: ScheduledAction[], seek: number) => {
    let rewinding = false;
    const entered: string[] = [];
    const g = makeGraphic({
      renderType: 'non-realtime',
      hooks: (box) =>
        ({
          hold: () => undefined,
          take: () => fromTo(box, { opacity: 0 }, { opacity: 1, duration: 1 }),
          takeout: () =>
            fromTo(box, { opacity: 1 }, { opacity: 0, duration: 1 }),
          update: () => ({ in: () => undefined }),
        }) as never,
      characteristics: {
        v_tempoProbe: (p: TempoProbe) => {
          if (p.entered) entered.push(p.entered.how);
          const program = p.program;
          if (!program) return;
          const rewind = program.rewind.bind(program);
          program.rewind = (...a: Parameters<typeof rewind>) => {
            rewinding = true;
            try {
              return rewind(...a);
            } finally {
              rewinding = false;
            }
          };
        },
      },
    });
    hosts.push(g.host);
    expect(await g.loaded).toEqual({ statusCode: 200 });
    await g.graphic.setActionsSchedule({ schedule });
    entered.length = 0;
    const counter = countSearches(isPeriod, () => rewinding);
    try {
      expect(await g.graphic.goToTime({ timestamp: seek })).toEqual({
        statusCode: 200,
      });
    } finally {
      counter.restore();
    }
    await g.graphic.dispose();
    for (const host of hosts.splice(0)) host.remove();
    return { visited: counter.visited, entered };
  };
  const resets = (n: number, from: number) => {
    const s: ScheduledAction[] = [];
    for (let i = 0; i < n; i++) {
      s.push(at(from + 10 * i, 'playAction'));
      s.push(at(from + 5 + 10 * i, 'stopAction'));
    }
    return s;
  };

  test('N resets after the mark: the periods searched grow with N, not N²', async () => {
    const seen: { n: number; visited: number }[] = [];
    for (const n of [64, 128, 256]) {
      const { visited, entered } = await run(
        [
          at(55, 'playAction'),
          at(1005, 'updateAction', { data: { text: 'A' } }),
          at(2005, 'stopAction'),
          ...resets(n, 3005),
        ],
        1600
      );
      expect(entered).toEqual(['rewind']);
      seen.push({ n, visited });
    }
    console.log(
      `periods searched in the rewind, by resets: ${seen.map((r) => `${r.n}: ${r.visited}`).join(', ')}`
    );
    // Newest first, each reset's period is the last: a search from the
    // front visits every period before it.
    for (const r of seen) expect(r.visited).toBeLessThan(10 * r.n);
  });

  test('N resets before the mark and N after it: the rewind does not search the kept periods for each placement it drops', async () => {
    const n = 128;
    const { visited, entered } = await run(
      [
        at(55, 'playAction'),
        at(1005, 'updateAction', { data: { text: 'A' } }),
        at(2005, 'stopAction'),
        ...resets(n, 3005),
        at(4005 + 20 * n, 'playAction'),
        at(4105 + 20 * n, 'updateAction', { data: { text: 'B' } }),
        at(4205 + 20 * n, 'stopAction'),
        ...resets(n, 5005 + 20 * n),
      ],
      4160 + 20 * n
    );
    expect(entered).toEqual(['rewind']);
    console.log(`periods searched in the rewind, ${n} kept: ${visited}`);
    expect(visited).toBeLessThan(10 * n);
  });
});

describe("the test mode's bookkeeping is paid from its budget (§7, The test mode)", () => {
  test('N updates in place: the fingerprints its rewinds copy grow with N, not N²', async () => {
    const seen: {
      n: number;
      copied: number;
      replayed: number;
      searched: number;
    }[] = [];
    for (const n of [64, 128, 256]) {
      let copied = 0;
      let replayed = 0;
      // The marks searched too: the detour's for the step's own mark.
      const marks = countSearches(isMarkRec);
      const set = Map.prototype.set;
      // A fingerprint by its segment: an update's second half, a number.
      Map.prototype.set = function (key: unknown, value: unknown) {
        if (
          typeof value === 'number' &&
          (key as { kind?: unknown } | null)?.kind === 'updateIn'
        ) {
          copied++;
        }
        return set.call(this, key, value);
      };
      try {
        const g = makeGraphic({
          renderType: 'non-realtime',
          hooks: (box) =>
            ({
              hold: () => undefined,
              take: () =>
                fromTo(box, { opacity: 0 }, { opacity: 1, duration: 1 }),
              update: () => ({ in: () => undefined }),
            }) as never,
          characteristics: {
            v_tempoCheckpoints: 'check',
            v_tempoProbe: (p: TempoProbe) => {
              if (p.testMode) replayed = p.testMode.replayed;
            },
          },
        });
        hosts.push(g.host);
        expect(await g.loaded).toEqual({ statusCode: 200 });
        const schedule = [at(5, 'playAction')];
        for (let i = 0; i < n; i++) {
          schedule.push(
            at(105 + 10 * i, 'updateAction', { data: { text: `U${i}` } })
          );
        }
        await g.graphic.setActionsSchedule({ schedule });
        expect(await g.graphic.goToTime({ timestamp: 105 + 10 * n })).toEqual({
          statusCode: 200,
        });
        await g.graphic.dispose();
        for (const host of hosts.splice(0)) host.remove();
      } finally {
        Map.prototype.set = set;
        marks.restore();
      }
      expect(replayed).toBeGreaterThan(0);
      seen.push({ n, copied, replayed, searched: marks.visited });
    }
    console.log(
      `fingerprints copied, by updates: ${seen.map((r) => `${r.n}: ${r.copied} (replayed ${r.replayed}, marks searched ${r.searched})`).join(', ')}`
    );
    for (const r of seen) {
      // Each rewind copied every kept mark's, skipped rewinds too.
      expect(r.copied).toBeLessThan(20 * r.n);
      // Each detour found the step's own mark, the last, from the front.
      expect(r.searched).toBeLessThan(10 * r.n);
    }
  });
});

// ------------------------------------------------------------------------
// Fable's round 5 probes (ONAIR.md, "The moot's probes", round 5), as
// regression tests: the walk empties its program between an update's two
// halves (P1); off air to a checked value and back to the data shown (P2);
// what the program holds after a first seek, retakes and a whole plan (P3);
// a whole plan's first seek and the test mode over periods with new keys
// (P4); the plan in stretches against the whole plan, and forward export
// over retakes (P5). The sizes measured for the report are set by P3_N,
// P4_N, P4_PU and P5_N.

// ---------------------------------------------------------------- Fable r5 P3
// What the export program holds after a first seek, where the walk keeps
// its program across resets: (a) retakes with new data on air (a candidate
// of the first kind at each retake's take, which beforeWalkRender passes
// before the retake's reset), (b) a plan that is whole, where the walk
// goes past the time sought and never empties after it.
// Fable, round 5, P3.
describe('what the program holds after a first seek', () => {
  /** A graphic for export whose program's entries are counted. */
  const counted = async (
    schedule: ScheduledAction[],
    characteristics: Record<string, unknown> = {}
  ) => {
    let held = 0;
    let peak = 0;
    let program: any;
    const nrt = makeGraphic({
      renderType: 'non-realtime',
      characteristics: {
        ...characteristics,
        v_tempoProbe: (made: any) => {
          if (!made.program || program) return;
          program = made.program;
          for (const name of [
            'place',
            'finish',
            'cancel',
            'release',
            'reset',
          ]) {
            const real = program[name].bind(program);
            program[name] = (...args: unknown[]) => {
              held++;
              peak = Math.max(peak, held);
              return real(...args);
            };
          }
          const truncate = program.truncate.bind(program);
          program.truncate = (r?: unknown) => {
            if (r === undefined) held = 0;
            return truncate(r);
          };
          // The walk at an accepted retake drops the entries before its
          // reset (round 8, finding 4).
          if (program.dropBefore) {
            const dropBefore = program.dropBefore.bind(program);
            program.dropBefore = (r: unknown) => {
              dropBefore(r);
              held = program.mark().entries;
            };
          }
          if (program.rewind) {
            const rewind = program.rewind.bind(program);
            program.rewind = (mark: { entries: number }) => {
              held = mark.entries;
              return rewind(mark);
            };
          }
        },
      },
    });
    hosts.push(nrt.host);
    expect(await nrt.loaded).toEqual({ statusCode: 200 });
    await nrt.graphic.setActionsSchedule({ schedule });
    return {
      seek: async (t: number) => {
        expect(await nrt.graphic.goToTime({ timestamp: t })).toEqual({
          statusCode: 200,
        });
        return nrt.styles();
      },
      held: () => held,
      peak: () => peak,
      real: () => program?.mark?.().entries,
    };
  };
  for (const N of '50,200'.split(',').map(Number)) {
    test(`(a) ${N} retakes with new data, an update in place before each: the end as a first seek`, async () => {
      const s: ScheduledAction[] = [at(55, 'playAction')];
      let t = 1005;
      for (let i = 0; i < N; i++) {
        s.push(at(t, 'updateAction', { data: { text: `t${i}` } }));
        t += 1000;
        s.push(
          at(t, 'updateAction', { data: { mode: `m${i}`, text: `r${i}` } })
        );
        t += 2000;
      }
      resetCounts();
      const g = await counted(s);
      const t0 = performance.now();
      await g.seek(t);
      const ms = performance.now() - t0;
      const first = { held: g.held(), peak: g.peak(), real: g.real() };
      await g.seek(t - 1500);
      log(
        `r5 P3a N=${N}: after the end as a first seek the program holds ${first.held} entries (mark().entries ${first.real}), peak ${first.peak}; ${ms.toFixed(0)} ms; after a seek 1.5 s back ${g.held()} | ${JSON.stringify(counts())}`
      );
      // The walk empties after each retake's reset: the program stays
      // bounded (round 5: 5N + 1 entries at its peak).
      expect(first.peak).toBeLessThanOrEqual(10);
    }, 600_000);
    test(`(b) ${N} periods with new data off air and an update in place, a whole plan: a first seek at 500`, async () => {
      const s: ScheduledAction[] = [];
      let t = 5;
      for (let i = 0; i < N; i++) {
        s.push(at(t, 'updateAction', { data: { text: `a${i}` } }));
        s.push(at(t + 50, 'playAction'));
        s.push(at(t + 1000, 'updateAction', { data: { text: `b${i}` } }));
        s.push(at(t + 2000, 'stopAction'));
        t += 3000;
      }
      for (const whole of [false, true]) {
        resetCounts();
        const g = await counted(s, whole ? { v_tempoPlanning: 'whole' } : {});
        await g.seek(500);
        const first = { held: g.held(), peak: g.peak(), real: g.real() };
        await g.seek(t - 1500);
        log(
          `r5 P3b N=${N} ${whole ? 'whole' : 'stretches'}: after a first seek at 500 the program holds ${first.held} entries (mark().entries ${first.real}), peak ${first.peak}; after a seek to the last period ${g.held()}, peak ${g.peak()} | ${JSON.stringify(counts())}`
        );
        // A whole plan's walk empties at every candidate of the first kind
        // (round 5: 5N entries at its peak).
        expect(first.peak).toBeLessThanOrEqual(10);
        expect(g.peak()).toBeLessThanOrEqual(10);
      }
    }, 600_000);
  }
});

// ---------------------------------------------------------------- Fable r5 P4
// (1) A whole plan's first seek at 500 over N periods with new data off air
//     and an update in place: time against main (the walk never empties
//     after the time sought).
// (2) The test mode over periods that each take with new data (a candidate
//     of the first kind at every take): in 'check' the build from the load
//     never starts over, so the marks of every period are held and the
//     rewind "to the mark before" at a period's first update crosses a
//     candidate of the first kind, which export never does.
// Fable, round 5, P4.
describe("periods with new keys: a whole plan's first seek, and the test mode forward", () => {
  const periodsOf = (N: number, updates = 1, keys = false) => {
    const s: ScheduledAction[] = [];
    let t = 5;
    for (let i = 0; i < N; i++) {
      const base = keys ? ['ABC', 'BCD', 'CDE', 'DEA'][i % 4]! : `a${i}`;
      s.push(at(t, 'updateAction', { data: { text: base } }));
      s.push(at(t + 50, 'playAction'));
      for (let u = 0; u < updates; u++) {
        s.push(
          at(t + 1000 * (u + 1), 'updateAction', {
            data: {
              text: keys ? base + base.slice(0, 1 + (u % 3)) : `b${i}.${u}`,
            },
          })
        );
      }
      s.push(at(t + 1000 * (updates + 1), 'stopAction'));
      t += 1000 * (updates + 2);
    }
    return { s, end: t };
  };
  for (const N of '200'.split(',').map(Number)) {
    test(`(1) ${N} periods, a whole plan, the first seek at 500`, async () => {
      const { s } = periodsOf(N);
      for (const whole of [false, true]) {
        const nrt = makeGraphic({
          renderType: 'non-realtime',
          characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
        });
        hosts.push(nrt.host);
        await nrt.loaded;
        await nrt.graphic.setActionsSchedule({ schedule: s });
        const t0 = performance.now();
        await nrt.graphic.goToTime({ timestamp: 500 });
        log(
          `r5 P4.1 N=${N} ${whole ? 'whole' : 'stretches'}: first seek at 500 in ${(performance.now() - t0).toFixed(0)} ms`
        );
      }
    }, 600_000);
  }
  // Keyed rows, the rows the take binds; each period shows other keys.
  const keyed: O['hooks'] = (box) => {
    const rows = new Map<string, HTMLElement>();
    const keys = (d: Data) => [...new Set(d.text)].sort();
    return {
      render(data: Data) {
        const ks = keys(data);
        for (const [key, el] of rows)
          if (!ks.includes(key)) {
            el.remove();
            rows.delete(key);
          }
        for (const key of ks)
          if (!rows.has(key)) {
            const el = document.createElement('i');
            el.dataset.k = key;
            rows.set(key, el);
          }
        for (const key of ks) rows.get(key)!.textContent = key;
        box.replaceChildren(...ks.map((key) => rows.get(key)!));
        box.dataset.n = String(data.text.length);
      },
      take: (_s: number, data: Data) =>
        fromTo(
          keys(data).map((k) => rows.get(k)!),
          { opacity: 0 },
          { opacity: 1, duration: 100, ease: 'linear' }
        ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };
  for (const [N, U] of '8x6'
    .split(',')
    .map((x) => x.split('x').map(Number)) as [number, number][]) {
    test(`(2) the test mode forward over ${N} periods of ${U} updates, new keys each period`, async () => {
      const { s, end } = periodsOf(N, U, true);
      resetCounts();
      const drops: unknown[] = [];
      let testMode: { replayed: number; skipped: number } | undefined;
      const nrt = makeGraphic({
        hooks: keyed,
        renderType: 'non-realtime',
        characteristics: {
          v_tempoCheckpoints: 'check',
          v_tempoProbe: (made: any) => {
            if (made.dropped) drops.push(made.dropped);
            if (made.testMode) testMode = made.testMode;
          },
        },
      });
      hosts.push(nrt.host);
      await nrt.loaded;
      await nrt.graphic.setActionsSchedule({ schedule: s });
      const t0 = performance.now();
      let said = 'names nothing';
      try {
        for (let t = 500; t <= end; t += 500) {
          expect(await nrt.graphic.goToTime({ timestamp: t })).toEqual({
            statusCode: 200,
          });
        }
      } catch (e) {
        said = 'threw: ' + String((e as Error).message).slice(0, 200);
      }
      const c = counts();
      log(
        `r5 P4.2 ${N}x${U}: ${said}; ${(performance.now() - t0).toFixed(0)} ms; on-air candidates ${N * U}; steps ${c.step ?? 0}; the test mode's rewinds ${JSON.stringify(testMode)}; drops ${drops.length}`
      );
      // No rewind across a candidate of the first kind, so none misses and
      // the budget skips none (round 5: 705 misses, 22 121 skipped at 32x6).
      expect(said).toBe('names nothing');
      // No rewind missed (each performed every step it was charged), and
      // the budget skipped none.
      expect(c.replayed).toBe(c.charged);
      expect(c.skipped).toBe(0);
      expect(drops).toEqual([]);
    }, 600_000);
  }
});

// ------------------------------------------------------------------------
// Sol's round 5 probes (ONAIR.md, "The moot's probes", round 5), as
// regression tests: a cost probe where the walk's emptying at an update's
// second half dropped an earlier period's marks.

// Sol, round 5.
test.each([4, 8, 16, 32])(
  'an empty take over a cached row, the walk emptied at the second half: %i periods',
  async (n) => {
    const { schedule, seeks } = emptyTakeSchedule(n);
    const results: any[] = [];
    const frames: string[][] = [];
    for (const mode of [undefined, 'load'] as const) {
      resetCounts();
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const drops: unknown[] = [];
      const g = await exportOf(
        { hooks: emptyTakeCachedRow },
        schedule,
        mode,
        drops,
        entered
      );
      const out: string[] = [];
      for (const t of seeks) out.push(await g(t));
      expect(drops).toEqual([]);
      results.push({ mode: mode ?? 'on', counts: { ...counts() }, entered });
      frames.push(out);
    }
    log('sol r5 empty take', n, JSON.stringify(results));
    expect(frames[0]).toEqual(frames[1]);
    // The earlier period's marks survive the dead update: no start-over from
    // the first period at every seek (round 5: 3662 steps at 32 periods where
    // checkpoints off take 221; now 252). Within §5.6's five times.
    expect(buildSteps(results[0].counts)).toBeLessThanOrEqual(
      2 * buildSteps(results[1].counts)
    );
  }
);

// Sol, round 5.
test('an empty take over a cached row: live equals export', async () => {
  const { schedule } = emptyTakeSchedule(2);
  const actions: Action[] = schedule.map((a) => [
    a.timestamp,
    (g) => (g[a.action.type] as any)(a.action.params),
  ]);
  await liveEqualsExport(actions, 8000, { hooks: emptyTakeCachedRow });
});

// Fable, round 8, C.
describe('periods that leave a bound target out of the page', () => {
  for (const N of periodCounts) {
    for (const kind of ['kept in the page', 'made again'] as const) {
      test(`${kind}, ${N} periods`, async () => {
        const hooks = rowHooks(kind === 'made again');
        const s: ScheduledAction[] = [
          at(55, 'playAction'),
          at(1005, 'updateAction', { data: { text: 'A' } }),
          at(2005, 'stopAction'),
        ];
        let t = 3005;
        for (let i = 0; i < N; i++) {
          s.push(at(t, 'playAction'));
          s.push(
            at(t + 500, 'updateAction', { data: { text: i % 2 ? 'Z1' : 'Z2' } })
          );
          s.push(at(t + 1000, 'stopAction'));
          t += 2000;
        }
        for (const [name, chars, seekAt] of [
          ['first seek 1600', {}, 1600],
          ['first seek at the end', {}, t + 500],
        ] as const) {
          resetCounts();
          const g = await counted({ hooks }, s, chars);
          const t0 = performance.now();
          const frame = await g.seek(seekAt);
          const ms = performance.now() - t0;
          const c = { ...counts() };
          const refG = await exportOf({ hooks }, s, 'load');
          const ref = await refG(seekAt);
          say(
            `C ${kind} N=${N} ${name}: peak ${g.peak()} entries, held ${g.held()}, ${ms.toFixed(0)} ms, frame ${frame === ref ? 'equal' : 'DIFFERS'} | emptied ${c.walkEmptied ?? 0} steps ${c.step ?? 0} rewind ${c.rewind ?? 0} miss ${c.miss ?? 0}`
          );
          expect(frame, name).toBe(ref);
          for (const host of hosts.splice(0)) host.remove();
        }
      }, 900_000);
    }
  }
});

// ONAIR.md, question 30: one usable mark, then N periods whose update makes
// the bound row again. The walk keeps its program across every reset, since
// it holds the mark, and each render's pass looked at every row the held
// periods had left dormant: 87,458 `isConnected` reads at 400 periods,
// 1,309,658 at 1600 and 5,179,258 at 3200, where checkpoints off read
// 6032, 24,032 and 48,032. A reset now wakes the earlier periods' dormant
// targets (§5.5 rule 4): 7658, 30,458 and 60,858.
test('one usable mark, then N periods that each make the bound row again: the isConnected reads of a first seek before them grow with N, not N²', async () => {
  const hooks = rowHooks(true);
  const run = async (N: number) => {
    const s: ScheduledAction[] = [
      at(55, 'playAction'),
      at(1005, 'updateAction', { data: { text: 'A' } }),
      at(2005, 'stopAction'),
    ];
    let t = 3005;
    for (let i = 0; i < N; i++) {
      s.push(at(t, 'playAction'));
      s.push(
        at(t + 500, 'updateAction', { data: { text: i % 2 ? 'Z1' : 'Z2' } })
      );
      s.push(at(t + 1000, 'stopAction'));
      t += 2000;
    }
    resetCounts();
    const g = await counted({ hooks }, s);
    const d = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected')!;
    let reads = 0;
    Object.defineProperty(Node.prototype, 'isConnected', {
      ...d,
      get(this: Node) {
        reads++;
        return d.get!.call(this);
      },
    });
    let frame: string;
    try {
      frame = await g.seek(1600);
    } finally {
      Object.defineProperty(Node.prototype, 'isConnected', d);
    }
    // The walk held the mark's program across every period.
    const peak = g.peak();
    const ref = await (await exportOf({ hooks }, s, 'load'))(1600);
    for (const host of hosts.splice(0)) host.remove();
    expect(frame).toBe(ref);
    return { N, reads, peak };
  };
  const small = await run(100);
  const large = await run(400);
  const seen = JSON.stringify([small, large]);
  expect(large.peak, seen).toBeGreaterThan(4 * 400);
  // Four times the periods: about four times the reads where linear,
  // sixteen where quadratic.
  expect(large.reads / small.reads, seen).toBeLessThan(6);
});

// Fable, round 8, D.
describe('N dead candidates in one period', () => {
  for (const N of updateCounts) {
    test(`${N} updates`, async () => {
      const s: ScheduledAction[] = [at(55, 'playAction')];
      let t = 1005;
      for (let i = 0; i < N; i++) {
        s.push(at(t, 'updateAction', { data: { text: `Z${i}` } }));
        t += 500;
      }
      resetCounts();
      const g = await counted({ hooks: deadHooks }, s, {});
      const t0 = performance.now();
      await g.seek(t + 500);
      const ms = performance.now() - t0;
      const t1 = performance.now();
      await g.seek(t - 5000);
      const back = performance.now() - t1;
      const c = { ...counts() };
      say(
        `D N=${N}: first seek at the end ${ms.toFixed(0)} ms, then 10 updates back ${back.toFixed(0)} ms | peak ${g.peak()} entries, steps ${c.step ?? 0} rewind ${c.rewind ?? 0} miss ${c.miss ?? 0}`
      );
      for (const host of hosts.splice(0)) host.remove();
    }, 900_000);
  }
});

// On-air implementation moot, round 1 (Fable): the plan kept every walk's
// dead candidates (`dead`, `deadOrder`) and the test mode's walk records
// (`walkRecs`) for its life, though they are keyed by a walk's segments and
// a walk from the load makes its segments anew. A render that refuses its
// data starts the round over from the load, so N periods that each refuse a
// value take N + 1 walks, and the records grew with the sum, about N²/2,
// where the walk the plan reads has N dead candidates.
describe("the plan keeps only its walk's dead candidates and walk records (§7, Memory)", () => {
  /** deadHooks, with a render that refuses data starting with R. */
  const refusing: O['hooks'] = (box, g) => {
    const hooks = deadHooks!(box, g) as { render(data: Data): void };
    return {
      ...hooks,
      render(data: Data) {
        if (data.text.startsWith('R')) throw new UnsupportedError('R');
        hooks.render(data);
      },
    } as never;
  };
  test('N periods with a dead update and a refused one each: the records grow with N, not with the walks', async () => {
    // A take, an update in place that binds the row (a usable mark), one
    // that takes that row out of the page (dead), a takeout, and off air
    // an update the render refuses, which starts the round over.
    const N = 12;
    const s: ScheduledAction[] = [];
    for (let i = 0; i < N; i++) {
      const p = 55 + 2500 * i;
      s.push(at(p, 'playAction'));
      s.push(at(p + 500, 'updateAction', { data: { text: `A${i}` } }));
      s.push(at(p + 1000, 'updateAction', { data: { text: `Z${i}` } }));
      s.push(at(p + 1500, 'stopAction'));
      s.push(at(p + 2200, 'updateAction', { data: { text: `R${i}` } }));
    }
    const end = 55 + 2500 * N;
    for (const mode of [undefined, 'check'] as const) {
      let planned: TempoProbe['planned'];
      const g = await exportOf(
        {
          hooks: refusing,
          characteristics: {
            v_tempoProbe: (made: TempoProbe) => {
              if (made.planned) planned = made.planned;
            },
          },
        },
        s,
        mode
      );
      const ref = await exportOf({ hooks: refusing }, s, 'load');
      for (const t of [end, 55 + 1300, 55 + 2500 * 5 + 1300]) {
        expect(await g(t), `${mode ?? 'normal'}: the frame at ${t}`).toBe(
          await ref(t)
        );
      }
      const { records, rounds, candidates } = planned!();
      log(
        `dead records, ${mode ?? 'normal'}: ${rounds} rounds, ${JSON.stringify(records)}, candidates ${candidates.length}`
      );
      // A round from the load per refused value, and one more.
      expect(rounds).toBe(N + 1);
      // One dead candidate per period in the walk the plan reads; listOf
      // has taken them all in.
      expect(records.dead).toBe(N);
      expect(records.deadOrder).toBe(0);
      // The test mode records each on-air candidate's mark in the walk.
      expect(records.walkRecs).toBe(mode === 'check' ? 2 * N : 0);
      for (const host of hosts.splice(0)) host.remove();
    }
  });
});
