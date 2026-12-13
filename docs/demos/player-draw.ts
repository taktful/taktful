import { createPlayer, timeline } from '@taktful/tempo';
import type { Live } from '../src/harness.ts';

export const html = `<canvas width="560" height="120"></canvas>`;

export default function (stage: HTMLElement): Live {
  const ctx = stage.querySelector('canvas')!.getContext('2d')!;
  const ball = { x: 30, y: 60, r: 14 };

  let last: typeof ball | undefined;

  // The player calls draw after every frame's writes, also when nothing
  // plays. Redraw the canvas only when the ball changes, so the page
  // does no painting at rest.
  const player = createPlayer({
    draw: () => {
      if (last && last.x === ball.x && last.y === ball.y && last.r === ball.r)
        return;
      ctx.clearRect(0, 0, 560, 120);
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, ball.r, 0, 2 * Math.PI);
      ctx.fillStyle = '#ffb000';
      ctx.fill();
      last = { ...ball };
    },
  });
  player.write();

  return {
    controls: {
      Play: () =>
        player.play(
          timeline()
            .to(ball, { x: 520, duration: 1200, ease: 'inOutCubic' })
            .to(ball, { r: 30, duration: 400, ease: 'outBack' }, '<+=400')
        ),
      Reset: () => player.reset(),
    },
    dispose: () => player.dispose(),
  };
}
