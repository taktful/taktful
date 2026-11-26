import { createGlslShader } from '@taktful/tempo/shader';
import type { DemoContext, Live } from '../src/harness.ts';

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const shader = createGlslShader({
    width: 320,
    height: 100,
    fragment: `
      uniform vec3 tint;
      void main() { fragColor = vec4(tint * (1.0 - uv.y * 0.5), 1.0); }`,
    uniforms: { tint: '#6aa7ff' },
    onLost: () => log('onLost'),
    onError: (e) => log(`onError: ${e.code}: ${e.message}`),
  });
  stage.append(shader.canvas);
  // The same context the shader holds, to lose it on purpose.
  const lose = shader.canvas
    .getContext('webgl2')!
    .getExtension('WEBGL_lose_context')!;

  return {
    controls: {
      'Read failure': () =>
        log(`failure: ${shader.failure?.message ?? 'none'}`),
      'Lose the context': () => {
        lose.loseContext();
        // Outstanding from the moment of the loss, before the event.
        log(`failure: ${shader.failure?.message}`);
      },
      'set() on a lost context': () => {
        shader.set({ tint: '#ff4136' }); // its draw error goes to onError, not out
        log(
          `draws: ${shader.stats.draws}, failure: ${shader.failure?.message}`
        );
      },
    },
    dispose: () => shader.dispose(),
  };
}
