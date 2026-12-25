import type { Checked, ProblemsEvent, ProblemsSnapshot } from '../dev-paths.ts';

const nothing: Checked = { problems: [], warnings: [] };

/**
 * What the dev server found in each graphic, from the one answer to a fetch
 * and the events since. They come in any order: the revision tells which of
 * two is newer.
 */
export class Results {
  #byId = new Map<string, Checked & { revision: number }>();

  of(id: string): Checked {
    return this.#byId.get(id) ?? nothing;
  }

  /** Takes them all, except for a graphic whose event is newer. */
  snapshot({ revision, graphics }: ProblemsSnapshot) {
    for (const [id, was] of this.#byId) {
      if (was.revision <= revision) this.#byId.delete(id);
    }
    for (const [id, found] of Object.entries(graphics)) {
      if (!this.#byId.has(id)) this.#byId.set(id, { ...found, revision });
    }
  }

  /** Takes one graphic's; false when what is there is as new. */
  event(event: ProblemsEvent): boolean {
    const was = this.#byId.get(event.id);
    if (was && was.revision >= event.revision) return false;
    this.#byId.set(event.id, event);
    return true;
  }
}
