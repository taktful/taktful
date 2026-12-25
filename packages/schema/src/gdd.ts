import Type, {
  type TArray,
  type TBoolean,
  type TInteger,
  type TNumber,
  type TObject,
  type TProperties,
  type TSchema,
  type TString,
  type TUnsafe,
} from 'typebox';

/**
 * Builders for the GDD types of the OGraf spec
 * (v1/specification/json-schemas/gdd/README.md). Each returns a TypeBox
 * schema, so the data type is inferred, and the JSON it serialises to is
 * what goes into the manifest.
 */

/** Fields every GDD property may carry. */
export interface GddCommon<T> {
  /** Short label for the property in a GUI. Also written as `title`. */
  label?: string;
  /** Defaults to `label`. */
  title?: string;
  description?: string;
  /** Lower comes first in a GUI. */
  order?: number;
  /** Leave the value out of display names built from the data. */
  hidden?: boolean;
  default?: T;
  /**
   * Values that show what the field takes (JSON Schema's `examples`). A GUI
   * may offer them to fill the field from; taktful's dev server does. Unlike
   * `default`, none is the field's value unless someone picks it. The build
   * refuses an example the field's own schema refuses. On the graphic's own
   * schema they are examples of the whole data.
   */
  examples?: T[];
}

export interface GddStringOptions extends GddCommon<string> {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

export interface GddFileOptions extends GddCommon<string> {
  /** File extensions the GUI offers, without the dot. */
  extensions?: string[];
}

export interface GddNumberOptions extends GddCommon<number> {
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
}

type SelectValue = string | number;

export interface GddSelectOptions<V extends SelectValue> extends GddCommon<V> {
  /** GUI label per value. Values without one are shown as they are. */
  labels?: Partial<Record<V, string>>;
}

export interface GddSelectMultipleOptions<
  V extends SelectValue,
> extends GddCommon<V[]> {
  labels?: Partial<Record<V, string>>;
  minItems?: number;
  maxItems?: number;
}

/** The spec requires lowercase hex for colours. */
const RRGGBB = '^#[0-9a-f]{6}$';
const RRGGBBAA = '^#[0-9a-f]{8}$';

/** JSON type of the enum values: a select has one `type`, never a union. */
function selectType(values: readonly SelectValue[]) {
  if (values.length === 0) throw new Error('gdd.select: no values');
  if (values.every((v) => typeof v === 'string')) return 'string';
  if (values.every((v) => typeof v === 'number')) {
    // GDD keys the labels of a number select by the value, as digits (and
    // a point): no negative numbers, no exponents.
    const bad = values.find((v) => !/^[0-9]+(\.[0-9]+)?$/.test(String(v)));
    if (bad !== undefined) {
      throw new Error(
        `gdd.select: ${bad} cannot be a value; GDD labels allow only digits and a point`
      );
    }
    return values.every(Number.isInteger) ? 'integer' : 'number';
  }
  throw new Error('gdd.select: values must be all strings or all numbers');
}

/**
 * The options with `title` set from `label`. GDD names the field `label`;
 * DevTool's form, like JSON Schema tools generally, reads `title`.
 */
function titled<T extends { label?: string; title?: string }>(options: T): T {
  return options.label !== undefined && options.title === undefined
    ? { ...options, title: options.label }
    : options;
}

/** GDD requires `labels`; values without a given label label themselves. */
function selectLabels<V extends SelectValue>(
  values: readonly V[],
  labels: Partial<Record<V, string>> = {}
): Record<string, string> {
  return Object.fromEntries(
    values.map((v) => [
      String(v),
      (Object.hasOwn(labels, String(v)) ? labels[v] : undefined) ?? String(v),
    ])
  );
}

export interface GddListOptions<T> extends GddCommon<T[]> {
  minItems?: number;
  maxItems?: number;
}

/**
 * Limits on one field inside an alternative of `anyOf`: the keywords
 * taktful's data check applies to a value.
 */
export interface GddFieldLimits {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minProperties?: number;
  maxProperties?: number;
  const?: unknown;
  enum?: readonly unknown[];
}

/**
 * One alternative of an object's `anyOf`, over the object's own fields. OGraf
 * checks an `anyOf` against JSON Schema only (GDD's rules reach the nodes
 * under `properties` and `items`, not these), so an alternative needs no
 * `type`; this is the part of JSON Schema taktful's data check applies to an
 * object.
 */
export interface GddObjectAlternative<P extends TProperties> {
  /** Fields that must be present. */
  required?: readonly (keyof P & string)[];
  /** Limits a field must meet in this alternative, when present. */
  properties?: { [K in keyof P & string]?: GddFieldLimits };
  minProperties?: number;
  maxProperties?: number;
  dependentRequired?: {
    [K in keyof P & string]?: readonly (keyof P & string)[];
  };
}

export interface GddObjectOptions<
  P extends TProperties,
> extends GddCommon<unknown> {
  /**
   * At least one of these must hold, as JSON Schema's `anyOf`: "at least one
   * of", such as one of two text fields filled in. A form sends an empty text
   * field as `''`, which is present, so give such a field `minLength: 1` in
   * its alternative: `[{ required: ['a'], properties: { a: { minLength: 1 } }
   * }, { required: ['b'], properties: { b: { minLength: 1 } } }]`.
   */
  anyOf?: readonly [GddObjectAlternative<P>, ...GddObjectAlternative<P>[]];
}

export const gdd = {
  singleLine(options: GddStringOptions = {}): TString {
    return Type.String({ ...titled(options), gddType: 'single-line' });
  },

  multiLine(options: GddStringOptions = {}): TString {
    return Type.String({ ...titled(options), gddType: 'multi-line' });
  },

  filePath({ extensions, ...options }: GddFileOptions = {}): TString {
    return Type.String({
      ...titled(options),
      gddType: 'file-path',
      ...(extensions && { gddOptions: { extensions } }),
    });
  },

  imagePath({ extensions, ...options }: GddFileOptions = {}): TString {
    return Type.String({
      ...titled(options),
      gddType: 'file-path/image-path',
      ...(extensions && { gddOptions: { extensions } }),
    });
  },

  select<const V extends SelectValue>(
    values: readonly V[],
    { labels, ...options }: GddSelectOptions<V> = {}
  ): TUnsafe<V> {
    return Type.Unsafe<V>({
      ...titled(options),
      type: selectType(values),
      enum: [...values],
      gddType: 'select',
      gddOptions: { labels: selectLabels(values, labels) },
    });
  },

  selectMultiple<const V extends SelectValue>(
    values: readonly V[],
    { labels, ...options }: GddSelectMultipleOptions<V> = {}
  ): TUnsafe<V[]> {
    return Type.Unsafe<V[]>({
      ...titled(options),
      type: 'array',
      items: { type: selectType(values), enum: [...values] },
      gddType: 'select-multiple',
      gddOptions: { labels: selectLabels(values, labels) },
    });
  },

  colorRRGGBB(options: GddCommon<string> = {}): TString {
    return Type.String({
      ...titled(options),
      pattern: RRGGBB,
      gddType: 'color-rrggbb',
    });
  },

  colorRRGGBBAA(options: GddCommon<string> = {}): TString {
    return Type.String({
      ...titled(options),
      pattern: RRGGBBAA,
      gddType: 'color-rrggbbaa',
    });
  },

  /** A share stored as a fraction: 25 % is 0.25. */
  percentage(options: GddNumberOptions = {}): TNumber {
    return Type.Number({ ...titled(options), gddType: 'percentage' });
  },

  durationMs(options: GddNumberOptions = {}): TInteger {
    return Type.Integer({ ...titled(options), gddType: 'duration-ms' });
  },

  // The basic types, so a manifest needs nothing but gdd.

  /** A plain string, when single-line or multi-line says too much. */
  string(options: GddStringOptions = {}): TString {
    return Type.String({ ...titled(options) });
  },

  integer(options: GddNumberOptions = {}): TInteger {
    return Type.Integer({ ...titled(options) });
  },

  number(options: GddNumberOptions = {}): TNumber {
    return Type.Number({ ...titled(options) });
  },

  boolean(options: GddCommon<boolean> = {}): TBoolean {
    return Type.Boolean({ ...titled(options) });
  },

  /**
   * An array of `item`s. GDD gives the items one `type`: a union, such as
   * one with `Type.Null()`, fails the manifest check, so an item can't be
   * nullable.
   */
  list<T extends TSchema>(
    item: T,
    options: GddListOptions<unknown> = {}
  ): TArray<T> {
    return Type.Array(item, { ...titled(options) });
  },

  /**
   * An object of fields: the data schema of a graphic, a custom action's
   * payload, or an item of a list. Every field is required, unless wrapped
   * in `Type.Optional()`; give each a default. GDD has no nullable field: a
   * field of `type: [X, 'null']` or a `Type.Union([…, Type.Null()])` fails
   * the manifest check. For "none", use `Type.Optional()`, a boolean beside
   * the field, or an empty value.
   */
  object<P extends TProperties>(
    properties: P,
    options: GddObjectOptions<NoInfer<P>> = {}
  ): TObject<P> {
    return Type.Object(properties, { ...titled(options) });
  },
};
