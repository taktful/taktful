import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { createGlslShader } from '@taktful/tempo/shader';

export const html = `<div class="readout"></div>`;

const shader = createGlslShader({
  width: 640,
  height: 100,
  fragment: `
    uniform int cells;   // a number, rounded at the draw
    uniform bool invert; // a number, true when it rounds to anything but 0
    uniform vec4 ink;    // a CSS colour, straight alpha

    void main() {
      bool on = int(uv.x * float(cells)) % 2 == 0;
      if (invert) on = !on;
      // The output is premultiplied, so multiply the colour by its alpha.
      fragColor = on ? vec4(ink.rgb * ink.a, ink.a) : vec4(0.0);
    }`,
  uniforms: { cells: 1, invert: 0, ink: '#6aa7ff' },
});

export default function (stage: HTMLElement) {
  stage.prepend(shader.canvas);
  const readout = within(stage).one('.readout');

  return (
    timeline({ defaults: { ease: 'linear' } })
      .to(shader, { cells: 12, duration: 2000 })
      // The same count as text, rounded as the draw rounds it.
      .to(
        readout,
        {
          text: {
            from: 1,
            to: 12,
            format: (n: number) => `cells ${Math.round(n)}`,
          },
          duration: 2000,
        },
        0
      )
      .set(shader, { invert: 1 }, '+=300')
      .to(shader, { ink: 'rgb(255 65 54 / 0.4)', duration: 800 }, '+=300')
  );
}
