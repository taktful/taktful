/** The parts of a schema the walk over image-paths reads. */
export interface WalkSchema {
  type?: string;
  gddType?: string;
  properties?: Record<string, WalkSchema>;
  items?: WalkSchema | WalkSchema[];
}

const IMAGE_PATH = 'file-path/image-path';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The schema an array's items have; none for a tuple. */
const itemSchema = (schema: WalkSchema) =>
  schema.items && !Array.isArray(schema.items) ? schema.items : undefined;

/**
 * Whether a schema is a GDD image-path or holds one: in an object's
 * properties or an array's items, at any depth.
 */
export function hasImagePath(schema: WalkSchema): boolean {
  if (schema.gddType === IMAGE_PATH) return true;
  const items = itemSchema(schema);
  return (
    Object.values(schema.properties ?? {}).some(hasImagePath) ||
    (items !== undefined && hasImagePath(items))
  );
}

/**
 * The value with every image-path the schema has in it set to `url`: the
 * value itself if it is one, in an object's properties, in each item of an
 * array. An object that holds one and is missing (or null) is made, with
 * only its image-paths; an array is not, nor is an item added to one. The
 * value is copied, not changed.
 */
export function fillImagePaths(
  schema: WalkSchema,
  value: unknown,
  url: string
): unknown {
  if (schema.gddType === IMAGE_PATH) return url;
  if (schema.properties) {
    if (value !== undefined && value !== null && !isRecord(value)) {
      return value;
    }
    const out: Record<string, unknown> = { ...value };
    for (const [key, property] of Object.entries(schema.properties)) {
      if (!hasImagePath(property)) continue;
      const current = Object.hasOwn(out, key) ? out[key] : undefined;
      const filled = fillImagePaths(property, current, url);
      // Object.defineProperty: a property named "__proto__" is a property.
      if (filled !== undefined) {
        Object.defineProperty(out, key, {
          value: filled,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return out;
  }
  const items = itemSchema(schema);
  if (items && Array.isArray(value)) {
    return value.map((item) => fillImagePaths(items, item, url));
  }
  return value;
}
