import {
  createMedia,
  loadMedia,
  mediaTime,
  tempoElement,
  timeline,
  type Media,
} from 'taktful';
import { defineGraphic, gdd } from 'taktful/schema';
import wipeUrl from './wipe.webm?url';

// A wipe timed to the take: 25 fps, 50 frames (2 s), with no sound. Live it
// plays natively; in export each frame is sought, so every exported frame
// shows the wipe's frame for its time.
const descriptor = defineGraphic({
  id: 'wipe',
  name: 'Wipe',
  supportsNonRealTime: true,
  schema: gdd.object({}),
});

export default tempoElement(descriptor, {
  styles: 'video { position: absolute; inset: 0; }',
  url: import.meta.url,
  setup(graphic) {
    const video = document.createElement('video');
    video.src = wipeUrl;
    // Silent: muted, so the catch-up keeps it on time live.
    video.muted = true;
    graphic.stage.append(video);
    // Made once the wipe has loaded.
    let media: Media | undefined;
    return {
      build: async (signal) => {
        if (await loadMedia(video, { signal, budget: graphic.loadBudget })) {
          media = createMedia(video, { frameRate: 25, frames: 50 });
          return;
        }
        // No wipe: no target, and the load stopped, so it can't show a
        // frame later live that the export never shows.
        video.removeAttribute('src');
        video.load();
      },
      take: () => media && timeline().add(mediaTime(media)),
      takeout: () => timeline().to(video, { opacity: 0, duration: 300 }),
      teardown: () => media?.dispose(),
    };
  },
});
