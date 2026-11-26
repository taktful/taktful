import { tempoElement } from 'taktful';
import pollStyles from '../shared/poll.css?inline';
import { pollTag } from '../shared/poll.ts';
import slabStyles from '../shared/slab.css?inline';
import tokens from '../shared/tokens.css?inline';
import descriptor, { type Data } from './manifest.ts';

/**
 * The same poll, as far as the tag can tell: a new tally moves the bars in
 * place rather than taking the tag out and in.
 */
const samePoll = (a: Data, b: Data) =>
  a.question === b.question &&
  a.label === b.label &&
  a.below === b.below &&
  a.alternatives.length === b.alternatives.length &&
  a.alternatives.every((alt, i) => alt.text === b.alternatives[i]?.text);

/**
 * The result a moderator has put on air. It stays until stopped. The result
 * reaches down to where the people in the shot have their heads, so it is
 * narrower than the opened tag and wraps its text.
 */
export default tempoElement(descriptor, {
  styles: tokens + pollStyles + slabStyles,
  url: import.meta.url,
  setup(graphic) {
    const poll = pollTag(graphic.stage);
    return {
      ...poll.hooks,
      render: (data) => poll.render(data),
      // render() sets the new shares; the bars then move to them.
      update: (prev, next) =>
        samePoll(prev, next) ? { in: poll.moveBars } : undefined,
    };
  },
});
