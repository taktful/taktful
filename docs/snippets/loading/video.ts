import { loadMedia, tempoElement, timeline } from 'taktful';
import { defineGraphic, gdd } from 'taktful/schema';
import loopUrl from './loop.webm?url';

// A background loop: it plays in real time, and in non-real time it stays
// paused at its first frame, so every export frame shows that frame.
const descriptor = defineGraphic({
  id: 'backdrop',
  name: 'Backdrop',
  supportsNonRealTime: true,
  schema: gdd.object({}),
});

export default tempoElement(descriptor, {
  styles: 'video { position: absolute; inset: 0; opacity: 0; }',
  url: import.meta.url,
  setup(graphic) {
    const live = graphic.renderType === 'realtime';
    const video = document.createElement('video');
    video.src = loopUrl;
    video.loop = true;
    // Set in code: autoplay without a gesture needs it.
    video.muted = true;
    graphic.stage.append(video);
    return {
      // The video the graphic shows, at its first frame before the take.
      build: async (signal) => {
        await loadMedia(video, { signal, budget: graphic.loadBudget });
      },
      take: () => {
        // A write the stage watch can't see, allowed only because export
        // holds the video still.
        if (live) void video.play();
        return timeline().to(video, { opacity: 1, duration: 300 });
      },
      takeout: () => timeline().to(video, { opacity: 0, duration: 300 }),
    };
  },
});
