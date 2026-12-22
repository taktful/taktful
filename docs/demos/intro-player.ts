import { createPlayer, timeline, type Playback } from '@taktful/tempo';
import { html } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const plate = stage.appendChild(html`<div class="plate">Breaking news</div>`);
  // Room on its left, so the take starts on the stage and ends where the
  // plate rests.
  plate.style.marginLeft = '200px';
  const player = createPlayer();
  let last: Playback | null = null;

  const run = (name: string, anim: ReturnType<typeof timeline>) => {
    last = player.play(anim);
    last.finished.then(({ outcome }) => log(`${name}: ${outcome}`));
  };

  return {
    controls: {
      Take: () =>
        run(
          'take',
          timeline().fromTo(
            plate,
            { x: -200, opacity: 0 },
            { x: 0, opacity: 1, duration: 800, ease: 'outCubic' }
          )
        ),
      // No start values: they are captured from what is on screen.
      'Take out': () =>
        run(
          'take out',
          timeline().to(plate, {
            x: 200,
            opacity: 0,
            duration: 800,
            ease: 'inCubic',
          })
        ),
      Finish: () => last?.finish(),
    },
    dispose: () => player.dispose(),
  };
}
