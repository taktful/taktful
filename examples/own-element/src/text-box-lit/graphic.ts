import {
  cssEase,
  type CustomParams,
  type LoadParams,
  type OgrafGraphic,
  type PlayParams,
  type StopParams,
  type UpdateParams,
} from 'taktful';
import { createWaapiGraphic } from '@taktful/waapi-adapter';
import { html, LitElement } from 'lit';
import textBox from '../shared/text-box.css?inline';
import descriptor, { type Data } from './manifest.ts';

/**
 * Off air: the rest state, which cancelling the animations returns to. In
 * the CSS, not in a `rest()` hook: Lit owns the box's `style` attribute
 * (the accent colour), and writing it again would drop inline rest styles.
 */
const rest = '.box { opacity: 0; transform: translateX(-40px); }';

/**
 * The text box as a Lit element, for a team that already builds on Lit.
 * Lit draws the box from the data in its own `render()`; the controller
 * runs the protocol, and the hooks animate with the Web Animations API.
 *
 * Lit renders into whatever `createRenderRoot()` returns, so it returns the
 * controller's stage: the box is laid out at the graphic's resolution and
 * scaled with it, under the controller's styles. The `render` hook asks Lit
 * to draw at once, so a take built right after it finds the box. The
 * animations fill forwards, and every reset cancels them.
 *
 * A real-time graphic, so it leaves out the optional `goToTime` and
 * `setActionsSchedule`.
 */
export default class TextBox
  extends LitElement
  implements OgrafGraphic<typeof descriptor>
{
  readonly #graphic = createWaapiGraphic(this, descriptor, {
    styles: textBox + rest,
    url: import.meta.url,
    setup: () => ({
      render: () => {
        this.requestUpdate();
        this.performUpdate();
      },

      take: () =>
        this.#box().animate([{ opacity: 1, transform: 'none' }], {
          duration: 500,
          // GSAP's power3.out, tempo's outQuart, as the other two ways ease.
          easing: cssEase['power3.out'],
        }),

      takeout: () =>
        this.#box().animate([{ opacity: 0, transform: 'translateX(40px)' }], {
          duration: 400,
          easing: cssEase['power3.in'],
        }),

      // A new colour in place: Lit draws it, nothing moves. A new text goes
      // out and in again.
      update: (prev, next) => (prev.text === next.text ? {} : undefined),
    }),
  });

  protected override createRenderRoot() {
    return this.#graphic.stage;
  }

  protected override render() {
    const data: Data = this.#graphic.data;
    return html`<div class="box" style=${`--accent: ${data.color}`}>
      <span>${data.text}</span>
    </div>`;
  }

  // Return types written out: these read #graphic, whose type TypeScript
  // infers from the hooks that call them.
  #box(): HTMLElement {
    return this.#graphic.stage.querySelector('.box')!;
  }

  // The OGraf methods, handed to the controller.
  load(params: LoadParams<Partial<Data>>) {
    return this.#graphic.load(params);
  }
  dispose() {
    return this.#graphic.dispose();
  }
  playAction(params: PlayParams) {
    return this.#graphic.playAction(params);
  }
  stopAction(params: StopParams) {
    return this.#graphic.stopAction(params);
  }
  updateAction(params: UpdateParams<Partial<Data>>) {
    return this.#graphic.updateAction(params);
  }
  customAction(params: CustomParams) {
    return this.#graphic.customAction(params);
  }
}
