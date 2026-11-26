import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, expect, test, vi } from 'vitest';
import type { Graphic } from '../src/controller.ts';
import { ografElement } from '../src/create.ts';
import type { OgrafGraphic } from '../src/element.ts';
import type { ScheduledAction } from '../src/protocol.ts';

/**
 * `graphic.data` while a schedule's prepares run together: right during
 * each hook call; read outside one (after an `await` in a prepare) while
 * a prepare other than the one called last runs, it warns once.
 */

const schema = gdd.object({ text: gdd.singleLine({ default: 'A' }) });
const descriptor = defineGraphic({
  id: 'data-preparing',
  name: 'Data preparing',
  schema,
  supportsNonRealTime: true,
});
type Data = { text: string };

const update = (timestamp: number, text: string): ScheduledAction => ({
  timestamp,
  action: { type: 'updateAction', params: { data: { text } } },
});

let count = 0;
/**
 * A non-real-time graphic with `hooks(graphic)` besides empty `render` and
 * `seek`.
 */
async function mount(
  hooks: (graphic: Graphic<typeof descriptor>) => object
): Promise<{
  element: OgrafGraphic<typeof descriptor>;
  graphic: () => Graphic<typeof descriptor>;
}> {
  let graphic!: Graphic<typeof descriptor>;
  const tag = `data-preparing-${++count}`;
  customElements.define(
    tag,
    class extends (ografElement(descriptor, {
      url: 'https://x/d.mjs',
      setup(g) {
        graphic = g;
        return { render() {}, seek() {}, ...hooks(g) };
      },
    }) as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<
    typeof descriptor
  >;
  document.body.append(element);
  await element.load({ renderType: 'non-realtime', renderCharacteristics: {} });
  return { element, graphic: () => graphic };
}

/**
 * A graphic whose prepare reads `graphic.data` in its synchronous part
 * and, with `readAfterAwait`, again after an `await`, logging what it
 * read.
 */
async function make(readAfterAwait = true) {
  const reads: string[] = [];
  const mounted = await mount((graphic) => ({
    async prepare(data: Data) {
      reads.push(`sync ${data.text}: ${graphic.data.text}`);
      await Promise.resolve();
      if (readAfterAwait) {
        reads.push(`async ${data.text}: ${graphic.data.text}`);
      }
      return data.text;
    },
  }));
  return { ...mounted, reads };
}

const warnings = () =>
  vi
    .mocked(console.warn)
    .mock.calls.map(([message]) => String(message))
    .filter((message) => message.includes('graphic.data'));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test('a read after an await in one of two parallel prepares warns once', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { element, reads } = await make();
  await element.setActionsSchedule({
    schedule: [update(0, 'B'), update(100, 'C')],
  });
  // The load's prepare first. Then in the hook calls, each prepare's data;
  // after the await, the data of the prepare called last, for both.
  expect(reads).toEqual([
    'sync A: A',
    'async A: A',
    'sync B: B',
    'sync C: C',
    'async B: C',
    'async C: C',
  ]);
  expect(warnings()).toEqual([
    `"data-preparing": graphic.data was read outside a hook call while a schedule's prepares ran together (after an await in prepare(), say); it is the data of the prepare called last, which may be another's. Use prepare's data argument`,
  ]);
  // Once per graphic, not at every schedule.
  await element.setActionsSchedule({
    schedule: [update(0, 'D'), update(100, 'E')],
  });
  expect(reads).toContain('async D: E');
  expect(warnings()).toHaveLength(1);
});

test('a read after the prepare called last has settled warns', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const reads: string[] = [];
  const { element } = await mount((graphic) => ({
    async prepare(data: Data) {
      if (data.text !== 'B') return data.text;
      await new Promise((resolve) => setTimeout(resolve, 5));
      reads.push(`async B: ${graphic.data.text}`);
      return data.text;
    },
  }));
  await element.setActionsSchedule({
    schedule: [update(0, 'B'), update(100, 'C')],
  });
  // C's prepare, called last, settles while B's waits: one prepare runs,
  // but not the one whose data graphic.data holds.
  expect(reads).toEqual(['async B: C']);
  expect(warnings()).toHaveLength(1);
});

test("the prepare called last reads its own data alone after another's settled, silently", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const reads: string[] = [];
  const { element } = await mount((graphic) => ({
    async prepare(data: Data) {
      if (data.text !== 'C') return data.text;
      await new Promise((resolve) => setTimeout(resolve, 5));
      reads.push(`async C: ${graphic.data.text}`);
      return data.text;
    },
  }));
  await element.setActionsSchedule({
    schedule: [update(0, 'B'), update(100, 'C')],
  });
  // B's prepare settles at once and must not clear C's mark as the one
  // called last: C, still running alone, holds graphic.data.
  expect(reads).toEqual(['async C: C']);
  expect(warnings()).toEqual([]);
});

test('a planner hook called from a prepare after an await stays silent', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const reads: string[] = [];
  let plan = false;
  let take = 100;
  const { element } = await mount((graphic) => ({
    async prepare(data: Data) {
      await Promise.resolve();
      // A fresh length each time, so the plan is not cached.
      if (plan) graphic.planned({ take: ++take });
      return data.text;
    },
    update() {
      reads.push(`update: ${graphic.data.text}`);
      return true;
    },
  }));
  await element.setActionsSchedule({
    schedule: [
      { timestamp: 0, action: { type: 'playAction', params: {} } },
      update(1000, 'B'),
    ],
  });
  reads.length = 0;
  plan = true;
  // Two prepares run; planning calls update() with the frame state set.
  await element.setActionsSchedule({
    schedule: [update(100, 'C'), update(200, 'D')],
  });
  expect(reads.length).toBeGreaterThan(0);
  expect(warnings()).toEqual([]);
});

test('reads in the synchronous part of the hook stay silent', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { element, reads } = await make(false);
  await element.setActionsSchedule({
    schedule: [update(0, 'B'), update(100, 'C')],
  });
  expect(reads).toEqual(['sync A: A', 'sync B: B', 'sync C: C']);
  expect(warnings()).toEqual([]);
});

test('a read after an await with one prepare running stays silent', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { element, reads } = await make();
  await element.setActionsSchedule({ schedule: [update(0, 'B')] });
  expect(reads).toContain('async B: B');
  expect(warnings()).toEqual([]);
});

test('reads outside a schedule stay silent', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { reads, graphic } = await make();
  // The load's prepare, after its await, and a read with nothing running.
  expect(reads).toEqual(['sync A: A', 'async A: A']);
  expect(graphic().data.text).toBe('A');
  expect(warnings()).toEqual([]);
});
