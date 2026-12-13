import { loadMedia } from '@taktful/core';
import type { GraphicDescriptor } from '@taktful/schema';
import { tempoElement } from '@taktful/tempo-adapter';
import { drawVerdict, loop, set, timeline } from '@taktful/tempo';
import { createMedia, mediaTime } from '@taktful/tempo/media';
import clipUrl from '../flick/clip.webm?url';

/**
 * A tempo graphic whose loop on air plays a clip (issue 1, item 213): the
 * flick fixture's 1 s, 25 fps clip, muted, on a native `loop` element,
 * timed with `whileOnAir: () => loop(mediaTime(media))`. With `rest`, a
 * rest animation binds the clip to its first frame after every reset.
 * Nothing works around a reset: a play and a stop end with the clip paused
 * on that frame, as one by one.
 */
export function spool<D extends GraphicDescriptor>(
  descriptor: D,
  url: string,
  { rest }: { rest: boolean }
) {
  return tempoElement(descriptor, {
    styles: `video { position: absolute; top: 96px; left: 96px; }`,
    url,
    setup(graphic) {
      const video = document.createElement('video');
      video.src = new URL(clipUrl, import.meta.url).href;
      // In code, not as attributes: muted, so it plays without a gesture.
      video.muted = true;
      video.loop = true;
      graphic.stage.append(video);
      const media = createMedia(video, { frameRate: 25, frames: 25 });
      return {
        build: async (signal) => {
          await loadMedia(video, { signal, budget: graphic.loadBudget });
          // The target's first seek shown, so a take plays the clip within
          // a frame or two, as on a graphic loaded well before its take.
          await (video as unknown as { [drawVerdict](): Promise<unknown> })[
            drawVerdict
          ]();
        },
        ...(rest ? { rest: () => set(media, { time: 0 }) } : {}),
        take: () => timeline().to(video, { opacity: 1, duration: 200 }),
        whileOnAir: () => loop(mediaTime(media)),
        takeout: () => timeline().to(video, { opacity: 0.5, duration: 200 }),
        teardown: () => media.dispose(),
      };
    },
  });
}
