import {
  createMedia,
  loadMedia,
  mediaTime,
  tempoElement,
  timeline,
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
    const media = createMedia(video, { frameRate: 25, frames: 50 });
    return {
      build: async (signal) => {
        await loadMedia(video, { signal, budget: graphic.loadBudget });
      },
      take: () => timeline().add(mediaTime(media)),
      takeout: () => timeline().to(video, { opacity: 0, duration: 300 }),
      teardown: () => media.dispose(),
    };
  },
});
