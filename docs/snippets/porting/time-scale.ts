import { timeline, warp } from 'taktful';

// GSAP:
//   tl.timeScale(0.2);
//   gsap.to(tl, { timeScale: 1, duration: 1, ease: 'none' });
// The timeline plays at 0.2 of its speed at first, speeds up evenly to full
// speed over 1000 ms, then plays on at full speed.
export function rampedTake(box: Element) {
  const tl = timeline()
    .to(box, { x: 600, duration: 1200 })
    .to(box, { opacity: 0, duration: 800 });
  const length = tl.duration; // 2000 ms of the timeline's own time
  const start = 0.2; // the speed at first
  const ramp = 1000; // ms of real time to reach full speed
  // How far the timeline has played by real time t is its speed summed up
  // to t. During the ramp the speed rises evenly, so that is the mean speed
  // so far times t; after it, the timeline moves on at speed 1.
  const inRamp = ((start + 1) / 2) * ramp; // 600 ms played in the ramp
  const played = (t: number) =>
    t < ramp
      ? start * t + ((1 - start) * t * t) / (2 * ramp)
      : inRamp + (t - ramp);
  // In real time: the ramp, then the rest at full speed. 2400 ms.
  const total = ramp + (length - inRamp);
  // warp() shows the timeline at ease(t / total) · length at real time t.
  const ease = Object.assign((p: number) => played(p * total) / length, {
    warpable: true,
  });
  return warp(tl, total, ease);
}
