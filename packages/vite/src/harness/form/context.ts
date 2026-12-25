import {
  createDefault,
  fillDefaults,
  type JsonSchema,
} from '@taktful/core/check';
import { asObject, wasSent, type Mark, type SentState } from './marks.ts';
import { getAt, type Draft, type Path } from './model.ts';
import type { Problem } from './problems.ts';
import type { ObjectSchema, PropertySchema } from './schema.ts';

/**
 * `typing`: more may follow at once. `structure`: a change made in one go (a
 * box, a menu, a button). `view`: no edit, only what is shown (a JSON view, a
 * folded object); it may hold a field back, or let go of it.
 */
export type ChangeKind = 'typing' | 'structure' | 'view';

/** What the parts of a form share. */
export interface FormContext {
  draft: Draft;
  schema: ObjectSchema;
  kind: 'data' | 'payload';
  state(): SentState | undefined;
  /** How a top-level field with this value stands against the graphic. */
  markOf(key: string, value: unknown): Mark | undefined;
  /** An id no other element of the page has. */
  id(): string;
  /** The row of the property at `path`. */
  field(path: Path, prop: PropertySchema, required: boolean): HTMLElement;
  /** Runs now and after each change; for as long as the row at `path` lasts. */
  onRefresh(path: Path, refresh: () => void): void;
  /** Builds the row at `path` again; focus stays, or goes to `part` in it. */
  rebuild(path: Path, part?: string): void;
  /** The draft or what is beside it changed, and the page shows it. */
  edited(path: Path, kind: ChangeKind): void;
  /**
   * What the graphic will find wrong that the row at `path` is to show: at
   * its value, or in it where no row is nearer.
   */
  problemsAt(path: Path): Problem[];
  /** How many the rows below `path` show. */
  problemsUnder(path: Path): number;
  /** Tells the user, in the form's status line. */
  say(message: string): void;
}

/** A change its row has to be built again for. */
export function changed(ctx: FormContext, path: Path, part?: string): void {
  ctx.rebuild(path, part);
  ctx.edited(path, 'structure');
}

/** A field of the data itself, which an update may leave out or set to null. */
export const isDataField = (ctx: FormContext, path: Path): boolean =>
  ctx.kind === 'data' && path.length === 1;

/**
 * The default the graphic fills in for the property at `path` when it is
 * left out. None for a field of the data it has been sent: it keeps that.
 */
export function filledDefault(ctx: FormContext, path: Path): unknown {
  const top = String(path[0]);
  const schema = ctx.schema as JsonSchema;
  if (path.length === 1) {
    const state = ctx.state();
    if (state && wasSent(state, top)) return undefined;
    return getAt(createDefault(schema), path)?.value;
  }
  const prop = getAt(schema.properties, [top])?.value as JsonSchema | undefined;
  if (!prop) return undefined;
  const link = getAt(asObject(schema.default), [top]);
  const value = structuredClone(ctx.draft.get([top])?.value);
  fillDefaults(prop, value, link ? [link.value] : []);
  return getAt(value, path.slice(1))?.value;
}
