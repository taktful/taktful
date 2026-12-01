import { defineGraphic, gdd } from '@taktful/schema';
import { fromTo, set } from '@taktful/tempo';
import { afterEach, describe, expect, test } from 'vitest';
import { trialStyles, type ScheduledAction } from '@taktful/core';
import { createTempoGraphic, type TempoHooks } from '../src/tempo.ts';

/**
 * trialStyles() under the stage watch (docs/pages/tempo-graphics.html, "Finding
 * a break"): the trial's own `style` records on the elements it names are
 * passed over; every other write in the hook still fails it.
 */

const descriptor = defineGraphic({
  id: 'tempo-test',
  name: 'tempo test',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    text: gdd.singleLine({ default: 'Hello' }),
  }),
});
type D = typeof descriptor;
type Data = { text: string };
type Hooks = Partial<TempoHooks<D>>;

const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

const at = (
  timestamp: number,
  type: ScheduledAction['action']['type'],
  params: object = {}
) => ({ timestamp, action: { type, params } }) as ScheduledAction;

/** A take at 100, a new text at 1000 (an update in place). */
const schedule = [
  at(100, 'playAction'),
  at(1000, 'updateAction', { data: { text: 'Longer text' } }),
];

/**
 * A box with a label and a side element; `hooks` over a render that sets
 * the label's text and a take and an update that fade it.
 */
async function exportOf(
  hooks: (
    label: HTMLElement,
    box: HTMLDivElement,
    side: HTMLElement
  ) => Hooks = () => ({}),
  checkpoints: 'check' | 'watch' = 'watch',
  labelTag = 'span'
) {
  const host = document.createElement('div');
  document.body.append(host);
  hosts.push(host);
  const graphic = createTempoGraphic(host, descriptor, {
    url: 'https://renderer.example/trial-styles.mjs',
    setup(g) {
      const box = document.createElement('div');
      const label = document.createElement(labelTag);
      const side = document.createElement('i');
      box.append(label, side);
      g.stage.append(box);
      return {
        render(data: Data) {
          label.textContent = data.text;
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 500, ease: 'linear' }
          ),
        update: () => ({
          in: () =>
            fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            ),
        }),
        ...hooks(label, box, side),
      } as never;
    },
  });
  const loaded = await graphic.load({
    renderType: 'non-realtime',
    renderCharacteristics: { v_tempoCheckpoints: checkpoints },
  } as never);
  expect(loaded).toEqual({ statusCode: 200 });
  await graphic.setActionsSchedule({ schedule });
  return async (t: number) => {
    const r = (await graphic.goToTime({ timestamp: t })) as {
      statusCode: number;
      statusMessage?: string;
    };
    return { status: r.statusCode, message: r.statusMessage ?? '' };
  };
}

/** Squeezes the label: measures at `from`, then at -1px. */
const squeeze = (label: HTMLElement, from: string): string => {
  const at = (spacing: string) =>
    trialStyles(
      label,
      { letterSpacing: spacing, opacity: null },
      () => label.scrollWidth
    );
  return at('-1px') <= at(from) ? '-1px' : from;
};

describe('trialStyles() under the stage watch', () => {
  for (const mode of ['watch', 'check'] as const) {
    test(`a take and an update's in() that measure in a trial pass (${mode})`, async () => {
      const seek = await exportOf(
        (label) => ({
          render(data: Data) {
            label.textContent = data.text;
            // In render(), outside any watched call: a trial all the same.
            squeeze(label, '0px');
          },
          take: () => {
            const spacing = squeeze(label, squeeze(label, '0px'));
            return set(label, { letterSpacing: spacing });
          },
          update: () => ({
            in: () =>
              set(label, {
                letterSpacing: squeeze(label, label.style.letterSpacing),
              }),
          }),
        }),
        mode
      );
      for (const t of [50, 300, 1500, 200, 1200]) {
        const r = await seek(t);
        expect(r, `seek ${t}`).toEqual({ status: 200, message: '' });
      }
    });
  }

  // The helper throws on a write in read too; the watch's error, which
  // names the record, is the one the take fails with.
  test.each([
    ['a class', (l: HTMLElement) => l.classList.add('tight'), /class on span/],
    [
      'a child',
      (l: HTMLElement) => l.append(document.createElement('b')),
      /children of span/,
    ],
    [
      "another element's style",
      (_l: HTMLElement, side: HTMLElement) => (side.style.width = '1px'),
      /style on i/,
    ],
    [
      "a named element's text",
      (l: HTMLElement) => (l.textContent = 'x'),
      /children of span|text in span/,
    ],
  ])('a read that writes %s fails the take', async (_name, write, record) => {
    const seek = await exportOf((label, _box, side) => ({
      take: () => {
        trialStyles(label, { letterSpacing: '-1px' }, () => {
          write(label, side);
          return label.scrollWidth;
        });
        return set(label, { opacity: 1 });
      },
    }));
    const r = await seek(300);
    expect(r.status).toBe(500);
    expect(r.message).toContain('take() of "tempo-test" changed the stage');
    expect(r.message).toMatch(record);
    // The trial's own record is not among those named.
    expect(r.message).not.toMatch(/style on span/);
  });

  test.each([
    [
      'the named element',
      (label: HTMLElement) => (label.style.color = 'red'),
      /style on span/,
    ],
    [
      'another element',
      (_label: HTMLElement, box: HTMLElement) => (box.dataset.x = '1'),
      /data-x on div/,
    ],
  ])(
    'a write to %s before the trial still fails the take',
    async (_name, write, record) => {
      const seek = await exportOf((label, box) => ({
        take: () => {
          write(label, box);
          squeeze(label, '0px');
          return set(label, { opacity: 1 });
        },
      }));
      const r = await seek(300);
      expect(r.status).toBe(500);
      expect(r.message).toContain('take() of "tempo-test" changed the stage');
      expect(r.message).toMatch(record);
    }
  );

  test("an ordinary write's error names trialStyles()", async () => {
    const seek = await exportOf((label) => ({
      take: () => {
        label.style.letterSpacing = '-1px';
        label.style.removeProperty('letter-spacing');
        return set(label, { opacity: 1 });
      },
    }));
    const r = await seek(300);
    expect(r.status).toBe(500);
    expect(r.message).toContain('call trialStyles(element, styles, read)');
  });

  test('a put-back that does not match fails the take', async () => {
    // An element that writes its own style when the put-back takes the
    // attribute away (an attributeChangedCallback).
    class Restyled extends HTMLElement {
      static observedAttributes = ['style'];
      armed = false;
      attributeChangedCallback(_n: string, _o: string, value: string | null) {
        if (this.armed && value === null) {
          this.armed = false;
          this.style.color = 'red';
        }
      }
    }
    if (!customElements.get('trial-restyled')) {
      customElements.define('trial-restyled', Restyled);
    }
    const seek = await exportOf(
      (label) => ({
        take: () => {
          (label as Restyled).armed = true;
          trialStyles(label, { letterSpacing: '-1px' }, () => undefined);
          return set(label, { opacity: 1 });
        },
      }),
      'watch',
      'trial-restyled'
    );
    const r = await seek(300);
    expect(r.status).toBe(500);
    expect(r.message).toContain(
      'trialStyles() in a hook of "tempo-test" left the style attribute of trial-restyled other than it was before the trial'
    );
  });
});
