import type {
  GraphicsManifest,
  GraphicsManifestActionDuration,
  VendorSpecific,
} from 'ograf';
import type { Static, TObject } from 'typebox';

export const MANIFEST_SCHEMA_URL =
  'https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json';

export interface Resolution {
  width: number;
  height: number;
}

export interface CustomActionDefinition {
  id: string;
  name: string;
  description?: string;
  /** Schema of the payload, or `null` when the action takes none. */
  schema?: TObject | null;
}

type Actions = readonly CustomActionDefinition[];

type RenderRequirements = NonNullable<GraphicsManifest['renderRequirements']>;
/** A thumbnail in the manifest: an image file and its size in pixels. */
export type Thumbnail = NonNullable<GraphicsManifest['thumbnails']>[number];
type Author = NonNullable<GraphicsManifest['author']>;

export interface GraphicDefinition<
  S extends TObject,
  A extends Actions = [],
  N extends boolean = boolean,
> {
  /**
   * Unique id; any characters but "/". The output's file name is made from
   * it (see outputName() in @taktful/vite); the manifest keeps it as is.
   */
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: Author;
  /** The data of `load()` and `updateAction()`. */
  schema: S;
  /**
   * Steps the graphic pauses at, see the spec's step model. 0: plays once and
   * takes itself out; 1 (default): in, then out on stop; -1: unknown.
   */
  stepCount?: number;
  supportsRealTime?: boolean;
  /**
   * Kept as a literal type, so `OgrafGraphic<typeof descriptor>` can require
   * `goToTime` and `setActionsSchedule` exactly when it is true.
   */
  supportsNonRealTime?: N;
  /**
   * Actions particular to the graphic. Their ids and payload schemas type the
   * handlers the graphic must provide, see ActionHandlers.
   */
  customActions?: A;
  /** Written by hand, in ms; the browser tests check them. */
  actionDurations?: GraphicsManifestActionDuration[];
  /**
   * Size the graphic is laid out at, scaled to the renderer's. Also the ideal
   * resolution in `renderRequirements` unless those are given.
   */
  resolution?: Resolution;
  renderRequirements?: RenderRequirements;
  /** Vendor fields, copied into the manifest. Keys must start with `v_`. */
  vendor?: { [key: VendorSpecific]: unknown };
}

/** A definition with its defaults filled in. */
export interface GraphicDescriptor<
  S extends TObject = TObject,
  A extends Actions = Actions,
  N extends boolean = boolean,
> extends GraphicDefinition<S, A, N> {
  stepCount: number;
  supportsRealTime: boolean;
  supportsNonRealTime: N;
  customActions: A;
  resolution: Resolution;
}

/** The data of a graphic, from its schema. */
export type DataOf<D extends GraphicDescriptor> = Static<D['schema']>;

/** The payload of a custom action, from its schema; undefined without one. */
export type PayloadOf<A extends CustomActionDefinition> =
  A['schema'] extends TObject ? Static<A['schema']> : undefined;

/** The ids of a graphic's custom actions. */
export type ActionIds<D extends GraphicDescriptor> =
  D['customActions'][number]['id'];

/** The custom action of a graphic with the id `K`. */
export type ActionOf<D extends GraphicDescriptor, K extends string> = Extract<
  D['customActions'][number],
  { id: K }
>;

/**
 * One handler per custom action, keyed by id, each given the action's
 * payload, typed and checked against its schema, and the graphic's data.
 * `R` is what a handler returns: an animation, or undefined for none.
 *
 * Mapped over the ids rather than over the actions with key remapping: the
 * two are the same type, but TypeScript infers handlers written inline in a
 * generic call only through this form.
 */
export type ActionHandlers<D extends GraphicDescriptor, R> = {
  [K in ActionIds<D>]: (
    payload: PayloadOf<ActionOf<D, K>>,
    data: DataOf<D>
  ) => R | undefined;
};

export const DEFAULT_RESOLUTION: Resolution = { width: 1920, height: 1080 };

/**
 * What is wrong with a graphic id, or `undefined` when nothing is. Shared
 * with the Vite plugin, which also meets descriptors not made by
 * defineGraphic().
 */
export function idProblem(id: string): string | undefined {
  if (!id) return 'an empty id';
  // The spec's Manifest Model, not its JSON Schema, which takes any string.
  // The Server API puts the id in a path, /graphics/{graphicId}, where a "/"
  // splits it, and an encoded one (%2F) is refused or decoded by many
  // servers before they route.
  if (id.includes('/')) {
    return `id "${id}" contains "/"; the OGraf spec says an id "can consist of any unicode character, except "/" (forward slash)", and the Server API addresses a graphic at /graphics/{graphicId}`;
  }
  return undefined;
}

/**
 * Describe a graphic once, for both the code and the manifest. Keep the
 * module that calls this free of DOM code: the build imports it in Node.
 */
export function defineGraphic<
  S extends TObject,
  const A extends Actions = [],
  const N extends boolean = false,
>(definition: GraphicDefinition<S, A, N>): GraphicDescriptor<S, A, N> {
  const problem = idProblem(definition.id);
  if (problem) throw new Error(`defineGraphic: ${problem}`);
  if (
    definition.supportsRealTime === false &&
    !definition.supportsNonRealTime
  ) {
    throw new Error(
      `defineGraphic: "${definition.id}" supports neither real-time nor non-real-time`
    );
  }
  const { stepCount } = definition;
  if (
    stepCount !== undefined &&
    !(Number.isInteger(stepCount) && stepCount >= -1)
  ) {
    throw new Error(
      `defineGraphic: "${definition.id}" has stepCount ${stepCount}; it is an integer, -1 or more`
    );
  }
  const ids = new Set<string>();
  for (const action of definition.customActions ?? []) {
    if (ids.has(action.id)) {
      throw new Error(
        `defineGraphic: "${definition.id}" has two custom actions "${action.id}"`
      );
    }
    ids.add(action.id);
  }
  // At most one duration per action (per custom action), for a declared one.
  const durations = new Set<string>();
  for (const entry of definition.actionDurations ?? []) {
    const id = 'customActionId' in entry ? entry.customActionId : undefined;
    if (id !== undefined && !ids.has(id)) {
      throw new Error(
        `defineGraphic: "${definition.id}" has a duration for custom action "${id}", which it does not declare`
      );
    }
    const key = id === undefined ? entry.type : `${entry.type}:${id}`;
    if (durations.has(key)) {
      throw new Error(
        `defineGraphic: "${definition.id}" has two durations for ${id === undefined ? entry.type : `custom action "${id}"`}`
      );
    }
    durations.add(key);
  }
  for (const key of Object.keys(definition.vendor ?? {})) {
    if (!key.startsWith('v_')) {
      throw new Error(`defineGraphic: vendor field "${key}" lacks "v_"`);
    }
  }
  return {
    ...definition,
    stepCount: definition.stepCount ?? 1,
    supportsRealTime: definition.supportsRealTime ?? true,
    supportsNonRealTime: definition.supportsNonRealTime ?? (false as N),
    customActions: definition.customActions ?? ([] as unknown as A),
    resolution: definition.resolution ?? DEFAULT_RESOLUTION,
  };
}

type ManifestSchema = NonNullable<GraphicsManifest['schema']>;

/** Plain JSON of a TypeBox schema, without any bookkeeping it carries. */
const json = (schema: TObject): ManifestSchema =>
  JSON.parse(JSON.stringify(schema)) as ManifestSchema;

/**
 * A JavaScript module whose default export is the descriptor as plain JSON,
 * for a built graphic that needs neither TypeBox nor the schema helpers.
 * Parsed at run time rather than written as an object literal, in which a
 * `"__proto__"` key would set the prototype instead of naming a field.
 */
export function descriptorModule(descriptor: GraphicDescriptor): string {
  const text = JSON.stringify(JSON.stringify(descriptor));
  return `export default JSON.parse(${text});\n`;
}

/**
 * The `.ograf.json` content for a graphic whose module is at `main`, and
 * whose thumbnails are `thumbnails`, all relative to the manifest.
 */
export function toManifest(
  descriptor: GraphicDescriptor,
  { main, thumbnails = [] }: { main: string; thumbnails?: Thumbnail[] }
): GraphicsManifest {
  const { width, height } = descriptor.resolution;
  const manifest: GraphicsManifest = {
    $schema: MANIFEST_SCHEMA_URL,
    id: descriptor.id,
    ...(descriptor.version !== undefined && { version: descriptor.version }),
    name: descriptor.name,
    ...(descriptor.description !== undefined && {
      description: descriptor.description,
    }),
    ...(descriptor.author && { author: descriptor.author }),
    main,
    supportsRealTime: descriptor.supportsRealTime,
    supportsNonRealTime: descriptor.supportsNonRealTime,
    stepCount: descriptor.stepCount,
    schema: json(descriptor.schema),
    renderRequirements: descriptor.renderRequirements ?? [
      { resolution: { width: { ideal: width }, height: { ideal: height } } },
    ],
  };
  if (descriptor.customActions.length > 0) {
    manifest.customActions = descriptor.customActions.map((action) => ({
      id: action.id,
      name: action.name,
      ...(action.description !== undefined && {
        description: action.description,
      }),
      schema: action.schema ? json(action.schema) : null,
    }));
  }
  if (descriptor.actionDurations) {
    manifest.actionDurations = descriptor.actionDurations;
  }
  if (thumbnails.length > 0) manifest.thumbnails = thumbnails;
  return { ...manifest, ...descriptor.vendor };
}
