import { loop, par, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { createGlslShader, shaderTime } from '@taktful/tempo/shader';

export const html = `<div class="readout"></div>`;

const shader = createGlslShader({
  width: 640,
  height: 100,
  fragment: `
    uniform float time; // seconds, from shaderTime()

    void main() {
      // One period every 2 s, so a 2 s loop is seamless.
      float wave = 0.5 + 0.5 * sin(uv.x * 18.0 - time * 3.14159265);
      float band = 1.0 - smoothstep(0.0, 0.02, abs(uv.y - 0.5 - 0.3 * (wave - 0.5)));
      fragColor = vec4(0.24, 0.84, 0.71, 1.0) * band;
    }`,
  uniforms: { time: 0 },
});

export default function (stage: HTMLElement) {
  stage.prepend(shader.canvas);
  const readout = within(stage).one('.readout');

  return loop(
    par(
      // time goes from 0 to 2 over 2000 ms, linearly.
      shaderTime(shader, { duration: 2000 }),
      to(readout, {
        text: {
          from: 0,
          to: 2,
          format: (n: number) => `time ${n.toFixed(2)} s`,
        },
        duration: 2000,
        ease: 'linear',
      })
    )
  );
}
