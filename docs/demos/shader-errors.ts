import { createProgram, to, TempoError } from '@taktful/tempo';
import { createGlslShader } from '@taktful/tempo/shader';
import type { DemoContext, Live } from '../src/harness.ts';

const FRAGMENT = `
  uniform float glow;
  uniform vec3 tint;
  void main() { fragColor = vec4(tint * glow, 1.0); }`;

export default function (_stage: HTMLElement, { log }: DemoContext): Live {
  const attempt = (f: () => unknown) => {
    try {
      f();
      log('no error');
    } catch (e) {
      log(e instanceof TempoError ? `${e.code}: ${e.message}` : String(e));
    }
  };
  const make = (
    uniforms: Record<string, number | string>,
    fragment = FRAGMENT
  ) => createGlslShader({ width: 8, height: 8, fragment, uniforms }).dispose();

  return {
    controls: {
      'A declared uniform left out': () => attempt(() => make({ glow: 1 })),
      'A wrong type': () => attempt(() => make({ glow: 1, tint: '1 0' })),
      'A refused name': () =>
        attempt(() =>
          make(
            { delay: 1 },
            'uniform float delay; void main() { fragColor = vec4(delay); }'
          )
        ),
      'A compile error': () =>
        attempt(() =>
          make(
            { glow: 1, tint: 'red' },
            FRAGMENT.replace('glow, 1.0', 'glw, 1.0')
          )
        ),
      'A wrong value at place()': () =>
        attempt(() => {
          const shader = createGlslShader({
            width: 8,
            height: 8,
            fragment: FRAGMENT,
            uniforms: { glow: 0, tint: 'red' },
          });
          try {
            createProgram().place(to(shader, { tint: 'rgb(0 0 0 / 0.5)' }), {
              at: 0,
            });
          } finally {
            shader.dispose();
          }
        }),
    },
  };
}
