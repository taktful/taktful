import {
  createDefault,
  fillDefaults,
  type JsonSchema,
} from '@taktful/core/check';
import { asObject, wasSent, type Mark, type SentState } from './marks.ts';
import { getAt, type Draft, type Path, type Renumber } from './model.ts';
import type { Problem } from './problems.ts';
import type { ObjectSchema, PropertySchema } from './schema.ts';

/** How a list of objects is shown. */
export type Layout = 'table' | 'cards';

/**
 * `typing`: more may follow at once. `structure`: a change made in one go (a
 * box, a menu, a button). `view`: no edit, only what is shown (a JSON view, a
 * folded object); it may hold a field back, or let go of it.
 */
export type ChangeKind = 'typing' | 'structure' | 'view';

/**
 * What a form is for: a graphic's data, which an update may have a part of, a
 * custom action's payload, which the graphic fills in, or the schedule of
 * non-real time, which it gets as it is.
 */
export type FormKind = 'data' | 'payload' | 'schedule';

/** What the parts of a form share. */
export interface FormContext {
  draft: Draft;
  schema: ObjectSchema;
  kind: FormKind;
  /** What tells a row of a list from the others while its card is closed. */
  rowText(prop: PropertySchema, value: unknown): string;
  state(): SentState | undefined;
  /** How a top-level field with this value stands against the graphic. */
  markOf(key: string, value: unknown): Mark | undefined;
  /** An id no other element of the page has. */
  id(): string;
  /**
   * The row of the property at `path`. It is built with a path of its own,
   * which renumber() changes: read it when it is needed, and keep no copy.
   */
  field(path: Path, prop: PropertySchema, required: boolean): HTMLElement;
  /** The element field() made for `path`. */
  element(path: Path): HTMLElement | undefined;
  /** Whether the list at `path` is shown as a table, when it is set. */
  isTable(path: Path): boolean;
  /** Shows the list at `path`, and those in its place in other rows, so. */
  showAs(path: Path, layout: Layout): void;
  /** Runs now and after each change; for as long as the row at `path` lasts. */
  onRefresh(path: Path, refresh: () => void): void;
  /** Builds the row at `path` again; focus stays, or goes to `part` in it. */
  rebuild(path: Path, part?: string): void;
  /** The rows of the list at `path` have other places now; their paths follow. */
  renumber(path: Path, to: Renumber): void;
  /** Puts the focus on `part` of the row at `path`, else on its control. */
  focus(path: Path, part?: string): void;
  /**
   * Makes a change that the status line then offers to undo, until the next
   * one: "Row 3 removed. Undo".
   */
  undoable(message: string, act: () => void): void;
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

/**
 * Where the row is that the property at `path` is a cell of: the length of
 * the row's path. None for one that is not in a table, or is its row.
 */
export function rowOfCell(ctx: FormContext, path: Path): number | undefined {
  const at = path.findLastIndex((key) => typeof key === 'number');
  return at >= 0 && at < path.length - 1 && ctx.isTable(path.slice(0, at))
    ? at + 1
    : undefined;
}

/** A field of the data itself, which an update may leave out or set to null. */
export const isDataField = (ctx: FormContext, path: Path): boolean =>
  ctx.kind === 'data' && path.length === 1;

/**
 * The default the graphic fills in for the property at `path` when it is
 * left out. None for a field of the data it has been sent: it keeps that.
 */
export function filledDefault(ctx: FormContext, path: Path): unknown {
  // The graphic fills in nothing in the rows of a list.
  if (path.some((key) => typeof key === 'number')) return undefined;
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
