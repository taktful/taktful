import { loadMedia } from '@taktful/core';
import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import clipUrl from './clip.webm?url';
import descriptor from './manifest.ts';

// For e2e/media.spec.ts, which calls it on the video the graphic shows.
(window as unknown as { __flick: object }).__flick = { loadMedia };

const urls: Record<string, string> = {
  clip: new URL(clipUrl, import.meta.url).href,
  missing: new URL('missing.webm', import.meta.url).href,
};

/**
 * A 1 s, 64x36 test clip (ffmpeg's testsrc2, VP9), loaded in prepare() into
 * a video made there and shown by render(), with what loadMedia() resolved
 * to in `.ready`. As the docs' background loop: played in take() in real
 * time, held paused at its first frame in non-real time, unless `misbehave`.
 */
export default tempoElement(descriptor, {
  styles: `video { position: absolute; top: 96px; left: 96px; }`,
  url: import.meta.url,
  setup(graphic) {
    const live = graphic.renderType === 'realtime';
    const ready = document.createElement('p');
    ready.className = 'ready';
    let video: HTMLVideoElement | undefined;
    let misbehave = false;
    return {
      prepare: async (data, signal) => {
        const made = document.createElement('video');
        // In code, not as attributes: muted for autoplay without a gesture.
        made.muted = true;
        made.loop = true;
        const names = data.sources.split(' ').filter(Boolean);
        if (names.length === 1) made.src = urls[names[0]!]!;
        else {
          for (const name of names) {
            const source = document.createElement('source');
            source.src = urls[name]!;
            source.type = 'video/webm';
            made.append(source);
          }
        }
        const loaded = await loadMedia(made, {
          signal,
          budget: graphic.loadBudget,
        });
        return { video: made, loaded };
      },
      render(data, prepared) {
        misbehave = data.misbehave;
        video = prepared?.video;
        ready.textContent = String(prepared?.loaded);
        graphic.stage.replaceChildren(...(video ? [video] : []), ready);
      },
      take: () => {
        if (live || misbehave) void video?.play();
        return timeline().to(ready, { opacity: 1, duration: 200 });
      },
      takeout: () => {
        video?.pause();
        return timeline().to(ready, { opacity: 0, duration: 200 });
      },
    };
  },
});
