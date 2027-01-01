import type { Decl } from './channels.ts';
import { drawsEachWrite, type DrawInfo, type DrawTarget } from './keys.ts';

/** What reading a declaration shows, as `Writer.expected` gives it. */
type Shown = string | number | boolean | null | undefined;

/** The write a draw is for. */
export interface DrawnFor {
  readonly time: number;
  /** `restore`: a `restore()`. `back`: earlier than the write before it. */
  readonly kind: 'restore' | 'back' | 'on';
  /** To repeat a draw that succeeded: the time it was told. */
  readonly told?: number | undefined;
}

/** A target that writes changed since it was last drawn. */
interface Waiting {
  /** What each changed declaration showed before the first of the writes. */
  readonly before: Map<string, { readonly decl: Decl; readonly value: Shown }>;
  /** The number of the last write to change it. */
  write: number;
  /** What the last write to change it was. Without it, the last write. */
  by: DrawnFor | undefined;
  /** The earliest change still due for a frame or a hook. */
  dueAt: number;
}

/**
 * The draws of a program whose writes don't draw (`deferDraws`, §5.7): the
 * targets that draw themselves the writes changed since the last draw, in
 * the order last changed, which is the order live's draws leave them in on
 * a canvas they share.
 *
 * Export plans ahead of the time it seeks and puts targets back to build
 * again. Live makes neither write, so a target changed by those alone is
 * drawn only when it was drawn before, or shows another value now than
 * before them: otherwise the picture setup left on it stays.
 */
export class DeferredDraws {
  #waiting = new Map<DrawTarget, Waiting>();
  /** The targets drawn at least once. */
  #drawn = new WeakSet<object>();
  #write = 0;
  readonly #loadTime: number;
  #dueThrough = Infinity;
  /** A write back before the first placement only undoes a later write. */
  #started: ((target: object) => boolean) | undefined;
  #by: DrawnFor = { time: -Infinity, kind: 'on' };
  /** For the targets taken last: the write that last changed each. */
  #taken = new WeakMap<object, DrawnFor>();

  constructor(loadTime: number) {
    this.#loadTime = loadTime;
  }

  /** A write, or a put-back, begins: what it changes is changed later. */
  begin(
    started: ((target: object) => boolean) | undefined,
    time: number,
    kind: DrawnFor['kind'],
    sought: number
  ): void {
    this.#write++;
    // Whole planning can run a hook ahead of the frame. The hook must
    // see even a first write that gave a target the value it already had.
    this.#dueThrough = Math.max(sought, time);
    // A restore cancels speculative writes, even if it assigns nothing.
    // A change already due at the frame still needs its draw.
    if (kind === 'restore') {
      for (const w of this.#waiting.values()) {
        if (w.dueAt > sought) w.dueAt = Infinity;
      }
    }
    this.#started = started;
    this.#by = { time, kind };
  }

  /** Whether the declaration's value before the writes is known. */
  has(decl: Decl): boolean {
    const w = this.#waiting.get(decl.target as DrawTarget);
    return w !== undefined && w.before.has(decl.key);
  }

  /**
   * A write assigned `decl`, which showed `value` before. With `first`, no
   * write before that one had changed it: a write run from its setter may
   * have noted what it assigned.
   */
  changed(target: DrawTarget, decl: Decl, value: Shown, first: boolean): void {
    const w = this.#wait(target);
    w.by = this.#by;
    if (first) w.before.set(decl.key, { decl, value });
    if (
      this.#by.kind !== 'restore' &&
      (!this.#started || this.#started(target))
    )
      w.dueAt = Math.min(w.dueAt, this.#by.time);
  }

  /**
   * A reset draws each drawer once more, just as the player does. A drawer
   * the reset put back has its turn in that write. The others follow in
   * bound order, even if a previous write changed one of them. Note them
   * before the walk drops the period.
   */
  close(drawers: ReadonlySet<object>): void {
    for (const t of drawers) {
      const target = t as DrawTarget;
      if (
        !this.#drawn.has(t) ||
        this.#waiting.get(target)?.write === this.#write
      )
        continue;
      try {
        if (drawsEachWrite(t)) this.#wait(target).by = this.#by;
      } catch {
        // As for a player's extra draw, only an explicit true opts in.
      }
    }
  }

  #wait(target: DrawTarget): Waiting {
    let w = this.#waiting.get(target);
    if (!w) w = { before: new Map(), write: -1, by: this.#by, dueAt: Infinity };
    if (w.write !== this.#write) {
      w.write = this.#write;
      this.#waiting.delete(target);
      this.#waiting.set(target, w);
    }
    return w;
  }

  /** The number of the last write. */
  get lastWrite(): number {
    return this.#write;
  }

  /** The targets that writes after `write` changed and the last one did not. */
  settledSince(write: number): Set<object> {
    const out = new Set<object>();
    for (const [target, w] of this.#waiting)
      if (w.write > write && w.write !== this.#write) out.add(target);
    return out;
  }

  /** Of the targets the last write changed, draw those in `first` first. */
  drawFirst(first: ReadonlySet<object>): void {
    for (const [target, w] of [...this.#waiting]) {
      if (w.write !== this.#write || first.has(target)) continue;
      this.#waiting.delete(target);
      this.#waiting.set(target, w);
    }
  }

  drew(target: object): void {
    this.#drawn.add(target);
  }

  /**
   * Draw `targets` again, in their order, each `by` the write it was last
   * drawn for. One that never had a turn has none, and is drawn for the last
   * write before the draw. They repeat draws made before the writes that wait
   * now, so they come first. One those writes changed keeps its place among
   * them, and is drawn for its change (item 410).
   */
  again(targets: ReadonlyMap<object, DrawnFor | undefined>): void {
    const changed = this.#waiting;
    this.#waiting = new Map();
    for (const [t, by] of targets) {
      const target = t as DrawTarget;
      if (!changed.has(target)) this.#wait(target).by = by;
    }
    for (const [target, w] of changed) this.#waiting.set(target, w);
  }

  /**
   * The write a target of the pass running was drawn for: the one that last
   * changed it, or the last one for a target the pass drew unchanged. `told`
   * is the time it was told, if the draw succeeded.
   */
  drawnFor(target: object, told: number | undefined): DrawnFor {
    return { ...(this.writeOf(target) ?? this.#by), told };
  }

  /**
   * The write that last changed a target of the pass running, or undefined
   * for one the pass draws unchanged.
   */
  writeOf(target: object): DrawnFor | undefined {
    return this.#taken.get(target);
  }

  /**
   * A merged pass keeps the time of each change, including a reset's
   * last draw. A restore, the load or a change ahead of this draw has
   * no time of its own to show. A retry repeats a draw that succeeded at the
   * time it was told, since the picture showed that, also after a seek back
   * to before it. One that failed follows the rule for the write: it may
   * fail because of the time.
   */
  infoFor(target: object, info: DrawInfo): DrawInfo {
    const by = this.writeOf(target);
    if (by?.told !== undefined) return { ...info, time: by.told };
    if (
      !by ||
      by.kind === 'restore' ||
      by.time === this.#loadTime ||
      by.time >= info.time
    )
      return info;
    return { ...info, time: by.time };
  }

  /** The targets to draw now. Those left out stay as they were last drawn. */
  take(
    invalid: ReadonlyMap<object, unknown>,
    shown: (decl: Decl) => Shown
  ): DrawTarget[] {
    const out: DrawTarget[] = [];
    this.#taken = new WeakMap();
    for (const [target, w] of this.#waiting) {
      if (
        (w.dueAt !== Infinity && w.dueAt <= this.#dueThrough) ||
        this.#drawn.has(target) ||
        // A setter threw: what the target shows is unknown.
        invalid.has(target) ||
        [...w.before.values()].some((b) => !Object.is(shown(b.decl), b.value))
      ) {
        out.push(target);
        this.#taken.set(target, w.by ?? this.#by);
      }
    }
    this.#waiting.clear();
    return out;
  }
}
