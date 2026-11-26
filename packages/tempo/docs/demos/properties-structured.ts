import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="plate">Election night</div>`;

export default function (stage: HTMLElement) {
  const plate = within(stage).one('.plate');

  return (
    timeline()
      // Same functions, same number of numbers: each number tweens.
      .fromTo(
        plate,
        { clipPath: 'inset(0 100% 0 0)' },
        { clipPath: 'inset(0 0% 0 0)', duration: 800, ease: 'inOutCubic' }
      )
      .fromTo(
        plate,
        { boxShadow: '0 0 0px #ffb000', filter: 'blur(0px) brightness(1)' },
        {
          boxShadow: '0 12px 30px #3ed6b5',
          filter: 'blur(1px) brightness(1.3)',
          duration: 800,
        }
      )
  );
}
