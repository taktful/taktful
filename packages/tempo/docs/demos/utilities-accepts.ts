import { acceptsValue, createProgram, to } from '@taktful/tempo';
import type { DemoContext, Live } from '../src/harness.ts';

export default function (_stage: HTMLElement, { log }: DemoContext): Live {
  // A gauge that takes levels from 0 to 100 and nothing else.
  const gauge = {
    level: 0,
    [acceptsValue](prop: string, value: number | string | boolean) {
      if (typeof value !== 'number' || value < 0 || value > 100) {
        throw new Error(
          `${prop} takes a number from 0 to 100, not ${JSON.stringify(value)}`
        );
      }
    },
  };
  const program = createProgram();
  let at = 0;
  const place = (level: number | string) => {
    try {
      program.place(to(gauge, { level, duration: 100 }), { at: (at += 100) });
      log(`placed: level ${level}`);
    } catch (e) {
      log((e as Error).message);
    }
  };

  return {
    controls: {
      'level 80': () => place(80),
      'level 150': () => place(150),
      "level '+=30'": () => place('+=30'),
    },
    dispose: () => program.restore(),
  };
}
