import { createPlayer, loop, timeline, type Playback } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `
  <div class="row" style="height: 120px; padding-left: 80px">
    <div class="plate">On air</div>
  </div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const plate = within(stage).one('.plate');
  const player = createPlayer();
  let pulse: Playback | null = null;

  const track = (name: string, pb: Playback) => {
    pb.finished.then(({ outcome }) => log(`${name}: ${outcome}`));
    return pb;
  };

  return {
    controls: {
      Pulse: () => {
        const beat = timeline()
          .to(plate, { scale: 1.3, duration: 400 })
          .to(plate, { scale: 1, duration: 400 });
        pulse = track('pulse', player.play(loop(beat)));
      },
      // Cuts in from whatever scale the pulse shows now, and holds 2.
      'Grow and hold': () =>
        track('hold', player.play(timeline().to(plate, { scale: 2 }))),
      // Lets go when it ends, so what is below it shows again.
      'Grow and let go': () =>
        track(
          'let go',
          player.play(timeline().to(plate, { scale: 2, fill: 'none' }))
        ),
      'Release pulse': () => pulse?.release(),
      Reset: () => player.reset(),
    },
    dispose: () => player.dispose(),
  };
}
