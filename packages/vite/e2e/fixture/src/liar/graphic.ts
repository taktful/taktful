import type { ReturnPayload } from '@taktful/core';
import { gsapElement } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from './manifest.ts';

const Element = gsapElement(descriptor, {
  styles: '.liar { position: absolute; top: 54px; right: 96px; }',
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'liar';
    graphic.stage.append(box);
    return {
      render(data) {
        box.textContent = data.text;
      },
      rest: () => [[box, { opacity: 0, x: 0 }]],
      take: () => gsap.timeline().to(box, { opacity: 1, duration: 0.3 }),
      step: () => gsap.timeline().to(box, { x: 10, duration: 0.7 }),
      takeout: () => gsap.timeline().to(box, { opacity: 0, duration: 0.2 }),
      actions: {
        whisper: () => undefined,
        wave: () =>
          gsap
            .timeline()
            .to(box, { x: 20, duration: 0.3 })
            .to(box, { x: 0, duration: 0.3 }),
      },
    };
  },
});

/**
 * Lie: the whisper's statusMessage is a number, not a string. On an action
 * no timing check calls, so that only the payload check meets it.
 */
export default class Liar extends Element {
  override async customAction(
    params: Parameters<InstanceType<typeof Element>['customAction']>[0]
  ) {
    const result = await super.customAction(params);
    return params.id === 'whisper'
      ? ({ ...result, statusMessage: 42 } as unknown as ReturnPayload)
      : result;
  }
}
