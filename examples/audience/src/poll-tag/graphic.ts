import { tempoElement } from 'taktful';
import pollStyles from '../shared/poll.css?inline';
import { pollTag } from '../shared/poll.ts';
import slabStyles from '../shared/slab.css?inline';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';

/**
 * "New poll in the chat" and the question, for `hold` ms, then out by
 * itself. Played again while on screen, it takes out and in again with a new
 * hold. Updates while on air keep the deadline.
 */
export default tempoElement(descriptor, {
  styles: tokens + pollStyles + slabStyles,
  url: import.meta.url,
  setup(graphic) {
    const poll = pollTag(graphic.stage);
    return {
      ...poll.hooks,
      render: (data) =>
        poll.render({ label: data.label, question: data.question }),
      hold: (data) => data.hold,
    };
  },
});
