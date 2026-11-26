import {
  createTempoGraphic,
  forwardOgrafMethods,
  type OgrafGraphic,
} from 'taktful';
import offAir from '../shared/off-air.css?inline';
import styles from '../shared/text-box.css?inline';
import descriptor from './manifest.ts';
import { setup } from './setup.ts';

/**
 * The OGraf methods `forwardOgrafMethods()` writes on the class, declared
 * by an interface of its name. `OgrafGraphic<typeof descriptor>` types
 * them from the spec, the data's type, and the non-real-time methods the
 * descriptor asks for.
 */
interface TextBox extends OgrafGraphic<typeof descriptor> {}

/**
 * The text box as a class of your own: the element owns its controller,
 * and `forwardOgrafMethods()` gives it the OGraf methods, each handing
 * over to the controller. A method the class writes itself is kept, so
 * every method is yours to change. The class can extend another, and it
 * can add methods of its own, such as `onAir` here, for a page that
 * hosts it.
 */
class TextBox extends HTMLElement {
  readonly #graphic = createTempoGraphic(this, descriptor, {
    styles: styles + offAir,
    url: import.meta.url,
    setup,
  });

  static {
    forwardOgrafMethods(this, descriptor, (box) => box.#graphic);
  }

  /** Something is on screen. */
  get onAir(): boolean {
    return this.#graphic.onAir;
  }
}

export default TextBox;
