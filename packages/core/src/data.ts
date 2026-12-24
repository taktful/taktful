import type { CustomActionDefinition } from '@taktful/schema';
import type { Static, TObject } from 'typebox';
import {
  allowsNull,
  check,
  convert,
  createDefault,
  fillDefaults,
  setOwn,
  type JsonSchema,
} from './check.ts';
import { UnsupportedError } from './protocol.ts';

export interface MergeResult<T> {
  data: T;
  /** One line per field that was ignored, for `statusMessage`. */
  problems: string[];
  /** The top-level keys applied, one reset by `null` included. */
  taken: string[];
  /**
   * The top-level keys refused or ignored: a value its schema refuses, or a
   * field the schema does not know. A vendor field (`v_`) it does not know is
   * in neither list, nor is a key set to `undefined`, which is absent.
   */
  refused: string[];
  /**
   * The whole patch was refused, and `data` is the data before. `taken` is
   * then empty, and `refused` has every key sent; a patch that is not an
   * object has none.
   */
  kept: boolean;
}

/**
 * The graphic's state: the schema defaults, then the `load()` data, then
 * each `updateAction()` data merged on top, field by field.
 *
 * - A field that is an object replaces the one before, whole: it is not
 *   merged with it. What it leaves out takes the schema's defaults, at
 *   every depth (see fillDefaults()).
 * - A field set to `null` goes back to its default (an optional field
 *   without one is cleared), unless its schema allows `null`: then `null` is
 *   the value. Only a hand-written schema can: OGraf's GDD schema gives
 *   each field one `type` and no union, so `type: ["string", "null"]` (which
 *   the GDD text describes for optional fields) and `Type.Union([…,
 *   Type.Null()])` fail validateManifest(), and the build refuses them.
 * - A field that does not match its schema, after converting what can be
 *   converted ("5" to 5, at every depth), keeps its previous value and is
 *   reported. On air, the last good value is better than nothing.
 * - Fields the schema does not know are ignored and reported, except vendor
 *   fields (`v_`), which are ignored silently.
 */
export class GraphicData<S extends TObject> {
  readonly #defaults: Static<S>;
  private readonly properties: Record<string, JsonSchema>;
  private readonly schema: JsonSchema;

  constructor(schema: S) {
    const json = schema as unknown as JsonSchema;
    this.schema = json;
    this.properties = json.properties ?? {};
    this.#defaults = createDefault(json) as Static<S>;
  }

  /**
   * The schema defaults, a new copy each time: a hook that changes an array
   * in its data must not change the defaults a later reset gives.
   */
  get defaults(): Static<S> {
    return structuredClone(this.#defaults);
  }

  merge(current: Static<S>, patch: unknown): MergeResult<Static<S>> {
    const problems: string[] = [];
    const taken: string[] = [];
    const refused: string[] = [];
    if (patch === undefined || patch === null) {
      return { data: current, problems, taken, refused, kept: false };
    }
    if (typeof patch !== 'object' || Array.isArray(patch)) {
      problems.push('data is not an object, ignored');
      return { data: current, problems, taken, refused, kept: true };
    }
    /** The keys sent, in order, for a patch refused whole. */
    const sent: string[] = [];
    const data: Record<string, unknown> = { ...current };
    for (const [key, raw] of Object.entries(patch)) {
      // Own properties only: "constructor" or "__proto__" is not a field.
      const schema = Object.hasOwn(this.properties, key)
        ? this.properties[key]
        : undefined;
      if (!schema) {
        if (key.startsWith('v_')) continue;
        problems.push(`${key}: unknown, ignored`);
        if (raw === undefined) continue;
        sent.push(key);
        refused.push(key);
        continue;
      }
      // Undefined is absent, as it is once the data is sent as JSON.
      if (raw === undefined) continue;
      sent.push(key);
      if (raw === null && !allowsNull(schema)) {
        const defaults = this.#defaults as Record<string, unknown>;
        const fallback = Object.hasOwn(defaults, key)
          ? structuredClone(defaults[key])
          : undefined;
        // An optional field without a default is cleared.
        if (fallback === undefined) delete data[key];
        else setOwn(data, key, fallback);
        taken.push(key);
        continue;
      }
      const kept = () =>
        JSON.stringify(Object.hasOwn(data, key) ? data[key] : undefined);
      // Copied as JSON, so the caller cannot change it later and the data is
      // what a renderer sending JSON would give: a value JSON cannot carry
      // (a BigInt, a cycle, a function as the field's value) is refused, and
      // one it changes (Infinity, a Date, a function under a key) is checked
      // as it arrives over JSON. Then what can be converted is ("5" to 5), at
      // every depth.
      let value: unknown;
      try {
        const text = JSON.stringify(raw);
        if (text === undefined) throw new TypeError('not JSON');
        value = convert(schema, JSON.parse(text));
      } catch {
        problems.push(`${key} is not JSON, kept ${kept()}`);
        refused.push(key);
        continue;
      }
      // A given object replaces the one before, with the defaults filled in
      // for what it leaves out, at every depth, the root object's default
      // first, as for a field left out. Declared defaults only: a value
      // createDefault() makes up for a required field is not one.
      const root = this.schema.default;
      fillDefaults(
        schema,
        value,
        typeof root === 'object' && root !== null && Object.hasOwn(root, key)
          ? [(root as Record<string, unknown>)[key]]
          : []
      );
      const problem = check(schema, value, key);
      if (problem) {
        problems.push(`${problem}, kept ${kept()}`);
        refused.push(key);
      } else {
        setOwn(data, key, value);
        taken.push(key);
      }
    }
    // The whole, too: an object schema may limit the fields together
    // (maxProperties, dependentRequired), which fields alone pass.
    const whole = check(this.schema, data, '', 'data');
    if (whole) {
      problems.push(`${whole}, kept the data before`);
      return { data: current, problems, taken: [], refused: sent, kept: true };
    }
    return { data: data as Static<S>, problems, taken, refused, kept: false };
  }
}

/**
 * The custom actions' payloads, checked against each action's schema with
 * its defaults filled in, at every depth, so the handler gets a complete, valid one.
 */
export class PayloadChecker {
  readonly #actions: readonly CustomActionDefinition[];

  constructor(actions: readonly CustomActionDefinition[]) {
    this.#actions = actions;
  }

  /**
   * Action `id`'s payload, checked and filled in. Throws an UnsupportedError
   * for an unknown action or an invalid payload.
   */
  check(id: string, payload: unknown): unknown {
    const action = this.#actions.find((a) => a.id === id);
    if (!action) throw new UnsupportedError(`No custom action "${String(id)}"`);
    if (!action.schema) return payload;
    // Missing (undefined or null) gets the defaults; anything else that is
    // not an object is refused rather than replaced.
    if (
      payload !== undefined &&
      payload !== null &&
      (typeof payload !== 'object' || Array.isArray(payload))
    ) {
      throw new UnsupportedError('payload must be an object');
    }
    const schema = action.schema as unknown as JsonSchema;
    const given = Object.entries(payload ?? {}).filter(
      // Undefined is absent, as it is once the payload is sent as JSON.
      ([, value]) => value !== undefined
    );
    const filled: Record<string, unknown> = {
      ...(createDefault(schema) as object),
      ...Object.fromEntries(given),
    };
    // Copied as JSON, as data is: what a renderer sending JSON would give,
    // and not changed by the caller while the action waits. Then converted
    // as data is ("5" to 5, at every depth), since GUIs send strings.
    let copy: unknown;
    try {
      copy = convert(schema, JSON.parse(JSON.stringify(filled)));
    } catch {
      throw new UnsupportedError('payload is not JSON');
    }
    // And inside its fields, as for data.
    fillDefaults(schema, copy);
    const problem = check(schema, copy, 'payload');
    if (problem) throw new UnsupportedError(problem);
    return copy;
  }
}
