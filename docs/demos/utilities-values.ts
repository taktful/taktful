import { createProgram, formatValue, fromTo, numberOf } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box')!;
  const program = createProgram();
  program.place(
    fromTo(
      box,
      { x: 0, rotate: 0, width: '44px', backgroundColor: '#ffb000' },
      {
        x: 300,
        rotate: '1turn',
        width: '20%',
        backgroundColor: '#6aa7ff',
        duration: 1000,
      }
    ),
    { at: 0 }
  );

  const show = (t: number) => {
    program.write(t);
    log(`at ${t} ms:`);
    for (const [channel, value] of program.sample(t).get(box) ?? []) {
      if (value === 'baseline') log(`  ${channel}: baseline`);
      else
        log(
          `  ${channel}: formatValue ${formatValue(value)}, numberOf ${numberOf(value)}`
        );
    }
  };

  return {
    controls: {
      'Sample at 250': () => show(250),
      'Sample at 1000': () => show(1000),
    },
    dispose: () => program.restore(),
  };
}
