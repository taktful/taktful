import { loadMedia } from '@taktful/core';
import { tempoElement } from '@taktful/tempo-adapter';
import { set, timeline } from '@taktful/tempo';
import { createMedia, mediaTime, type Media } from '@taktful/tempo/media';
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
 * to in `.ready`. The raw fixture for the media guard: a video with no media
 * target, played in take() in real time, held paused at its first frame in
 * non-real time, unless `misbehave`. With `target` it makes a media target in
 * non-real time too, which an export refuses.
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
    let media: Media | undefined;
    const target = (el: HTMLVideoElement) =>
      createMedia(el, { frameRate: 25, frames: 25 });
    // A video of another window: no `instanceof` of this one takes it.
    const { target: at } = graphic.data;
    const framed = at === 'frame-rest' || at === 'frame-take';
    if (framed) {
      const frame = document.createElement('iframe');
      graphic.stage.append(ready, frame);
      const page = frame.contentDocument!;
      const inner = page.createElement('video');
      page.body.append(inner);
      media = target(inner);
    }
    return {
      rest: () =>
        at === 'frame-rest' && media ? set(media, { time: 400 }) : undefined,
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
        if (data.target === 'prepare') media = target(made);
        return { video: made, loaded };
      },
      render(data, prepared) {
        misbehave = data.misbehave;
        video = prepared?.video;
        ready.textContent = String(prepared?.loaded);
        // An iframe taken out of the page loses its document.
        if (framed) return;
        graphic.stage.replaceChildren(...(video ? [video] : []), ready);
      },
      take: (_step, data) => {
        if (data.target === 'frame-take' && media) {
          return timeline().add(mediaTime(media));
        }
        if (data.target === 'take' && video) {
          media ??= target(video);
          return timeline().add(mediaTime(media));
        }
        if (live || misbehave) void video?.play();
        return timeline().to(ready, { opacity: 1, duration: 200 });
      },
      takeout: () => {
        video?.pause();
        return timeline().to(ready, { opacity: 0, duration: 200 });
      },
      teardown: () => media?.dispose(),
    };
  },
});
