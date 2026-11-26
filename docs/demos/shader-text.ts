import { timeline } from '@taktful/tempo';
import { createGlslShader, textMaskTexture } from '@taktful/tempo/shader';

// A family only this graphic adds, from a system font through local().
const FAMILY = 'Docs Shader Sans';
const face = new FontFace(
  FAMILY,
  'local("Arial Bold"), local("Helvetica Bold"), local("Liberation Sans Bold"), local("DejaVu Sans Bold")',
  { weight: '700' }
);
document.fonts.add(face);
await face.load();

const shader = createGlslShader({
  width: 640,
  height: 140,
  fragment: `
    uniform sampler2D name; // red: fill, green: outline, blue: glow
    uniform float reveal;
    uniform float glow;
    uniform vec3 accent;

    void main() {
      vec3 m = texture(name, uv).rgb;
      float shown = step(uv.x, reveal);
      vec4 colour = vec4(accent, 1.0) * min(1.0, m.b * 2.5 * glow); // the glow
      colour = mix(colour, vec4(0.0, 0.0, 0.0, 1.0), m.g); // the outline
      colour = mix(colour, vec4(1.0), m.r); // the fill
      fragColor = colour * shown;
    }`,
  uniforms: { reveal: 0, glow: 0, accent: '#ff4136' },
  textures: {
    name: {
      source: 'Ada Lovelace',
      texture: textMaskTexture({
        width: 640,
        height: 140,
        family: FAMILY,
        weight: 700,
        size: 64,
        x: 24,
        outline: 3,
        blur: 12,
      }),
    },
  },
});

export default function (stage: HTMLElement) {
  stage.prepend(shader.canvas);

  return timeline({ defaults: { ease: 'inOutCubic' } })
    .from(shader.canvas, { opacity: 0, duration: 300 })
    .to(shader, { reveal: 1, duration: 900 }, 0)
    .to(shader, { glow: 1, duration: 600 })
    .set(shader, { name: 'Grace Hopper' }, '+=400')
    .to(shader, { accent: '#6aa7ff', duration: 600 }, '<');
}
