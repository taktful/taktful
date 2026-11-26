import { createProgram, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

const rows = [
  'finish at 600',
  'cancel at 600',
  'release at 600',
  'placed at 1700',
];

export const html = `
  <div class="rows">
    ${rows.map((r) => `<div class="row"><span class="label" style="min-width: 120px">${r}</span><div class="box small"></div></div>`).join('')}
    <div class="row">
      <input type="range" min="0" max="2400" value="0" style="width: 400px" />
      <span class="readout"></span>
    </div>
  </div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const $ = within(stage);
  const [a, b, c, d] = $.all('.box');
  const range = $.one('input') as HTMLInputElement;
  const readout = $.one('.readout')!;

  // Entries go in time order; every one has an explicit time.
  const slide = (box: Element | undefined) =>
    to(box, { x: 400, duration: 2000, ease: 'linear' });
  const program = createProgram();
  const pa = program.place(slide(a), { at: 0 });
  const pb = program.place(slide(b), { at: 0 });
  const pc = program.place(slide(c), { at: 0 });
  program.finish(pa, { at: 600 });
  program.cancel(pb, { at: 600 });
  program.release(pc, { at: 600 });
  program.reset({ at: 1600 }); // everything before it lets go
  program.place(slide(d), { at: 1700 });

  const show = (t: number) => {
    program.write(t);
    range.value = String(t);
    readout.textContent = `write(${t})`;
  };
  range.addEventListener('input', () => show(Number(range.value)));
  show(0);

  return {
    controls: {
      'write(300)': () => show(300),
      'write(1000)': () => show(1000),
      'write(2200)': () => show(2200),
      'restore()': () => {
        program.restore();
        log('restored: every written property is back at its baseline');
      },
    },
    dispose: () => program.restore(),
  };
}
