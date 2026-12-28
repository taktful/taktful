import {
  createMedia,
  html,
  loadMedia,
  loop,
  mediaTime,
  preloadImage,
  tempoElement,
  timeline,
  type Media,
} from 'taktful';
import { defineGraphic, gdd } from 'taktful/schema';
import backgroundUrl from './background.webm?url';
import stillUrl from './background.png?url';

// A title over a looping clip, 25 fps, 100 frames (4 s). An export shows an
// image in the clip's place. The takes are the same length either way.
const descriptor = defineGraphic({
  id: 'backdrop',
  name: 'Backdrop',
  supportsNonRealTime: true,
  schema: gdd.object({ title: gdd.singleLine() }),
});

/** The clip's element, muted, and looped by the browser. */
function clip() {
  const video = document.createElement('video');
  video.src = backgroundUrl;
  video.muted = true;
  video.loop = true;
  return video;
}

export default tempoElement(descriptor, {
  styles: `
    .box { position: absolute; inset: 0; opacity: 0; }
    video, img { position: absolute; width: 100%; height: 100%; object-fit: cover; }
    h1 { position: relative; }
  `,
  url: import.meta.url,
  setup(graphic) {
    // Chosen before any video is made, so an export doesn't load the clip.
    const video = graphic.renderType === 'non-realtime' ? undefined : clip();
    const title = html`<h1></h1>`;
    const box = html`<div class="box">
      ${video ?? html`<img src=${stillUrl} alt="" />`}${title}
    </div>`;
    graphic.stage.append(box);
    let media: Media | undefined;
    return {
      build: async (signal) => {
        const budget = graphic.loadBudget;
        if (!video) {
          await preloadImage(stillUrl, { signal, budget });
        } else if (await loadMedia(video, { signal, budget })) {
          media = createMedia(video, { frameRate: 25, frames: 100 });
        } else {
          video.removeAttribute('src');
          video.load();
        }
      },
      render: (data) => void (title.textContent = data.title),
      take: () => timeline().to(box, { opacity: 1, duration: 400 }),
      whileOnAir: () => media && loop(mediaTime(media)),
      takeout: () => timeline().to(box, { opacity: 0, duration: 300 }),
      teardown: () => media?.dispose(),
    };
  },
});
