import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, expect, test, vi } from 'vitest';
import { ografElement } from '../src/create.ts';
import type { OgrafGraphic } from '../src/element.ts';

// Issue 1, item 156: what a non-real-time seek does about an image it gave
// up on. Every decode() is held until the test settles it; the element's
// own seek() draws an <img> in the stage.

interface Decode {
  img: HTMLImageElement;
  resolve: () => void;
}

let decodes: Decode[] = [];
/** The <img> elements the seeks drew. */
const drawn = new Set<HTMLImageElement>();
const { decode } = HTMLImageElement.prototype;

afterEach(() => {
  HTMLImageElement.prototype.decode = decode;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  decodes = [];
  drawn.clear();
});

let tagCount = 0;

/** A non-real-time graphic whose seek draws `<img src="https://x/a.png">`. */
async function graphic() {
  HTMLImageElement.prototype.decode = function (this: HTMLImageElement) {
    return new Promise<void>((resolve) => decodes.push({ img: this, resolve }));
  };
  const descriptor = defineGraphic({
    id: 'picture',
    name: 'Picture',
    schema: gdd.object({}),
    supportsNonRealTime: true,
  });
  const Element = ografElement(descriptor, {
    url: 'https://x/s.mjs',
    setup(g) {
      return {
        seek() {
          const img = document.createElement('img');
          img.src = 'https://x/a.png';
          drawn.add(img);
          g.stage.replaceChildren(img);
        },
      };
    },
  });
  const tag = `seek-images-${++tagCount}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<
    typeof descriptor
  >;
  document.body.append(element);
  await element.load({
    renderType: 'non-realtime',
    renderCharacteristics: {},
  });
  await element.setActionsSchedule({ schedule: [] });
  return element;
}

/** The decodes of elements no seek drew: the copies. */
const copies = () => decodes.filter(({ img }) => !drawn.has(img));

/** A seek to `ms`, and whether it has answered after `wait` ms. */
async function seek(
  element: OgrafGraphic<any>,
  ms: number,
  wait: number
): Promise<boolean> {
  let answered = false;
  void element.goToTime!({ timestamp: ms }).then(() => (answered = true));
  await vi.advanceTimersByTimeAsync(wait);
  return answered;
}

test('a source given up on is not waited for while a copy of the element loads it, and is again once it has', async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const element = await graphic();
  // The redraw after setActionsSchedule() has no seek to redraw.
  expect(await seek(element, 100, 2900)).toBe(false);
  expect(await seek(element, 100, 200)).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(copies()).toHaveLength(1);
  expect(copies()[0]!.img.getAttribute('src')).toBe('https://x/a.png');
  // While the copy loads: no wait.
  expect(await seek(element, 200, 0)).toBe(true);
  // Loaded: the source is waited for again.
  copies()[0]!.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(await seek(element, 300, 100)).toBe(false);
  expect(warn).toHaveBeenCalledTimes(1);
});

test('dispose() stops the load of the copy', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const element = await graphic();
  expect(await seek(element, 100, 3100)).toBe(true);
  const [copy] = copies();
  expect(copy!.img.getAttribute('src')).toBe('https://x/a.png');
  await element.dispose({});
  expect(copy!.img.hasAttribute('src')).toBe(false);
  expect(copy!.img.hasAttribute('srcset')).toBe(false);
});
