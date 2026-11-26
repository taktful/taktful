// @vitest-environment node
import { expect, test } from 'vitest';

// §6.21: ./shader imports in Node with no DOM, and parseGlslUniforms and
// parseWgslUniforms run there
// (a manifest build reads a shader's @control annotations).

test('./shader imports with no DOM, and parseGlslUniforms and parseWgslUniforms run', async () => {
  expect(typeof document).toBe('undefined');
  const { parseGlslUniforms, parseWgslUniforms } =
    await import('../src/shader.ts');
  expect(
    parseGlslUniforms('uniform float glow; // @control 0..1 =0.6 Glow\n')
  ).toEqual([
    {
      name: 'glow',
      type: 'float',
      control: { min: 0, max: 1, default: 0.6, label: 'Glow' },
    },
  ]);
  expect(
    parseWgslUniforms(
      'struct Uniforms {\n  glow: f32, // @control 0..1 =0.6 Glow\n}\n'
    )
  ).toEqual([
    {
      name: 'glow',
      type: 'f32',
      control: { min: 0, max: 1, default: 0.6, label: 'Glow' },
    },
  ]);
});
