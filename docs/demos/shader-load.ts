import { createGlslShader, svgTexture } from '@taktful/tempo/shader';
import type { DemoContext, Live } from '../src/harness.ts';

const badge = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
     <circle cx="12" cy="12" r="10" fill="${fill}"/>
     <path d="M7 12l3 3 7-7" stroke="#111" stroke-width="2.5" fill="none"/>
   </svg>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const shader = createGlslShader({
    width: 160,
    height: 160,
    fragment: `
      uniform sampler2D icon;
      void main() { fragColor = texture(icon, uv); }`,
    // '' needs no loading, so the shader draws at once.
    textures: {
      icon: { texture: svgTexture({ width: 160, height: 160 }), source: '' },
    },
  });
  stage.append(shader.canvas);

  const attempt = (f: () => void) => {
    try {
      f();
      log(`drawn; draws: ${shader.stats.draws}`);
    } catch (e) {
      log(
        `${(e as Error).name} ${(e as { code?: string }).code}: ${(e as Error).message}`
      );
    }
  };

  return {
    controls: {
      'set() before load()': () =>
        attempt(() => shader.set({ icon: badge('#ffb000') })),
      'load(), then set()': async () => {
        await shader.load({ icon: badge('#3ed6b5') });
        attempt(() => shader.set({ icon: badge('#3ed6b5') }));
      },
      'load() an animated SVG': () =>
        shader
          .load({
            icon: badge('#ff4136').replace(
              '</svg>',
              '<animate attributeName="r" to="4" dur="1s"/></svg>'
            ),
          })
          .catch((e: Error) => log(`load() rejects: ${e.message}`)),
    },
    dispose: () => shader.dispose(),
  };
}
