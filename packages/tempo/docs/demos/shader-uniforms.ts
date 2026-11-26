import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { createGlslShader } from '@taktful/tempo/shader';

export const html = `
  <div class="headline" style="position:absolute;left:64px;top:76px;color:#111">
    Storm closes the bridge
  </div>`;

// Made once, as a graphic makes it in its setup; each run places its canvas.
const shader = createGlslShader({
  width: 640,
  height: 140,
  fragment: `
    uniform float reveal;
    uniform vec2 spot;
    uniform vec3 tint;

    void main() {
      // A plate wiped in from the left, lit by a soft spot (both in uv).
      float plate = step(uv.x, reveal);
      vec2 d = (uv - spot) * resolution / resolution.y;
      vec3 colour = tint * (0.7 + 0.6 * exp(-6.0 * dot(d, d)));
      fragColor = vec4(colour, 1.0) * plate; // premultiplied
    }`,
  uniforms: { reveal: 0, spot: '0.1 0.5', tint: '#ffb000' },
});

export default function (stage: HTMLElement) {
  stage.prepend(shader.canvas);
  const headline = within(stage).one('.headline');

  // Uniforms are tweened like any plain object's properties.
  return timeline({ defaults: { duration: 800, ease: 'inOutCubic' } })
    .to(shader, { reveal: 1 })
    .from(headline, { opacity: 0, x: -30, duration: 500 }, '-=300')
    .to(shader, { spot: '0.9 0.5', duration: 1400 })
    .to(shader, { tint: '#3ed6b5' }, '<+=300');
}
