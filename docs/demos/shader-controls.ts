import { createGlslShader, parseGlslUniforms } from '@taktful/tempo/shader';
import type { DemoContext, Live } from '../src/harness.ts';

const FRAGMENT = `
  uniform float radius;   // @control 0.05..0.5 =0.3 Radius
  uniform float softness; // @control 0..0.3 =0.05 Softness
  uniform vec3 tint;

  void main() {
    vec2 d = (uv - 0.5) * resolution / resolution.y;
    float disc = 1.0 - smoothstep(radius, radius + softness, length(d));
    fragColor = vec4(tint, 1.0) * disc;
  }`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const declared = parseGlslUniforms(FRAGMENT);
  for (const u of declared) log(JSON.stringify(u));

  // A value for every declared uniform: a control's default, or our own.
  const uniforms: Record<string, number | string> = { tint: '#ffb000' };
  for (const u of declared) if (u.control) uniforms[u.name] = u.control.default;
  const shader = createGlslShader({
    width: 320,
    height: 160,
    fragment: FRAGMENT,
    uniforms,
  });
  stage.append(shader.canvas, document.createElement('br'));

  // A slider per @control, as a graphic makes a data field per control.
  for (const { name, control } of declared) {
    if (!control) continue;
    const input = Object.assign(document.createElement('input'), {
      type: 'range',
      min: String(control.min),
      max: String(control.max),
      step: 'any',
      value: String(control.default),
    });
    input.addEventListener('input', () =>
      shader.set({ [name]: Number(input.value) })
    );
    const label = Object.assign(document.createElement('label'), {
      className: 'label',
    });
    label.append(control.label ?? name, ' ', input);
    stage.append(label);
  }

  return { dispose: () => shader.dispose() };
}
