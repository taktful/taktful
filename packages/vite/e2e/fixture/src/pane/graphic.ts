import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';

/**
 * Animation objects as a graphic may keep them: the take and the pulse are
 * made once and returned every time (idle at first; then cancelled by a
 * reset, or finished, or finished and removed by the browser, since the
 * takeout and an update's in animate every property the take does). `dim`
 * plays a scale backwards, filling backwards only: finished, it still shows
 * its start, scale(1.5), which no takeout replaces. `all` returns every
 * animation in the stage, the dot's CSS blink and its whileOnAir loop
 * among them; `grow` starts a CSS transition and returns the same.
 * `swell` plays a kept rotation filling forwards and returns it: finished,
 * it stays in `getAnimations()`, so a loop restarted with "list…" lists it.
 */
export default waapiElement(descriptor, {
  styles: `
    .pane { position: absolute; top: 96px; left: 96px; }
    .dot { animation: blink 1s steps(2) infinite; transition: scale 300ms; }
    .dot.big { scale: 2; }
    @keyframes blink { to { visibility: hidden; } }
  `,
  url: import.meta.url,
  setup(graphic) {
    const pane = document.createElement('div');
    pane.className = 'pane';
    // A dot the CSS blinks for ever, whatever the graphic does.
    const dot = document.createElement('div');
    dot.className = 'dot';
    graphic.stage.append(pane, dot);
    const take = new Animation(
      new KeyframeEffect(pane, [{ opacity: 1, transform: 'none' }], 100)
    );
    const pulse = new Animation(
      new KeyframeEffect(
        pane,
        [{ scale: '1' }, { scale: '1.2' }, { scale: '1' }],
        { duration: 300, fill: 'none' }
      )
    );
    // A property nothing else animates: no later animation replaces it.
    const swell = new Animation(
      new KeyframeEffect(pane, [{ rotate: '0deg' }, { rotate: '10deg' }], {
        duration: 300,
        fill: 'forwards',
      })
    );
    return {
      render(data) {
        pane.textContent = data.text;
      },
      // A custom property set to a space (valid CSS, read back as empty)
      // must not be reported as refused.
      rest: () => [
        [pane, { opacity: 0, transform: 'translateX(-40px)', '--on': ' ' }],
      ],
      // With the text "self", the take plays itself before it is returned,
      // and the takeout fades only, so the browser never removes the take.
      // With "list…" it plays itself too, so whileOnAir() finds it running.
      take: (_step, data) => {
        if (data.text === 'self' || data.text.startsWith('list')) take.play();
        return take;
      },
      takeout: (data) =>
        pane.animate(
          data.text === 'self'
            ? [{ opacity: 0 }]
            : [{ opacity: 0, transform: 'translateX(-40px)' }],
          100
        ),
      // On air, the dot breathes, for ever. With a text "list…", it
      // returns everything animating in the stage, the running take too.
      whileOnAir: (data) => {
        const breath = dot.animate([{ opacity: 1 }, { opacity: 0.6 }], {
          duration: 400,
          iterations: Infinity,
          direction: 'alternate',
        });
        return data.text.startsWith('list')
          ? graphic.stage.getAnimations({ subtree: true })
          : breath;
      },
      // In place, over every property of the take: the browser removes it.
      // With a text "list…", over its scale only: the take stays, finished.
      update: (_prev, next) => ({
        in: () =>
          next.text.startsWith('list')
            ? pane.animate([{ scale: '1' }], 50)
            : pane.animate([{ opacity: 1, transform: 'none' }], 50),
      }),
      actions: {
        pulse: () => pulse,
        // Played by the hook, as a finished one held must be to run again.
        swell: () => {
          swell.play();
          return swell;
        },
        // Everything animating in the stage, the finished take and the
        // dot's CSS animation among them.
        all: () => graphic.stage.getAnimations({ subtree: true }),
        // A CSS transition, returned with everything else animating.
        grow: () => {
          dot.classList.toggle('big');
          return graphic.stage.getAnimations({ subtree: true });
        },
        dim: () => {
          const dim = pane.animate(
            [{ transform: 'scale(1.5)' }, { transform: 'scale(1.2)' }],
            { duration: 100, fill: 'backwards' }
          );
          // Backwards: at time 0 with a rate of -1 it is finished at once,
          // and the animator plays it from its end. The test skips it, so
          // finish() ends it: Chromium now and then never settles a
          // backwards animation's finished promise.
          dim.updatePlaybackRate(-1);
          return dim;
        },
      },
    };
  },
});
