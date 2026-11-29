import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A tempo graphic with a video, for loadMedia() and the media guard of
 * taktful/testing's non-real-time mounts (e2e/media.spec.ts).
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
  }),
});
