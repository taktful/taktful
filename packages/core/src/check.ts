/**
 * A small checker for the part of JSON Schema that GDD allows (types, enum,
 * string, number and array limits, nested objects), so graphics need not ship
 * a general validator. Interpreted, so it works under a Content Security
 * Policy that forbids `eval`.
 */

export interface JsonSchema {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  minProperties?: number;
  maxProperties?: number;
  dependentRequired?: Record<string, string[]>;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
}

const typeOf = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : Number.isInteger(value)
        ? 'integer'
        : typeof value;

const matchesType = (value: unknown, type: string): boolean => {
  const actual = typeOf(value);
  return actual === type || (type === 'number' && actual === 'integer');
};

const show = (value: unknown) => JSON.stringify(value);

/** JSON with object keys sorted, so equal values compare equal. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : item
  );

const isObject = (value: unknown): value is object =>
  value !== null && typeof value === 'object';

/**
 * canonical() of a schema's own object or array entry (in `const` or
 * `enum`), made once: a schema does not change after it is loaded.
 */
const canonicalForms = new WeakMap<object, string>();
const canonicalOf = (entry: object): string => {
  let form = canonicalForms.get(entry);
  if (form === undefined) {
    form = canonical(entry);
    canonicalForms.set(entry, form);
  }
  return form;
};

/**
 * Whether `value` is one of `entries` as JSON values: objects with the same
 * members are equal, whatever the order of their keys. A primitive is
 * compared with SameValueZero (0 and -0 are equal; NaN never gets here), so
 * Infinity is not null, as matchesType says.
 */
const isOneOf = (entries: readonly unknown[], value: unknown): boolean => {
  if (!isObject(value)) return entries.includes(value);
  const form = canonical(value);
  return entries.some(
    (entry) => isObject(entry) && canonicalOf(entry) === form
  );
};

/** Keywords that change nothing a check decides. */
const annotations = new Set(['title', 'description', '$comment']);

/**
 * The fields an alternative requires, when requiring them is all it does
 * (besides annotations); undefined otherwise.
 */
const requiredOnly = (alternative: JsonSchema): string[] | undefined => {
  const { required } = alternative;
  if (!Array.isArray(required) || required.length === 0) return undefined;
  for (const key of Object.keys(alternative)) {
    if (key !== 'required' && !annotations.has(key)) return undefined;
  }
  return required;
};

/** Words as a list: "a", "a and b", "a, b and c" (or with "or"). */
const listOf = (words: string[], last: 'and' | 'or', comma = false) =>
  words.length < 2
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')}${comma ? ',' : ''} ${last} ${words.at(-1)}`;

/**
 * The alternatives as fields, when every alternative only requires fields:
 * "name or title", "a or both b and c" (or with "and": "a and both b and
 * c"); undefined otherwise. A group of several fields before the last ends
 * at a comma, so each group's end is plain: "both a and b, or c".
 */
const fieldsOf = (
  alternatives: JsonSchema[],
  last: 'and' | 'or'
): string | undefined => {
  const groups = alternatives.map(requiredOnly);
  if (!groups.every((group): group is string[] => !!group)) return undefined;
  const words = groups.map((group) =>
    group.length === 1
      ? group[0]!
      : `${group.length === 2 ? 'both' : 'all of'} ${listOf(group, 'and')}`
  );
  if (groups.slice(0, -1).some((group) => group.length > 1)) {
    return words.join(`, ${last} `);
  }
  const comma = words.length > 2 && groups.at(-1)!.length > 1;
  return listOf(words, last, comma);
};

/**
 * Why a value matches none of `alternatives`, given each alternative's
 * problem with it. When every alternative only requires fields: the
 * fields, as "needs name or title" for an `anyOf` and "needs exactly one
 * of name or title" for a `oneOf`. (Such an alternative matches any value
 * that is not an object, so the value is one.) Otherwise the problems, in
 * order: what an alternative asks besides its fields can be anything.
 */
const noneOf = (
  alternatives: JsonSchema[],
  reasons: string[],
  at: string,
  exactlyOne: boolean
): string => {
  const fields = fieldsOf(alternatives, 'or');
  if (fields) {
    // "Exactly one of" a single alternative is that alternative.
    const one = exactlyOne && alternatives.length > 1;
    return `${at} needs ${one ? 'exactly one of ' : ''}${fields}`;
  }
  return `${at} matches none of the alternatives (${reasons.join('; ')})`;
};

/**
 * Each alternative's problem with `value`, or undefined once one has none.
 * The message is made from these, so no alternative is checked twice.
 */
const problemsWith = (
  alternatives: JsonSchema[],
  value: unknown,
  path: string,
  root: string
): string[] | undefined => {
  const reasons: string[] = [];
  for (const alternative of alternatives) {
    const reason = check(alternative, value, path, root);
    if (!reason) return undefined;
    reasons.push(reason);
  }
  return reasons;
};

/**
 * The first reason `value` does not match `schema`, or undefined. `path`
 * is where `value` is, put before the names of the fields in it; `root`
 * names `value` itself when `path` is empty.
 */
export function check(
  schema: JsonSchema,
  value: unknown,
  path = '',
  root = 'value'
): string | undefined {
  const at = path || root;
  if (schema.anyOf) {
    const reasons = problemsWith(schema.anyOf, value, path, root);
    if (reasons) return noneOf(schema.anyOf, reasons, at, false);
  }
  if (schema.oneOf) {
    const reasons: string[] = [];
    const matched: JsonSchema[] = [];
    for (const alternative of schema.oneOf) {
      const reason = check(alternative, value, path, root);
      if (reason) reasons.push(reason);
      else matched.push(alternative);
    }
    if (matched.length === 0) return noneOf(schema.oneOf, reasons, at, true);
    if (matched.length > 1) {
      // Fields name the alternatives only for an object: any other value
      // matches every alternative that only requires fields.
      const fields =
        typeOf(value) === 'object' ? fieldsOf(schema.oneOf, 'or') : undefined;
      if (!fields) return `${at} matches more than one of the alternatives`;
      // The fields of the alternatives it matches, each once.
      const has = [...new Set(matched.flatMap((m) => m.required!))];
      return `${at} needs exactly one of ${fields}; it has ${listOf(has, 'and')}`;
    }
  }
  // A number, but not one: NaN fails every comparison, so limits pass it.
  if (typeof value === 'number' && Number.isNaN(value)) {
    return `${at} must be a number`;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      return `${at} must be ${types.join(' or ')}`;
    }
  }
  if (schema.const !== undefined && !isOneOf([schema.const], value)) {
    return `${at} must be ${show(schema.const)}`;
  }
  if (schema.enum && !isOneOf(schema.enum, value)) {
    return `${at} must be one of ${schema.enum.map(show).join(', ')}`;
  }

  if (typeof value === 'string') {
    // JSON Schema counts code points, not UTF-16 units.
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) {
      return `${at} must be at least ${schema.minLength} characters`;
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      return `${at} must be at most ${schema.maxLength} characters`;
    }
    if (schema.pattern !== undefined) {
      let pattern: RegExp;
      try {
        pattern = new RegExp(schema.pattern, 'u');
      } catch {
        return `${at} has a schema with an invalid pattern ${schema.pattern}`;
      }
      if (!pattern.test(value)) return `${at} must match ${schema.pattern}`;
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      return `${at} must be >= ${schema.minimum}`;
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      return `${at} must be <= ${schema.maximum}`;
    }
    if (
      schema.exclusiveMinimum !== undefined &&
      value <= schema.exclusiveMinimum
    ) {
      return `${at} must be > ${schema.exclusiveMinimum}`;
    }
    if (
      schema.exclusiveMaximum !== undefined &&
      value >= schema.exclusiveMaximum
    ) {
      return `${at} must be < ${schema.exclusiveMaximum}`;
    }
    if (schema.multipleOf !== undefined) {
      const ratio = value / schema.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
        return `${at} must be a multiple of ${schema.multipleOf}`;
      }
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return `${at} must have at least ${schema.minItems} items`;
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return `${at} must have at most ${schema.maxItems} items`;
    }
    if (schema.uniqueItems) {
      const seen = new Set(value.map(canonical));
      if (seen.size !== value.length) return `${at} must have unique items`;
    }
    if (schema.items) {
      for (const [i, item] of value.entries()) {
        const problem = check(schema.items, item, `${path}[${i}]`);
        if (problem) return problem;
      }
    }
  }

  if (typeOf(value) === 'object') {
    const object = value as Record<string, unknown>;
    const field = (key: string) => (path ? `${path}.${key}` : key);
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(object, key)) return `${field(key)} is required`;
    }
    const count = Object.keys(object).length;
    if (schema.minProperties !== undefined && count < schema.minProperties) {
      return `${at} must have at least ${schema.minProperties} properties`;
    }
    if (schema.maxProperties !== undefined && count > schema.maxProperties) {
      return `${at} must have at most ${schema.maxProperties} properties`;
    }
    for (const [key, needs] of Object.entries(schema.dependentRequired ?? {})) {
      if (!Object.hasOwn(object, key)) continue;
      const missing = needs.find((need) => !Object.hasOwn(object, need));
      if (missing !== undefined) {
        return `${field(missing)} is required with ${field(key)}`;
      }
    }
    for (const [key, item] of Object.entries(object)) {
      // Own properties only: "constructor" is not a field.
      const sub =
        schema.properties && Object.hasOwn(schema.properties, key)
          ? schema.properties[key]
          : undefined;
      const name = path ? `${path}.${key}` : key;
      if (sub) {
        const problem = check(sub, item, name);
        if (problem) return problem;
      } else if (schema.additionalProperties === false) {
        return `${name} is not allowed`;
      } else if (typeof schema.additionalProperties === 'object') {
        const problem = check(schema.additionalProperties, item, name);
        if (problem) return problem;
      }
    }
  }
  return undefined;
}

/**
 * Whether `null` is a value `schema` allows. In a graphic's data, a
 * top-level `null` for a field that does not allow it resets the field.
 */
export const allowsNull = (schema: JsonSchema): boolean =>
  schema.type === 'null' ||
  schema.const === null ||
  (Array.isArray(schema.type) && schema.type.includes('null')) ||
  (schema.enum?.includes(null) ?? false) ||
  [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].some(allowsNull);

const firstType = (schema: JsonSchema) =>
  Array.isArray(schema.type) ? schema.type[0] : schema.type;

/** Keywords whose value is a schema, an array of them, or a map of them. */
const subschemas = {
  one: [
    'items',
    'additionalItems',
    'additionalProperties',
    'contains',
    'not',
    'if',
    'then',
    'else',
    'propertyNames',
    'unevaluatedItems',
    'unevaluatedProperties',
  ],
  list: ['items', 'prefixItems', 'anyOf', 'oneOf', 'allOf'],
  map: [
    'properties',
    'patternProperties',
    'dependentSchemas',
    '$defs',
    'definitions',
  ],
};

/**
 * What `visit` returns for every schema in `schema`, itself included, each
 * with where it is. Walks schema positions only: a field named `default`
 * is a schema, a GDD label under a key named `pattern` is not.
 */
function walkSchemas(
  schema: unknown,
  at: string,
  visit: (node: Record<string, unknown>, at: string) => string[]
): string[] {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return [];
  }
  const node = schema as Record<string, unknown>;
  const found = visit(node, at);
  const object = (value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  for (const key of subschemas.one) {
    if (object(node[key])) {
      found.push(...walkSchemas(node[key], `${at}.${key}`, visit));
    }
  }
  for (const key of subschemas.list) {
    const value = node[key];
    if (Array.isArray(value)) {
      value.forEach((item, i) =>
        found.push(...walkSchemas(item, `${at}.${key}[${i}]`, visit))
      );
    }
  }
  for (const key of subschemas.map) {
    const value = node[key];
    if (object(value)) {
      for (const [name, item] of Object.entries(value as object)) {
        found.push(...walkSchemas(item, `${at}.${key}.${name}`, visit));
      }
    }
  }
  return found;
}

/**
 * Patterns in `schema` that do not compile as check() does (with the `u`
 * flag, as Ajv), each with where it is. check() reports such a pattern only
 * when a value reaches it, which may be on air; a build can refuse it up
 * front.
 */
export const invalidPatterns = (schema: unknown, at = 'schema'): string[] =>
  walkSchemas(schema, at, (node, at) => {
    if (typeof node.pattern !== 'string') return [];
    try {
      new RegExp(node.pattern, 'u');
      return [];
    } catch {
      return [`${at}.pattern ${node.pattern} is not a valid pattern`];
    }
  });

/**
 * Examples in `schema` (JSON Schema's `examples`, which a GUI may offer to
 * fill a field from) that their own schema refuses, each with where it is
 * and why. check() never sees them otherwise: they are not values.
 */
export const invalidExamples = (schema: unknown, at = 'schema'): string[] =>
  walkSchemas(schema, at, (node, at) => {
    if (!Array.isArray(node.examples)) return [];
    return node.examples.flatMap((example: unknown, i) => {
      const problem = check(
        node as JsonSchema,
        example,
        `${at}.examples[${i}]`
      );
      return problem ? [problem] : [];
    });
  });

/**
 * Validation keywords check() does not apply. A value they refuse passes
 * here, though a server validating with Ajv refuses it.
 */
const IGNORED = [
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'minContains',
  'maxContains',
  'prefixItems',
  'additionalItems',
  'unevaluatedItems',
  'unevaluatedProperties',
  'propertyNames',
  'patternProperties',
  'dependentSchemas',
  'dependencies',
  '$ref',
  '$dynamicRef',
];

/**
 * Keywords in `schema` that check() ignores, each with where it is, so a
 * build can warn about them. An `items` that is a list (the draft-7 tuple)
 * counts too: check() reads `items` as one schema.
 */
export const ignoredKeywords = (schema: unknown, at = 'schema'): string[] =>
  walkSchemas(schema, at, (node, at) => {
    const found = IGNORED.filter((key) => Object.hasOwn(node, key)).map(
      (key) => `${at}.${key}`
    );
    if (Array.isArray(node.items)) found.push(`${at}.items (a list)`);
    return found;
  });

/**
 * A value for `schema` made of its defaults: an object gets every property
 * with a default and every required one, missing values filled with the
 * empty value of their type. An object with a default gets the same: what
 * its default leaves out takes the defaults inside it (fillDefaults(), the
 * enclosing default first), and a required property none of them gives
 * the empty value of its type, at every depth.
 */
export function createDefault(schema: JsonSchema): unknown {
  // An object's default, with the defaults of what it leaves out, as a
  // given object gets them (fillDefaults()); then what is still missing and
  // required is made up as it is without that default, so a default of {}
  // gives what no default gives.
  if (schema.default !== undefined) {
    return fillRequired(
      schema,
      fillDefaults(schema, structuredClone(schema.default))
    );
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum[0];
  switch (firstType(schema)) {
    case 'string':
      return '';
    case 'number':
    case 'integer':
      return schema.minimum ?? 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'null':
      return null;
    case 'object': {
      const required = new Set(schema.required ?? []);
      // Built from entries: a field named "__proto__" is a field.
      return Object.fromEntries(
        Object.entries(schema.properties ?? {})
          .filter(
            ([key, sub]) => sub.default !== undefined || required.has(key)
          )
          .map(([key, sub]) => [key, createDefault(sub)])
      );
    }
    default:
      return undefined;
  }
}

/**
 * Fill in the defaults inside a given object. `outers` are the defaults this
 * object is part of, outermost first (the root object's default for a
 * field, then each enclosing object's); the object's own `default` comes
 * after them. A property the object lacks takes its value in the first of
 * those that has it, filled in by the rest; else the property's own
 * `default`; a required object property with none of them is made of its
 * own properties' defaults. A property the object has that is an object is
 * filled in the same way, by every one of those that has it, at every depth.
 * So a field given in part gets the defaults a field left out gets
 * (createDefault()), but not the value createDefault() makes for a required
 * field no default gives.
 * A given value is never replaced, null included; any other property without
 * a default stays missing, so a required one is still refused. Arrays are
 * left as they are, their items too, as are the branches of anyOf and oneOf,
 * so a union's nested defaults are lost. Changes `value`, which must be the
 * caller's own copy, and returns it.
 */
export function fillDefaults(
  schema: JsonSchema,
  value: unknown,
  outers: readonly unknown[] = []
): unknown {
  if (
    !schema.properties ||
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return value;
  }
  const object = value as Record<string, unknown>;
  const required = new Set(schema.required ?? []);
  const chain = [...outers, schema.default].flatMap((d) => {
    const o = plainObject(d);
    return o ? [o] : [];
  });
  for (const [key, sub] of Object.entries(schema.properties)) {
    const links = chain.flatMap((o) => (Object.hasOwn(o, key) ? [o[key]] : []));
    if (Object.hasOwn(object, key)) fillDefaults(sub, object[key], links);
    else if (links.length > 0) {
      const [first, ...rest] = links;
      setOwn(object, key, fillDefaults(sub, structuredClone(first), rest));
    } else if (sub.default !== undefined) {
      setOwn(object, key, fillDefaults(sub, structuredClone(sub.default)));
    } else if (required.has(key) && sub.properties) {
      setOwn(object, key, fillDefaults(sub, {}));
    }
  }
  return value;
}

/**
 * Give each required property `value` lacks createDefault()'s value for it,
 * inside every object `value` has, at every depth, for createDefault():
 * fillDefaults() has already given what the defaults give, so what is
 * missing has none. Arrays are left as they are. Changes `value` and
 * returns it.
 */
function fillRequired(schema: JsonSchema, value: unknown): unknown {
  const object = plainObject(value);
  if (!object || !schema.properties) return value;
  const required = new Set(schema.required ?? []);
  for (const [key, sub] of Object.entries(schema.properties)) {
    if (Object.hasOwn(object, key)) fillRequired(sub, object[key]);
    else if (required.has(key)) setOwn(object, key, createDefault(sub));
  }
  return value;
}

/** `value` if it is a plain object (not null, not an array). */
function plainObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Set `object[key]` as an own data property, so a field named "__proto__"
 * is a field rather than the object's prototype.
 */
export function setOwn(
  object: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * Loosen what a GUI tends to send: numbers and booleans as strings, by the
 * same rules at every depth: in an object's properties (and in its
 * `additionalProperties` when that is a schema) and in a list's items.
 * Anything else is returned as it is. For a JSON value: `value` is not
 * changed, and an object or list with something converted inside it comes
 * back as a plain copy, made only where something changed.
 */
export function convert(schema: JsonSchema, value: unknown): unknown {
  const type = firstType(schema);
  if (typeof value === 'string' && value.trim() !== '') {
    if (type === 'number' || type === 'integer') {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    if (type === 'boolean' && (value === 'true' || value === 'false')) {
      return value === 'true';
    }
  }
  if (Array.isArray(value)) {
    const items = plainObject(schema.items) as JsonSchema | undefined;
    if (!items) return value;
    const converted = value.map((item) => convert(items, item));
    return converted.some((item, i) => item !== value[i]) ? converted : value;
  }
  const object = plainObject(value);
  if (!object) return value;
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(object)) {
    // Own properties only, as check() reads them.
    const sub =
      schema.properties && Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : (plainObject(schema.additionalProperties) as JsonSchema | undefined);
    if (!sub) continue;
    const converted = convert(sub, item);
    if (converted === item) continue;
    // Spread copies a field named "__proto__" as a field.
    copy ??= { ...object };
    setOwn(copy, key, converted);
  }
  return copy ?? value;
}
