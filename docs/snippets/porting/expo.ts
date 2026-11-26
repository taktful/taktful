import { to } from 'taktful';

// GSAP 3.12 and later: expo.in blended with p^6, so it starts at 0 exactly.
// expo.out and expo.inOut are made from it, as GSAP makes them.
export const expoIn = (p: number) => 2 ** (10 * (p - 1)) * p + p ** 6 * (1 - p);
export const expoOut = (p: number) => 1 - expoIn(1 - p);
export const expoInOut = (p: number) =>
  p < 0.5 ? expoIn(p * 2) / 2 : 1 - expoIn((1 - p) * 2) / 2;

// GSAP: gsap.to(el, { x: 0, duration: 0.45, ease: 'expo.out' })
export const slideIn = (el: Element) =>
  to(el, { x: 0, duration: 450, ease: expoOut });
