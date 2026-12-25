import { GraphicData } from '@taktful/core';
import {
  allowsNull,
  check,
  convert,
  createDefault,
  fillDefaults,
  type JsonSchema,
} from '@taktful/core/check';
import type { FormKind } from './context.ts';
import { asObject } from './marks.ts';
import { getAt, isRecord, jsonEqual, type Path } from './model.ts';
import type { ObjectSchema } from './schema.ts';

/**
 * What the graphic will find wrong with the form's data, and where. Core says
 * only the first reason per field, in one line; the form shows each problem at
 * its field. Nothing here changes the values it is given.
 */

type Data = Record<string, unknown>;

export interface Problem {
  /** Where it is. For a key that is missing, where that would be. */
  path: Path;
  /** What is wrong with the value there: "must be >= 0". */
  message: string;
}

/**
 * Names the value checked in check()'s reasons, to take out again. Not a word
 * a field may have as its name.
 */
const SELF = '\u0000';

function reasonFor(schema: JsonSchema, value: unknown): string | undefined {
  return check(schema, value, '', SELF)
    ?.replace(`${SELF} `, '')
    .replaceAll(SELF, 'it');
}

const subOf = (schema: JsonSchema, key: string) =>
  getAt(schema.properties, [key])?.value as JsonSchema | undefined;

/** The schema of an array's item, or of an object's key, also one not declared. */
function childOf(
  schema: JsonSchema,
  key: string | number
): JsonSchema | undefined {
  const { items, additionalProperties: extra } = schema;
  // Core does not check a tuple's items.
  if (typeof key === 'number') return Array.isArray(items) ? undefined : items;
  return subOf(schema, key) ?? (typeof extra === 'object' ? extra : undefined);
}

/**
 * `schema` without what walk() checks at a child: the children's own schemas,
 * and a required key that has one. Extra keys it forbids stay with it.
 */
function withoutChildren(schema: JsonSchema): JsonSchema {
  const own: JsonSchema = { ...schema };
  delete own.items;
  own.required = schema.required?.filter((key) => !subOf(schema, key));
  own.properties = Object.fromEntries(
    Object.keys(schema.properties ?? {}).map((key) => [key, {}])
  );
  if (own.additionalProperties !== false) delete own.additionalProperties;
  return own;
}

/** Every problem of the value at `path`: at most one of its own, then those below. */
function walk(schema: JsonSchema, value: unknown, path: Path): Problem[] {
  const message = reasonFor(withoutChildren(schema), value);
  const own = message === undefined ? [] : [{ path, message }];
  // Its children are not what the schema describes.
  if (check({ type: schema.type }, value)) return own;
  return [...own, ...walkChildren(schema, value, path)];
}

function walkChildren(
  schema: JsonSchema,
  value: unknown,
  path: Path
): Problem[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => {
      const sub = childOf(schema, i);
      return sub ? walk(sub, item, [...path, i]) : [];
    });
  }
  if (!isRecord(value)) return [];
  const missing = (schema.required ?? []).filter(
    (key) => subOf(schema, key) && !Object.hasOwn(value, key)
  );
  return [
    ...Object.entries(value).flatMap(([key, item]) => {
      const sub = childOf(schema, key);
      return sub ? walk(sub, item, [...path, key]) : [];
    }),
    ...missing.map((key) => ({
      path: [...path, key],
      message: 'is required',
    })),
  ];
}

/** As it is once sent as JSON: without the keys set to undefined. */
const copy = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** A field of the data as GraphicData.merge() checks it. */
function preparedField(schema: JsonSchema, key: string, value: unknown) {
  const sub = subOf(schema, key)!;
  const prepared = convert(sub, copy(value));
  const link = getAt(asObject(schema.default), [key]);
  fillDefaults(sub, prepared, link ? [link.value] : []);
  return prepared;
}

/** A payload as PayloadChecker.check() checks it. */
function preparedPayload(schema: JsonSchema, draft: Data): unknown {
  const prepared = convert(
    schema,
    copy({ ...asObject(createDefault(schema)), ...asObject(copy(draft)) })
  );
  fillDefaults(schema, prepared);
  return prepared;
}

/**
 * The default the schema declares for the value at `path`, as fillDefaults()
 * takes it from the objects around it and its own; not one createDefault()
 * makes up for a required field.
 */
function declaredDefault(
  schema: JsonSchema,
  path: Path
): { value: unknown } | undefined {
  const found: unknown[] = [];
  let at: JsonSchema | undefined = schema;
  for (const [i, key] of path.entries()) {
    const outer = getAt(at?.default, path.slice(i));
    if (outer) found.push(outer.value);
    at = at && childOf(at, key);
  }
  if (at?.default !== undefined) found.push(at.default);
  if (found.length === 0) return undefined;
  const [first, ...rest] = found;
  return { value: at ? fillDefaults(at, copy(first), rest) : first };
}

/**
 * The problems of the form's fields, each at its path. What the fields break
 * together is wholeOf()'s.
 *
 * In data a field left out is none, as an update leaves the graphic what it
 * has, nor is a null that resets one. A payload is checked with its defaults,
 * a schedule as it is.
 *
 * `start`: the values the form began with, to tell a value made up for a
 * required field from the same one put there by an edit. `wasEdited`: whether
 * the user has changed what is at a path; then no default is the cause of it,
 * also when it is the same again.
 */
export function problemsOf(
  schema: ObjectSchema,
  draft: Data,
  {
    kind,
    start,
    wasEdited = () => false,
  }: {
    kind: FormKind;
    start?: Data;
    wasEdited?: (path: Path) => boolean;
  }
): Problem[] {
  const json = schema as JsonSchema;
  const given = copy(draft);
  if (kind === 'schedule') return walkChildren(json, given, []);
  const defaults = createDefault(json);
  /** Says so of a default that breaks its own schema, not of an edit. */
  const blame = (problem: Problem, prepared: unknown): Problem => {
    const { path, message } = problem;
    const now = getAt(prepared, path);
    if (!now) return problem;
    const isAt = (other: { value: unknown } | undefined) =>
      other !== undefined && jsonEqual(now.value, other.value);
    const isDefault =
      !getAt(given, path) ||
      ((isAt(declaredDefault(json, path)) ||
        (isAt(getAt(start, path)) && isAt(getAt(defaults, path)))) &&
        !wasEdited(path));
    return isDefault
      ? { path, message: `${message} (the default is the cause)` }
      : problem;
  };

  if (kind === 'payload') {
    const prepared = preparedPayload(json, draft);
    return walkChildren(json, prepared, []).map((p) => blame(p, prepared));
  }
  return Object.entries(draft).flatMap(([key, value]) => {
    const sub = subOf(json, key);
    if (!sub) {
      return key.startsWith('v_')
        ? []
        : [{ path: [key], message: 'unknown, ignored' }];
    }
    // Undefined is absent, as in merge(). createDefault() gives it to a
    // required field without a type.
    if (value === undefined || (value === null && !allowsNull(sub))) return [];
    const prepared = preparedField(json, key, value);
    const inData = Object.fromEntries([[key, prepared]]);
    return walk(sub, prepared, [key]).map((p) => blame(p, inData));
  });
}

export interface Whole {
  refused: boolean;
  /** Core's reason. */
  message?: string;
}

/**
 * Whether the graphic will refuse all of `send`, for what its schema asks of
 * the fields together. An update is merged into what the graphic holds;
 * without that it can't be told. In non-real time it is a load: into the
 * defaults, over the data stored.
 */
export function wholeOf(
  schema: ObjectSchema,
  send: Data,
  {
    kind,
    mode,
    held,
    data,
  }: {
    kind: FormKind;
    mode: 'realtime' | 'non-realtime';
    held?: Data;
    data?: Data;
  }
): Whole {
  // Its schema has nothing to ask of the fields together.
  if (kind === 'schedule') return { refused: false };
  if (kind === 'payload') {
    const json = schema as JsonSchema;
    const prepared = preparedPayload(json, send);
    const message = reasonFor(withoutChildren(json), prepared);
    return { refused: message !== undefined, message };
  }
  const graphic = new GraphicData(schema as never);
  const isLoad = mode === 'non-realtime';
  const before = isLoad ? (graphic.defaults as Data) : held;
  if (!before) return { refused: false };
  const { kept, problems } = graphic.merge(
    before as never,
    isLoad ? { ...data, ...send } : send
  );
  if (!kept) return { refused: false };
  return {
    refused: true,
    message: problems.at(-1)?.replace(/, kept the data before$/, ''),
  };
}

/** A problem in one line, its path from the field at `from` on: "[1].goals must be >= 0". */
export function problemText({ path, message }: Problem, from: Path = []) {
  const at = path
    .slice(from.length)
    .map((key) => (typeof key === 'number' ? `[${key}]` : `.${key}`))
    .join('')
    .replace(/^\./, '');
  return at ? `${at} ${message}` : message;
}

export const countText = (count: number): string =>
  `${count} ${count === 1 ? 'problem' : 'problems'}`;
