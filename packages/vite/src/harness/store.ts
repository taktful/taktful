/** What the harness keeps for a graphic between mounts and page reloads. */
export interface Stored {
  data?: Record<string, unknown>;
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
const storageKey = (id: string) => `taktful:${id}`;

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
  const text = JSON.stringify({ ...stored(id), ...patch });
  memory.set(id, text);
  try {
    sessionStorage.setItem(storageKey(id), text);
  } catch {
    // Private mode, or storage blocked or full: memory has it.
  }
}
