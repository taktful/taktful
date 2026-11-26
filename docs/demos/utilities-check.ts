import { createProgram, fromTo } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box') as HTMLElement;
  const program = createProgram();
  program.place(fromTo(box, { x: 0 }, { x: 300, duration: 1000 }), { at: 0 });
  program.write(500);

  const check = () => {
    const found = program.check();
    if (found.length === 0) log('check(): nothing');
    for (const v of found)
      log(`check(): ${v.channel} expected ${v.expected}, actual ${v.actual}`);
  };

  return {
    controls: {
      'check()': check,
      'Write translate by hand': () => {
        box.style.translate = '40px'; // the program owns this channel
        check();
      },
      'invalidate(), write(500)': () => {
        program.invalidate(box);
        program.write(500);
        check();
      },
    },
    dispose: () => program.restore(),
  };
}
