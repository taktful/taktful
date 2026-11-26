import {
  createPlayer,
  createProgram,
  drawTarget,
  TempoError,
  timeline,
  to,
} from '@taktful/tempo';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = stage.querySelector('.box');
  const report = (e: unknown) =>
    log(
      e instanceof TempoError
        ? `${e.name} '${e.code}': ${e.message}`
        : String(e)
    );
  const attempt = (f: () => unknown) => {
    try {
      f();
      log('no error');
    } catch (e) {
      report(e);
    }
  };

  return {
    controls: {
      build: () => attempt(() => to(box, { x: 100, duration: -1 })),
      bind: () =>
        attempt(() =>
          createProgram().place(to(box, { colour: 'red' }), { at: 0 })
        ),
      time: () =>
        attempt(() => {
          const program = createProgram();
          program.place(to(box, { x: 100 }), { at: 100 });
          program.place(to(box, { y: 100 }), { at: 50 });
        }),
      window: () => {
        const player = createPlayer();
        player.play(timeline().to(box, { x: 100 }));
        // A later rAF callback in the same frame runs inside the player's frame window.
        requestAnimationFrame(() => {
          attempt(() => player.update());
          player.dispose();
        });
      },
      state: () =>
        attempt(() => {
          const player = createPlayer();
          player.dispose();
          player.play(to(box, { x: 100 }));
        }),
      draw: () =>
        attempt(() => {
          const broken = {
            v: 0,
            [drawTarget]() {
              throw new Error('the canvas is gone');
            },
          };
          const program = createProgram();
          program.place(to(broken, { v: 1, duration: 100 }), { at: 0 });
          program.write(50);
        }),
    },
  };
}
