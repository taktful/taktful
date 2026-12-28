import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic with a video, for loadMedia() and the media guard of
 * taktful/testing's non-real-time mounts (e2e/media.spec.ts), and for an
 * export's refusal of a media target (e2e/testing.spec.ts).
 */
export default defineGraphic({
  id: 'flick',
  name: 'Flick',
  description:
    'A tempo graphic that loads a short video in prepare() and plays it in real time.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    /**
     * The video's sources, by name, separated by spaces: `clip` the clip,
     * `missing` a file that is not there. One name is the `src`; more are
     * `<source>` elements.
     */
    sources: gdd.singleLine({ default: 'clip' }),
    /** Play the video in non-real time too, which the guard must catch. */
    misbehave: gdd.boolean({ default: false }),
    /**
     * Make a media target on the video, which an export refuses: `prepare`
     * makes it in prepare(), `take` makes it in take() and plays the clip
     * from it. `frame-rest` and `frame-take` make it on a video in an
     * iframe's document, which rest() or take() animates; the video has no
     * source.
     */
    target: gdd.singleLine({ default: '' }),
  }),
});
