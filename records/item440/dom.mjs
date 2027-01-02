import { Window } from 'happy-dom';
let now = 1_700_000_000_000;
Date.now = () => now;
const w = new Window();
for (const k of [
  'document',
  'HTMLElement',
  'customElements',
  'Element',
  'Node',
  'ShadowRoot',
  'CSSStyleSheet',
])
  globalThis[k] = w[k];
globalThis.window = globalThis.window ?? globalThis;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
export const errors = [];
globalThis.reportError = (e) => errors.push(String(e));
export const clock = (ms) => {
  now += ms;
};
