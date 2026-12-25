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
  minItems?: number;
  maxItems?: number;
}

export type ObjectSchema = Pick<
  PropertySchema,
  'properties' | 'required' | 'default'
>;

/** For the walk over image-paths, which reads schemas of one type. */
export const asWalk = (prop: PropertySchema) => prop as WalkSchema;

/** A property's name for the user; "Row 3" for a row of a list. */
export const nameOf = (key: string | number, prop?: PropertySchema): string =>
  typeof key === 'number'
    ? `Row ${key + 1}`
    : (prop?.label ?? prop?.title ?? key);

/** An option of a choice, as the manifest labels it. */
export function labelOf(prop: PropertySchema, option: unknown): string {
  const labels = prop.gddOptions?.labels ?? {};
  const key = String(option);
  return (Object.hasOwn(labels, key) ? labels[key] : undefined) ?? key;
}

/** The schema of a list's rows; none for a tuple, or a list of anything. */
export const itemsOf = (prop?: PropertySchema): PropertySchema | undefined =>
  Array.isArray(prop?.items) ? undefined : prop?.items;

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
  | 'select'
  | 'boolean'
  | 'number'
  | 'color'
  | 'text'
  | 'object'
  | 'list'
  /** A choice of any of the options. */
  | 'multi'
  | 'json';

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
    case 'array': {
      if (Array.isArray(prop.items)) return { kind: 'json', why: 'A tuple' };
      const items = itemsOf(prop);
      if (!items) return { kind: 'json', why: 'A list of anything' };
      return {
        kind:
          gddType === 'select-multiple' && items.enum?.every(isScalar)
            ? 'multi'
            : 'list',
      };
    }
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
    case 'list':
      return Array.isArray(value) ? undefined : 'Not a list';
    case 'multi': {
      if (!Array.isArray(value)) return 'Not a list';
      const options = itemsOf(prop)?.enum ?? [];
      if (!value.every((v) => options.includes(v))) return 'Not all options';
      return new Set(value).size === value.length
        ? undefined
        : 'An option more than once';
    }
    case 'json':
      return undefined;
  }
}

/** The schema of the property or the row at `path`. */
export function schemaAt(
  schema: PropertySchema,
  path: Path
): PropertySchema | undefined {
  let at: PropertySchema | undefined = schema;
  for (const key of path) {
    at =
      typeof key === 'number'
        ? itemsOf(at)
        : (getAt(at?.properties, [key])?.value as PropertySchema | undefined);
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

export const rowsText = (count: number): string =>
  `${count} ${count === 1 ? 'row' : 'rows'}`;

/** How many rows a list may have: "1–20"; none when it may have any number. */
export function rangeText({ minItems = 0, maxItems }: PropertySchema) {
  if (maxItems === undefined) {
    return minItems > 0 ? `${minItems} or more` : undefined;
  }
  return minItems === maxItems
    ? `exactly ${maxItems}`
    : `${minItems}–${maxItems}`;
}
