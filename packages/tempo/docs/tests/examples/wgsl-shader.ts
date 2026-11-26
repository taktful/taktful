// shader.html, "The WGSL backend": the textured example, type-checked by
// `pnpm check` (docs/tsconfig.json). pages.spec.ts checks that the code
// after the marker is the page's code block, as written.
declare const fragment: string;
declare const stage: HTMLElement;
// ---
import { createWgslShader, textTexture } from '@taktful/tempo/shader';

const shader = createWgslShader({
  width: 1400,
  height: 300,
  fragment, // the module above, as a string
  uniforms: { glow: 0.6, time: 0 },
  textures: {
    title: {
      texture: textTexture({
        family: 'Inter',
        size: 120,
        width: 1400,
        height: 300,
        x: 40,
      }),
      source: 'Ola Nordmann',
    },
  },
});
stage.append(shader.canvas);
// The device, the pipeline and the first draw; a compile error rejects.
await shader.load();
shader.set({ title: 'Kari Nordmann', glow: 0.8 });
