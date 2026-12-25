import type { WalkSchema } from '../image-paths.ts';
import { getAt, isRecord, type Path } from './model.ts';

/** The parts of a GDD property schema the form reads. */
export interface PropertySchema {
  type?: string | string[];
  gddType?: string;
  gddOptions?: { labels?: Record<string, string> };
  enum?: unknown[];
  label?: string;
  title?: string;
  description?: string;
  order?: number;
  hidden?: boolean;
  maxLength?: number;
  default?: unknown;
  examples?: unknown[];
  properties?: Record<string, PropertySchema>;
  required?: string[];
  items?: PropertySchema | PropertySchema[];
}

export type ObjectSchema = Pick<
  PropertySchema,
  'properties' | 'required' | 'default'
>;

/** For the walk over image-paths, which reads schemas of one type. */
export const asWalk = (prop: PropertySchema) => prop as WalkSchema;

export const nameOf = (key: string | number, prop?: PropertySchema): string =>
  prop?.label ?? prop?.title ?? String(key);

/**
 * An object's properties as the form lists them: by `order`, those without
 * one after, in the schema's order; the hidden ones last.
 */
export function ordered(schema: ObjectSchema): [string, PropertySchema][] {
  const order = (prop: PropertySchema) =>
    prop.order ?? Number.POSITIVE_INFINITY;
  return Object.entries(schema.properties ?? {}).sort(([, a], [, b]) =>
    Boolean(a.hidden) !== Boolean(b.hidden)
      ? Number(Boolean(a.hidden)) - Number(Boolean(b.hidden))
      : // Two without an order: Infinity - Infinity is NaN, which sorts as 0.
        order(a) - order(b)
  );
}

export type Kind =
  'select' | 'boolean' | 'number' | 'color' | 'text' | 'object' | 'json';

const isScalar = (value: unknown) =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean';

/** The control for a schema; for JSON also why there is no better one. */
export function kindOf(prop: PropertySchema): { kind: Kind; why?: string } {
  const { type, gddType } = prop;
  if (Array.isArray(type)) return { kind: 'json', why: 'More than one type' };
  if (prop.enum?.every((v) => v === null || isScalar(v))) {
    return { kind: 'select' };
  }
  switch (type) {
    case 'boolean':
      return { kind: 'boolean' };
    case 'number':
    case 'integer':
      return { kind: 'number' };
    case 'string':
      return {
        kind: gddType?.startsWith('color-rrggbb') ? 'color' : 'text',
      };
    case 'object':
      return Object.keys(prop.properties ?? {}).length > 0
        ? { kind: 'object' }
        : { kind: 'json', why: 'An object with no fields declared' };
    case 'array':
      return {
        kind: 'json',
        why: Array.isArray(prop.items) ? 'A tuple' : 'A list',
      };
    case undefined:
      return { kind: 'json', why: 'No type declared' };
    default:
      return { kind: 'json', why: `Type ${type}` };
  }
}

/** Why a value cannot be shown in its control; nothing when it can. */
export function misfit(prop: PropertySchema, value: unknown) {
  switch (kindOf(prop).kind) {
    case 'select':
      return isScalar(value) || prop.enum?.includes(value)
        ? undefined
        : 'Not one value';
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'Not true or false';
    case 'number':
      return typeof value === 'number' ? undefined : 'Not a number';
    case 'color':
    case 'text':
      return typeof value === 'string' ? undefined : 'Not a text';
    case 'object':
      return isRecord(value) ? undefined : 'Not an object';
    case 'json':
      return undefined;
  }
}

/** The schema of the property at `path`. */
export function schemaAt(
  schema: PropertySchema,
  path: Path
): PropertySchema | undefined {
  let at: PropertySchema | undefined = schema;
  for (const key of path) {
    at = getAt(at?.properties, [key])?.value as PropertySchema | undefined;
  }
  return at;
}

const NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i;

/** A number as it is typed; "-", "1." and "1e" are not one yet. */
export function parseNumber(
  text: string,
  integer: boolean
): { value: number } | { error: string } {
  const value = NUMBER.test(text.trim()) ? Number(text) : Number.NaN;
  if (!Number.isFinite(value)) return { error: 'not a number' };
  if (integer && !Number.isInteger(value)) {
    return { error: 'not a whole number' };
  }
  return { value };
}
