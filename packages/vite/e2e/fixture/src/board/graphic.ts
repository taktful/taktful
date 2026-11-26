import { collectRefs, html } from '@taktful/core';
import { gsapElement, timelineHandle } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from './manifest.ts';

const styles = `
  .board { position: absolute; top: 54px; left: 96px; padding: 16px 24px;
    background: #111; color: #fff; font: 600 40px/1.2 sans-serif; }
  .flash { position: absolute; inset: 0; background: #fff; opacity: 0; }
`;

// For e2e/gsap.spec.ts: the GSAP the graphic plays on (one copy in the
// folder, shared with the module that turns lag smoothing off),
// timelineHandle(), and a delay for the take, 0 unless a test sets one.
const knobs = { gsap, timelineHandle, takeDelay: 0 };
(window as unknown as { __board: typeof knobs }).__board = knobs;

export default gsapElement(descriptor, {
  styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="board" class="board">
        <span data-ref="label"></span> <span data-ref="score"></span>
        <div data-ref="flash" class="flash"></div>
      </div>`,
      {
        board: HTMLDivElement,
        label: HTMLSpanElement,
        score: HTMLSpanElement,
        flash: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.board);
    return {
      render(data) {
        refs.label.textContent = data.label;
        refs.score.textContent = String(data.score);
      },
      rest: () => [
        [refs.board, { opacity: 0 }],
        [refs.flash, { opacity: 0 }],
      ],
      take: () =>
        gsap
          .timeline({ delay: knobs.takeDelay })
          .to(refs.board, { opacity: 1, duration: 0.3 }),
      takeout: () =>
        gsap.timeline().to(refs.board, { opacity: 0, duration: 0.2 }),
      update: () => ({}),
      actions: {
        flash: () =>
          gsap
            .timeline()
            .to(refs.flash, { opacity: 0.6, duration: 0.2 })
            .to(refs.flash, { opacity: 0, duration: 0.2 }),
      },
    };
  },
});
