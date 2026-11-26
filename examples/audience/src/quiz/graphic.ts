import { tempoElement } from 'taktful';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import { setup } from './setup.ts';
import styles from './style.css?inline';

/**
 * A multi-step graphic on tempo: the element, with the setup from
 * setup.ts, where the hooks are.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup,
});
