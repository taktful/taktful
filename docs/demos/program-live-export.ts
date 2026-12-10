import {
  createPlayer,
  createProgram,
  to,
  type Animation,
  type Playback,
} from '@taktful/tempo';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="big">0</div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const big = stage.querySelector('.big')!;
  const live = { x: 0 };
  const take = (o: object) => to(o, { x: 300, duration: 1500 });
  const out = (o: object) => to(o, { x: 0, duration: 800, ease: 'inCubic' });

  // What was played and when, and every frame the player drew while
  // something played, up to the frame that ended it.
  const played: [(o: object) => Animation, number][] = [];
  const frames: [number, number][] = [];
  const playing = new Set<Playback>();
  // draw runs after every frame, also at rest: write only a changed text.
  const player = createPlayer({
    draw: () => {
      const text = live.x.toFixed(2);
      if (big.textContent !== text) big.textContent = text;
    },
  });
  player.on('frame', ({ time }) => {
    if (playing.size === 0) return;
    frames.push([time, live.x]);
    for (const p of playing) if (p.state !== 'running') playing.delete(p);
  });

  const play = (make: (o: object) => Animation) => {
    const playback = player.play(make(live));
    played.push([make, playback.at]);
    playing.add(playback);
  };

  return {
    controls: {
      Take: () => play(take),
      'Take out': () => play(out),
      'Export and compare': () => {
        // The same commands at the same times, on a manual program.
        const copy = { x: 0 };
        const program = createProgram();
        for (const [make, at] of played) program.place(make(copy), { at });
        const differ = frames.filter(([t, x]) => {
          program.write(t);
          return copy.x !== x;
        });
        log(`${frames.length} live frames, ${differ.length} differ in export`);
      },
    },
    dispose: () => player.dispose(),
  };
}
