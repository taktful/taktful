import { gdd } from 'taktful/schema';
import { parseGlslUniforms } from 'taktful/shader';

type NumberField = ReturnType<typeof gdd.number>;

/**
 * A data field for each `float` uniform a shader annotates with
 * `// @control min..max =default Label`: a number in that range, keyed by
 * the uniform's name, ordered from `order`. `names` lists them again, so
 * the data type knows them: a name the shader does not annotate, or an
 * annotation not listed, is an error when the manifest is built.
 */
export function controlFields<const N extends string>(
  source: string,
  names: readonly N[],
  order = 100
): Record<N, NumberField> {
  const fields: Record<string, NumberField> = {};
  for (const u of parseGlslUniforms(source)) {
    if (!u.control) continue;
    if (u.type !== 'float') {
      throw new Error(`@control on ${u.name}: only float uniforms are fields`);
    }
    if (!names.includes(u.name as N)) {
      throw new Error(`@control on ${u.name}: not listed in controlFields()`);
    }
    fields[u.name] = gdd.number({
      label: u.control.label ?? u.name,
      minimum: u.control.min,
      maximum: u.control.max,
      default: u.control.default,
      order: order + Object.keys(fields).length,
    });
  }
  for (const name of names) {
    if (!fields[name]) {
      throw new Error(`controlFields(): the shader does not annotate ${name}`);
    }
  }
  return fields as Record<N, NumberField>;
}
