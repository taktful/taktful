import type { FormRecord, Layout, Layouts } from './form.ts';

/** What the harness keeps for a graphic between mounts and page reloads. */
export interface Stored {
  /** What it loads with: only values it took. */
  data?: Record<string, unknown>;
  /** The data form, while it is not what `data` and the defaults give. */
  record?: FormRecord;
  onAir?: boolean;
  step?: number;
  schedule?: string;
}

/**
 * The records by graphic id, as JSON text, so what a caller reads is a copy
 * and a graphic that changes its data does not change the record. Memory
 * comes first and sessionStorage is its copy, for the next page load: with
 * storage blocked or full the harness works until the page is reloaded.
 */
const memory = new Map<string, string>();
/** The graphics whose form a page reload does not bring back. */
const formInMemoryOnly = new Set<string>();
const storageKey = (id: string) => `taktful:${id}`;

/**
 * The key of something the page keeps for itself: no graphic's, as an id has
 * no "/" in it.
 */
export const pageKey = (name: string) => `taktful/${name}`;

function read(id: string): string | null {
  const text = memory.get(id);
  if (text !== undefined) return text;
  try {
    return sessionStorage.getItem(storageKey(id));
  } catch {
    return null;
  }
}

/** Graphic `id`'s record, empty when there is none. */
export function stored(id: string): Stored {
  try {
    const record: unknown = JSON.parse(read(id) ?? '{}');
    return typeof record === 'object' &&
      record !== null &&
      !Array.isArray(record)
      ? record
      : {};
  } catch {
    return {};
  }
}

/** Changes graphic `id`'s record; a key set to `undefined` is removed. */
export function store(id: string, patch: Stored): void {
  const next = { ...stored(id), ...patch };
  memory.set(id, JSON.stringify(next));
  if (formInMemoryOnly.has(id)) delete next.record;
  try {
    sessionStorage.setItem(storageKey(id), JSON.stringify(next));
  } catch {
    // Private mode, or storage blocked or full: memory has it.
  }
}

/**
 * Keeps graphic `id`'s data form, or none. `forReload: false`: until the page
 * is loaded again, only.
 */
export function storeForm(
  id: string,
  record: FormRecord | undefined,
  { forReload = true } = {}
): void {
  if (forReload) formInMemoryOnly.delete(id);
  else formInMemoryOnly.add(id);
  // Nothing to take out: no record is made for it.
  if (record || stored(id).record) store(id, { record });
}

/** Whether graphic `id`'s form was kept with `forReload: false`. */
export const isFormInMemoryOnly = (id: string): boolean =>
  formInMemoryOnly.has(id);

/** The text kept in localStorage under `key`; none also when it is blocked. */
export function readLocal(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Keeps `text` in localStorage, where that works; none removes it. */
export function writeLocal(key: string, text: string | undefined): void {
  try {
    if (text === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, text);
  } catch {
    // Private mode, or storage blocked or full: until the page is reloaded.
  }
}

const layouts = new Map<string, Map<string, Layout>>();

/**
 * How the user shows the lists of a form, for the next time too: `of` is the
 * graphic's id, with the action's for a payload.
 */
export function layoutsOf(of: string): Layouts {
  const key = `taktful:layouts:${of}`;
  let map = layouts.get(of);
  if (!map) {
    map = new Map(readLayouts(readLocal(key)));
    layouts.set(of, map);
  }
  const own = map;
  return {
    get: (list) => own.get(list),
    set(list, layout) {
      own.set(list, layout);
      writeLocal(key, JSON.stringify(Object.fromEntries(own)));
    },
  };
}

function readLayouts(text = '{}'): [string, Layout][] {
  try {
    return Object.entries((JSON.parse(text) ?? {}) as object).filter(
      ([, layout]) => layout === 'table' || layout === 'cards'
    );
  } catch {
    return [];
  }
}
