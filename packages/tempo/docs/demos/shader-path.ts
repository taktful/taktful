import { timeline } from '@taktful/tempo';
import { createGlslShader, pathTexture } from '@taktful/tempo/shader';

const CIRCLE = 'M120 20 A50 50 0 1 1 119.9 20 Z';
const STAR =
  'M120 10 L146 64 L200 70 L160 106 L172 160 L120 132 L68 160 L80 106 L40 70 L94 64 Z';

const shader = createGlslShader({
  width: 240,
  height: 170,
  fragment: `
    uniform sampler2D shape; // the source is SVG path data
    uniform float shine;

    void main() {
      vec4 s = texture(shape, uv); // premultiplied white
      float light = smoothstep(shine - 0.15, shine, uv.x + uv.y * 0.3)
                  * (1.0 - smoothstep(shine, shine + 0.15, uv.x + uv.y * 0.3));
      vec3 colour = mix(vec3(1.0, 0.69, 0.0), vec3(1.0), light);
      fragColor = vec4(colour, 1.0) * s.a;
    }`,
  uniforms: { shine: -0.2 },
  textures: {
    shape: {
      texture: pathTexture({ width: 240, height: 170 }),
      source: CIRCLE,
    },
  },
});

export default function (stage: HTMLElement) {
  stage.prepend(shader.canvas);

  return (
    timeline()
      .from(shader.canvas, { scale: 0.6, opacity: 0, duration: 400 })
      .to(shader, { shine: 1.5, duration: 1000, ease: 'linear' })
      // A texture source is discrete: it switches, never interpolates.
      .set(shader, { shape: STAR })
      .fromTo(
        shader,
        { shine: -0.2 },
        { shine: 1.5, duration: 1000, ease: 'linear' }
      )
  );
}
