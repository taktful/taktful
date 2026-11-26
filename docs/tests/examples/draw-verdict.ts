// utilities.html, "drawVerdict": type-checked by `pnpm check`
// (docs/tsconfig.json). pages.spec.ts checks that the code after the marker
// is the page's code block, as written.
import type { WgslShader } from '@taktful/tempo/shader';

declare const shader: WgslShader<{ glow: number }, never>;
// ---
import { drawVerdict } from '@taktful/tempo';

shader.set({ glow: 0.8 });
const verdict = shader.canvas[drawVerdict](); // this draw's
const failure = await verdict; // undefined, or the draw's TempoError
