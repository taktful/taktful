import { setOwn } from '@taktful/core/check';

/**
 * The form's data without the page: one JSON value, the draft, edited by
 * path. What a control shows and the draft cannot hold, text that is not a
 * value yet, is kept beside it.
 */

export type Path = readonly (string | number)[];

/** What the form keeps for a page reload. */
export interface FormRecord {
  value: Record<string, unknown>;
  /** Text that is not a value yet, by pathKey(). */
  pending: Record<string, string>;
  /** The pathKey() of each such text that was pasted in a table. */
  pasted: string[];
  /** Open JSON views, by pathKey(), with the text Cancel compares to. */
  views: Record<string, JsonView>;
  /** The pathKey() of each node opened that is closed by default. */
  open: string[];
  /** And of each one closed that is open by default. */
  closed: string[];
  /** And of each value the user has changed, also back to what it was. */
  edited: string[];
}

export interface JsonView {
  text: string;
  /** The text when it was opened, or last applied. */
  opened: string;
}

export const freshRecord = (value: Record<string, unknown>): FormRecord => ({
  value,
  pending: {},
  pasted: [],
  views: {},
  open: [],
  closed: [],
  edited: [],
});

const isPathKey = (key: string): boolean => {
  const path = parseJson(key)?.value;
  return (
    Array.isArray(path) &&
    path.every((k) => typeof k === 'string' || typeof k === 'number')
  );
};

/** A record as it was stored; none when it is not one. */
export function asRecord(stored: unknown): FormRecord | undefined {
  if (!isRecord(stored) || !isRecord(stored.value)) return undefined;
  const entries = (part: unknown) =>
    Object.entries(isRecord(part) ? part : {}).filter(([k]) => isPathKey(k));
  const keys = (part: unknown) =>
    (Array.isArray(part) ? part : []).filter(
      (key): key is string => typeof key === 'string' && isPathKey(key)
    );
  return {
    value: stored.value,
    pending: Object.fromEntries(
      entries(stored.pending).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    ),
    pasted: keys(stored.pasted),
    views: Object.fromEntries(
      entries(stored.views).filter(
        (entry): entry is [string, JsonView] =>
          isRecord(entry[1]) &&
          typeof entry[1].text === 'string' &&
          typeof entry[1].opened === 'string'
      )
    ),
    open: keys(stored.open),
    closed: keys(stored.closed),
    edited: keys(stored.edited),
  };
}

export const pathKey = (path: Path): string => JSON.stringify(path);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether two JSON values are equal, the order of an object's keys apart. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => jsonEqual(item, b[i]))
    );
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]))
  );
}

export const jsonText = (value: unknown): string =>
  JSON.stringify(value, null, 2) ?? '';

/** The value of a JSON text; none when it does not parse. */
export function parseJson(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

/** The value at `path`; none when a key on the way is not there. */
export function getAt(
  root: unknown,
  path: Path
): { value: unknown } | undefined {
  let value = root;
  for (const key of path) {
    if (typeof value !== 'object' || value === null) return undefined;
    // Own properties only: "constructor" is not in every object.
    if (!Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string | number, unknown>)[key];
  }
  return { value };
}

/**
 * A copy of `root` with `value` at `path`, sharing what is not on the way. An
 * object that is missing on the way is made. A key already there keeps its
 * place; a new one goes last.
 */
export function setAt(root: unknown, path: Path, value: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return value;
  const child = setAt(getAt(root, [key])?.value, rest, value);
  if (Array.isArray(root) && typeof key === 'number') {
    const list = [...(root as unknown[])];
    list[key] = child;
    return list;
  }
  // Spread copies a key named "__proto__" as a key.
  const object = isRecord(root) ? { ...root } : {};
  setOwn(object, String(key), child);
  return object;
}

/**
 * Where a value at `path` that becomes `next` is another: the innermost
 * places, in objects and in lists with as many rows.
 */
function changedPaths(now: unknown, next: unknown, path: Path): Path[] {
  if (jsonEqual(now, next)) return [];
  const isList = Array.isArray(now) && Array.isArray(next);
  if (isList ? now.length !== next.length : !(isRecord(now) && isRecord(next)))
    return [path];
  const keys: (string | number)[] = isList
    ? [...now.keys()]
    : [...new Set([now, next].flatMap((o) => Object.keys(o as object)))];
  return keys.flatMap((key) => {
    const [a, b] = [getAt(now, [key]), getAt(next, [key])];
    const at = [...path, key];
    return a && b ? changedPaths(a.value, b.value, at) : [at];
  });
}

/** A copy of `root` without the key at `path`. */
export function removeAt(root: unknown, path: Path): unknown {
  const key = path.at(-1);
  const parent = getAt(root, path.slice(0, -1))?.value;
  if (key === undefined || !getAt(parent, [key])) return root;
  const next = Array.isArray(parent)
    ? parent.filter((_, i) => i !== key)
    : Object.fromEntries(
        Object.entries(parent as object).filter(([k]) => k !== key)
      );
  return setAt(root, path.slice(0, -1), next);
}

/** Where each row of a list goes; nowhere for one that is taken out. */
export type Renumber = (index: number) => number | undefined;

export const rowInserted =
  (at: number): Renumber =>
  (i) =>
    i < at ? i : i + 1;

export const rowRemoved =
  (at: number): Renumber =>
  (i) =>
    i === at ? undefined : i < at ? i : i - 1;

export const rowMoved =
  (from: number, to: number): Renumber =>
  (i) => {
    if (i === from) return to;
    if (from < i && i <= to) return i - 1;
    return to <= i && i < from ? i + 1 : i;
  };

/** A place in the draft. Its id stays when its path changes. */
interface Place {
  id: number;
  parent?: Place;
  key?: string | number;
  children: Map<string | number, Place>;
}

/**
 * The draft, and what is kept beside it by the id of the place it is at: the
 * pending text, the open JSON views and the open nodes. A record has them by
 * path.
 */
export class Draft {
  #value: Record<string, unknown> = {};
  #ids = 0;
  #root: Place = { id: 0, children: new Map() };
  #places = new Map<number, Place>();
  #pending = new Map<number, string>();
  /** The places whose pending text was pasted in a table. */
  #pasted = new Map<number, true>();
  #views = new Map<number, JsonView>();
  /** Whether a node is open, where that is not as it is by default. */
  #open = new Map<number, boolean>();
  /** The places with a value the user has changed. */
  #edited = new Map<number, true>();

  constructor(record: FormRecord) {
    this.write(record);
  }

  /** The data, never changed in place: an edit makes a new one. */
  get value(): Record<string, unknown> {
    return this.#value;
  }

  write(record: FormRecord): void {
    this.#value = record.value;
    this.#root = { id: 0, children: new Map() };
    this.#places = new Map([[0, this.#root]]);
    this.#pending.clear();
    this.#pasted.clear();
    this.#views.clear();
    this.#open.clear();
    this.#edited.clear();
    for (const key of record.edited) this.#markEdited(JSON.parse(key) as Path);
    for (const [key, text] of Object.entries(record.pending)) {
      this.#pending.set(this.#place(JSON.parse(key) as Path).id, text);
    }
    for (const key of record.pasted) {
      this.#pasted.set(this.#place(JSON.parse(key) as Path).id, true);
    }
    for (const [key, view] of Object.entries(record.views)) {
      this.#views.set(this.#place(JSON.parse(key) as Path).id, { ...view });
    }
    for (const [keys, open] of [
      [record.open, true],
      [record.closed, false],
    ] as const) {
      for (const key of keys) {
        this.#open.set(this.#place(JSON.parse(key) as Path).id, open);
      }
    }
  }

  record(): FormRecord {
    const byPath = <T>(map: Map<number, T>) =>
      Object.fromEntries(
        [...map].map(([id, item]) => [pathKey(this.#pathOf(id)), item])
      );
    const keysOf = (open: boolean) =>
      [...this.#open]
        .filter(([, is]) => is === open)
        .map(([id]) => pathKey(this.#pathOf(id)));
    return {
      value: this.#value,
      pending: byPath(this.#pending),
      pasted: this.#under(this.#pasted, []).map(pathKey),
      // Copies: editView() changes a view in place.
      views: byPath(
        new Map([...this.#views].map(([id, view]) => [id, { ...view }]))
      ),
      open: keysOf(true),
      closed: keysOf(false),
      edited: this.#under(this.#edited, []).map(pathKey),
    };
  }

  get(path: Path): { value: unknown } | undefined {
    return getAt(this.#value, path);
  }

  has(path: Path): boolean {
    return this.get(path) !== undefined;
  }

  /** Puts a value at `path`; what was beside the draft there and below goes. */
  set(path: Path, value: unknown): void {
    this.#forget(path);
    const now = this.get(path);
    // A single value put there again is an edit too; of others, what differs.
    const isWhole = !now || typeof value !== 'object' || value === null;
    const edited = isWhole ? [path] : changedPaths(now.value, value, path);
    for (const at of edited) this.#markEdited(at);
    if (now && Object.is(now.value, value)) return;
    this.#value = setAt(this.#value, path, value) as Record<string, unknown>;
  }

  /** Takes the key at `path` out, with what was beside the draft there. */
  unset(path: Path): void {
    this.#forget(path);
    this.#markEdited(path);
    this.#value = removeAt(this.#value, path) as Record<string, unknown>;
  }

  /** The rows of the list at `path`; none when there is no list. */
  rows(path: Path): readonly unknown[] {
    const value = this.get(path)?.value;
    return Array.isArray(value) ? value : [];
  }

  /**
   * Puts a row in the list at `path`, which is made when it is not set. What
   * is beside the draft at the other rows goes with them, here and below.
   */
  insertRow(path: Path, index: number, value: unknown): void {
    const rows = this.rows(path);
    this.#setRows(path, rowInserted(index), [
      ...rows.slice(0, index),
      value,
      ...rows.slice(index),
    ]);
  }

  removeRow(path: Path, index: number): void {
    const rows = this.rows(path).filter((_, i) => i !== index);
    this.#setRows(path, rowRemoved(index), rows);
  }

  moveRow(path: Path, from: number, to: number): void {
    const rows = this.rows(path).filter((_, i) => i !== from);
    rows.splice(to, 0, this.rows(path)[from]);
    this.#setRows(path, rowMoved(from, to), rows);
  }

  #setRows(path: Path, to: Renumber, rows: unknown[]): void {
    const list = this.#place(path);
    const places = [...list.children];
    list.children.clear();
    for (const [key, place] of places) {
      const next = typeof key === 'number' ? to(key) : key;
      if (next === undefined) {
        this.#drop(place);
      } else {
        place.key = next;
        list.children.set(next, place);
      }
    }
    this.#markEdited(path);
    this.#value = setAt(this.#value, path, rows) as Record<string, unknown>;
  }

  /** Whether the user has changed the value at `path`, or one in it. */
  wasEdited(path: Path): boolean {
    return this.#under(this.#edited, path).length > 0;
  }

  /** The value at `to` is a copy of the one at `from`: edited where that is. */
  copyEdited(from: Path, to: Path): void {
    for (const at of this.#under(this.#edited, from)) {
      this.#markEdited([...to, ...at.slice(from.length)]);
    }
  }

  #markEdited(path: Path): void {
    this.#edited.set(this.#place(path).id, true);
  }

  /**
   * Text that is not a value yet; the draft keeps the value it has. Pasted in
   * a table, it is for the field's control, else for the editor it is typed in.
   */
  setPending(path: Path, text: string, isPasted = false): void {
    this.#markEdited(path);
    const { id } = this.#place(path);
    this.#pending.set(id, text);
    if (isPasted) this.#pasted.set(id, true);
    else this.#pasted.delete(id);
  }

  clearPending(path: Path): void {
    const { id } = this.#place(path);
    this.#pending.delete(id);
    this.#pasted.delete(id);
  }

  pending(path: Path): string | undefined {
    return this.#pending.get(this.#place(path).id);
  }

  /** Whether the pending text at `path` was pasted in a table. */
  isPasted(path: Path): boolean {
    return this.#pasted.has(this.#place(path).id);
  }

  view(path: Path): JsonView | undefined {
    return this.#views.get(this.#place(path).id);
  }

  openView(path: Path): void {
    const text = jsonText(this.get(path)?.value);
    this.#views.set(this.#place(path).id, { text, opened: text });
  }

  editView(path: Path, text: string): void {
    const view = this.view(path);
    if (view) view.text = text;
  }

  /** Closes a view; what was beside the draft below it shows again. */
  closeView(path: Path): void {
    this.#views.delete(this.#place(path).id);
  }

  /**
   * Puts a view's text in the draft and keeps the view, its Cancel point
   * moved there. False when the text does not parse, or is not an object at
   * the root.
   */
  applyView(path: Path): boolean {
    const view = this.view(path);
    const parsed = view && parseView(path, view.text);
    if (!view || !parsed || 'error' in parsed) return false;
    this.set(path, parsed.value);
    this.#views.set(this.#place(path).id, {
      text: view.text,
      opened: view.text,
    });
    return true;
  }

  isOpen(path: Path, byDefault = false): boolean {
    return this.#open.get(this.#place(path).id) ?? byDefault;
  }

  /** Kept only where it is not the default. */
  setOpen(path: Path, open: boolean, byDefault = false): void {
    const { id } = this.#place(path);
    if (open === byDefault) this.#open.delete(id);
    else this.#open.set(id, open);
  }

  /** The paths of the pending text at and below `path`. */
  pendingUnder(path: Path): Path[] {
    return this.#under(this.#pending, path);
  }

  /** The paths of the views with edits at and below `path`, outermost first. */
  editsUnder(path: Path): Path[] {
    return this.#under(this.#views, path)
      .filter((at) => isEdited(this.view(at)))
      .sort((a, b) => a.length - b.length);
  }

  /** Whether a view is open above `path`, and so the editor of it. */
  underView(path: Path): boolean {
    return path.some((_, i) => this.view(path.slice(0, i)) !== undefined);
  }

  #place(path: Path): Place {
    let place = this.#root;
    for (const key of path) {
      let child = place.children.get(key);
      if (!child) {
        child = { id: ++this.#ids, parent: place, key, children: new Map() };
        place.children.set(key, child);
        this.#places.set(child.id, child);
      }
      place = child;
    }
    return place;
  }

  #pathOf(id: number): Path {
    const path: (string | number)[] = [];
    let place = this.#places.get(id);
    while (place?.key !== undefined) {
      path.unshift(place.key);
      place = place.parent;
    }
    return path;
  }

  #under(map: Map<number, unknown>, path: Path): Path[] {
    return [...map.keys()]
      .map((id) => this.#pathOf(id))
      .filter((at) => path.every((key, i) => at[i] === key));
  }

  /** Forgets a place, with all that is beside the draft at and below it. */
  #drop(place: Place): void {
    for (const child of place.children.values()) this.#drop(child);
    for (const map of [
      this.#pending,
      this.#pasted,
      this.#views,
      this.#open,
      this.#edited,
      this.#places,
    ]) {
      map.delete(place.id);
    }
  }

  /** Drops the pending text and the views at and below `path`. */
  #forget(path: Path): void {
    for (const map of [this.#pending, this.#pasted, this.#views]) {
      for (const at of this.#under(map, path)) map.delete(this.#place(at).id);
    }
  }
}

/** Why a value cannot be the whole data. */
export const NOT_DATA = 'the data must be a JSON object';

export const isEdited = (view: JsonView | undefined): boolean =>
  view !== undefined && view.text !== view.opened;

/** A view's text as a value; the root's must be an object. */
export function parseView(
  path: Path,
  text: string
): { value: unknown } | { error: string } {
  const parsed = parseJson(text);
  if (!parsed) return { error: 'not valid JSON' };
  if (path.length === 0 && !isRecord(parsed.value)) {
    return { error: NOT_DATA };
  }
  return parsed;
}
