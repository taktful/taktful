import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';

/** A round flag of crossed stripes, 512 × 512, drawn at 200 × 200. */
const flag =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
      '<mask id="m"><circle cx="256" cy="256" r="256" fill="#fff"/></mask>' +
      '<g mask="url(#m)"><path fill="#d80027" d="M0 0h512v512H0z"/>' +
      '<path fill="#eee" d="M128 0h96v512h-96zM0 208h512v96H0z"/>' +
      '<path fill="#0052b4" d="M152 0h48v512h-48zM0 232h512v48H0z"/></g></svg>'
  );

/**
 * Reduced from a port whose flags Chromium drew otherwise under the
 * stage's identity transform (`translate(0px, 0px) scale(1)`): the
 * positioned frame, the label's text on its `z-index: 2` slab and the
 * flag's `mix-blend-mode` show the difference. Not every detail is
 * needed (the slabs' `opacity: 0.9` isn't). Nothing moves: the take
 * returns no animation.
 */
export default waapiElement(descriptor, {
  styles: `
    .frame { position: absolute; left: 480px; top: 680px; width: 960px;
      display: flex; flex-direction: column; }
    .label { position: relative; z-index: 2; align-self: flex-start;
      height: 40px; padding: 0 10px; background: rgb(232, 21, 2);
      color: white; font: 600 28px/40px sans-serif; }
    .box { position: relative; overflow: hidden; display: flex;
      height: 240px; justify-content: center; }
    .slabs { position: absolute; inset: 0; display: flex;
      flex-direction: column; }
    .slab { position: relative; z-index: -1; height: 120px; opacity: 0.9;
      background: rgb(10, 35, 67); }
    .logo { position: relative; width: 200px; height: 200px;
      background: white; }
    .logo img { display: block; width: 200px; height: 200px;
      mix-blend-mode: multiply; transform: translate(-5px, -5px); }
  `,
  url: import.meta.url,
  setup(graphic) {
    const el = (tag: string, className = '') => {
      const e = document.createElement(tag);
      e.className = className;
      return e;
    };
    const frame = el('div', 'frame');
    const label = el('div', 'label');
    label.textContent = 'Live from the stadium';
    const box = el('div', 'box');
    const slabs = el('div', 'slabs');
    slabs.append(el('div', 'slab'), el('div', 'slab'));
    const logo = el('div', 'logo');
    const img = el('img') as HTMLImageElement;
    img.src = flag;
    logo.append(img);
    box.append(slabs, logo);
    frame.append(label, box);
    graphic.stage.append(frame);
    return {
      prepare: () => img.decode(),
      take: () => [],
      takeout: () => [],
    };
  },
});
