import { stagger, waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';

/**
 * The take is made once and returned at every take, forwards (the takeout
 * reverses it, and a reversal sticks); the takeout reverses it (`reverse()`
 * leaves its rate pending in Chromium). Each step adds 20px to
 * where the card is (`composite: 'add'`). The card's `::before` fades with
 * the take. The pulse has no fill and is made once. `deal` fades in three
 * chips 100 ms apart, with `stagger()`. Every easing is linear, so a
 * frame's values follow from its time.
 */
export default waapiElement(descriptor, {
  styles: `
    .card { position: absolute; top: 96px; left: 96px; width: 200px; }
    .card::before { content: ''; display: block; height: 8px; background: red; }
    .chip { position: absolute; top: 300px; width: 40px; height: 40px; background: blue; }
  `,
  url: import.meta.url,
  setup(graphic) {
    const card = document.createElement('div');
    card.className = 'card';
    const chips = [0, 1, 2].map((i) => {
      const chip = document.createElement('div');
      chip.className = 'chip';
      chip.style.left = `${96 + i * 60}px`;
      return chip;
    });
    graphic.stage.append(card, ...chips);
    const show = new Animation(
      new KeyframeEffect(card, [{ opacity: 1, transform: 'none' }], 400)
    );
    const pulse = new Animation(
      new KeyframeEffect(
        card,
        [{ scale: '1' }, { scale: '1.5' }, { scale: '1' }],
        { duration: 200, fill: 'none' }
      )
    );
    return {
      render(data) {
        card.textContent = data.text;
      },
      rest: () => [
        [card, { opacity: 0, transform: 'translateX(-40px)' }],
        [chips, { opacity: 0 }],
      ],
      take: () => [
        // Setting the rate also drops one reverse() left pending.
        ((show.playbackRate = 1), show),
        card.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 400,
          pseudoElement: '::before',
        }),
      ],
      step: () =>
        card.animate([{ translate: '20px' }], {
          duration: 200,
          composite: 'add',
        }),
      takeout: () => (show.reverse(), show),
      actions: {
        pulse: () => pulse,
        deal: () =>
          stagger(
            chips.map((chip) => chip.animate([{ opacity: 1 }], 200)),
            100
          ),
      },
    };
  },
});
