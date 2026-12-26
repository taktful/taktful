import { createPlayer, timeline } from '@taktful/tempo';
import { createMedia, mediaTime } from '@taktful/tempo/media';

// A wipe at 25 fps, 50 frames (2 s), with no sound, over a title that fades
// in under it.
export async function playWipe(stage: HTMLElement, title: HTMLElement) {
  const video = document.createElement('video');
  // Silent: muted, so the catch-up keeps it on time on a real clock.
  video.muted = true;
  video.preload = 'auto';
  const loaded = new Promise<void>((resolve, reject) => {
    video.onloadeddata = () => resolve();
    video.onerror = () => reject(new Error('the wipe did not load'));
  });
  video.src = '/wipe.webm';
  stage.append(video);
  try {
    await loaded;
  } catch (error) {
    // Take the element out and stop its load before giving up.
    video.remove();
    video.removeAttribute('src');
    video.load();
    throw error;
  }

  // Made once the wipe has loaded.
  const media = createMedia(video, { frameRate: 25, frames: 50 });
  const player = createPlayer();
  player.play(
    timeline()
      .add(mediaTime(media), 0)
      .fromTo(title, { opacity: 0 }, { opacity: 1, duration: 400 }, 800)
  );

  return () => {
    player.dispose();
    media.dispose();
  };
}
