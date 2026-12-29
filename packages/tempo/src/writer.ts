import {
  componentDefault,
  cssAccepts,
  declOnElement,
  type Channel,
  type Decl,
} from './channels.ts';
import type { DeferredDraws } from './deferred.ts';
import { drawsItself, type DrawTarget } from './keys.ts';
import { BASELINE, type Sampled } from './model.ts';
import {
  clampNegative,
  fallbackOf,
  fmt,
  formatInCalc,
  formatValue,
  isAbsent,
  isBeyond,
  numberOf,
  precisionOf,
  withoutFallback,
  type Value,
} from './values.ts';

/**
 * The writer (§5.5 rule 4): writes a sample to the targets, once per frame or
 * seek, only the declarations whose values changed since its last write.
 * Declarations it wrote that the sample does not cover go back to their
 * baseline.
 */

/** A value the writer writes: a discrete property's boolean stays one (§5.3.1). */
export type Scalar = string | number | boolean;

/**
 * The declaration or attribute removed, where a set of `absent` wins (§4.3,
 * issue 1, item 75): counted as written, so it stays the writer's until a
 * write or a restore puts the baseline back.
 */
export const REMOVED: unique symbol = Symbol('removed');

export type Writable = Scalar | typeof BASELINE | typeof REMOVED;

type WriteFailure = 'setter' | 'getter';

interface Written {
  readonly decl: Decl;
  readonly value: Scalar | typeof REMOVED;
  /** The baseline a detach tried to put back and what threw. */
  readonly failedDetach?: { readonly decl: Decl; readonly cause: WriteFailure };
}

export interface Violation {
  readonly target: object;
  readonly channel: string;
  readonly expected: unknown;
  readonly actual: unknown;
  /** Why it is reported, when the channel alone does not say. */
  readonly message?: string;
}

export interface WriterSnapshot {
  readonly record: Map<object, Map<string, Written>>;
  readonly styleAbsent: Map<Element, boolean>;
  /**
   * The baselines shown before the snapshot, for the declarations whose
   * baseline changed since: what `putBack` shows again.
   */
  readonly baseUndo: Map<object, Map<string, Decl | undefined>>;
}

/** A style value with its priority, so a change of either one shows. */
function withPriority(value: string, priority: string): string | null {
  if (!value) return null;
  return priority ? `${value} !${priority}` : value;
}

export function readDecl(decl: Decl): Scalar | null | undefined {
  const t = decl.target;
  switch (decl.restore.kind) {
    case 'style': {
      const style = (t as HTMLElement).style;
      if (!style) return null;
      return withPriority(
        style.getPropertyValue(decl.prop),
        style.getPropertyPriority(decl.prop)
      );
    }
    case 'attr':
      return (t as Element).getAttribute(decl.prop);
    case 'text':
      return (t as Element).textContent;
    case 'prop':
      return (t as Record<string, Scalar | undefined>)[decl.prop];
  }
}

const scratches = new WeakMap<Document, CSSStyleDeclaration>();

/**
 * What reading a declaration shows after the writer wrote `value`: the page
 * normalises style values, so it is read back from a scratch declaration,
 * when `check()` needs it rather than after every write.
 */
function shownAfterWrite(
  decl: Decl,
  value: Scalar | typeof REMOVED
): Scalar | null {
  if (value === REMOVED) return null;
  if (decl.restore.kind !== 'style') {
    return decl.restore.kind === 'prop' ? value : String(value);
  }
  const doc = (decl.target as Element).ownerDocument;
  let s = scratches.get(doc);
  if (!s) scratches.set(doc, (s = doc.createElement('div').style));
  s.cssText = '';
  s.setProperty(decl.prop, String(value), decl.restore.priority);
  return withPriority(
    s.getPropertyValue(decl.prop),
    s.getPropertyPriority(decl.prop)
  );
}

function restoreValueOf(decl: Decl): Scalar | null | undefined {
  const r = decl.restore;
  switch (r.kind) {
    case 'style':
      return r.value === null ? null : withPriority(r.value, r.priority);
    case 'attr':
      return r.value;
    case 'text':
      return r.value;
    case 'prop':
      // What reading shows after the restore: an inherited value included.
      return r.value as Scalar | undefined;
  }
}

/** What reading a declaration shows once `value` is written to it. */
export function shownValue(
  decl: Decl,
  value: Writable
): Scalar | null | undefined {
  return value === BASELINE
    ? restoreValueOf(decl)
    : shownAfterWrite(decl, value);
}

/** One write, including any detachments it makes while sampling. */
export class WriteFailures {
  readonly errors: unknown[];
  readonly byTarget = new Map<object, Set<string>>();

  constructor(errors: unknown[] = []) {
    this.errors = errors;
  }

  /** A sampling error leaves the whole target as it is (item 234). */
  held?: Set<object>;

  hold(target: object, error: unknown): void {
    this.errors.push(error);
    (this.held ??= new Set()).add(target);
  }

  skip(target: object, key: string): void {
    let keys = this.byTarget.get(target);
    if (!keys) this.byTarget.set(target, (keys = new Set()));
    keys.add(key);
  }
}

export class Writer {
  /** What the writer has written and still counts as written. */
  #record = new Map<object, Map<string, Written>>();
  /**
   * For a declaration not written: whose baseline the page shows, the
   * declaration of the period that put it back or read it at a bind. A
   * baseline from another period is put back even though nothing is
   * counted as written (§5.5 rule 4).
   */
  #base = new WeakMap<object, Map<string, Decl>>();
  /**
   * While a snapshot can be put back: the baselines shown at the snapshot,
   * for those changed since.
   */
  #baseUndo: Map<object, Map<string, Decl | undefined>> | null = null;
  #styleAbsent = new Map<Element, boolean>();
  /**
   * Invalidated targets, each with the count of invalidations when it was
   * last invalidated, so a write keeps one a write run from a setter made.
   */
  #invalid = new Map<object, number>();
  #invalidations = 0;

  /** The count of invalidations so far, for `write()`'s `since`. */
  get invalidations(): number {
    return this.#invalidations;
  }
  /**
   * Targets that draw themselves whose properties a write assigned or put
   * back since `takeChanged()` last ran, in the order first changed (§5.7).
   */
  #changed = new Set<DrawTarget>();
  /** With `deferDraws`: they wait here instead, across writes. */
  deferred: DeferredDraws | null = null;
  /**
   * Changes when the record stops matching the last write (a restore, a
   * put-back, an invalidation), so the same sample must be written again.
   */
  generation = 0;
  /**
   * Counts the calls that can change what a write does on a target whose
   * sample is unchanged: `write`, `noteBaseline`, `restoreAll`,
   * `invalidate`, `touch`, `putBack` and `detach` (a write run while
   * another samples can detach a target the outer write already took).
   * A frame write that finds every target holding its value is skipped
   * only when none of these ran while it sampled (issue 1, item 183).
   */
  changes = 0;

  /** The next write of the same sample writes again. */
  touch(): void {
    this.generation++;
    this.changes++;
  }

  /**
   * A setter can throw before or after assigning. Keep the declaration
   * recorded and mark its target for a full rewrite (item 207). The other
   * declarations still run, and the caller throws after the draws.
   */
  #writing(
    failed: WriteFailures,
    decl: Decl,
    write: () => void
  ): WriteFailure | undefined {
    const { target, key } = decl;
    const deferred = decl.restore.kind === 'prop' ? this.deferred : null;
    const first = deferred !== null && !deferred.has(decl);
    const before = first ? this.expected(decl) : undefined;
    let cause: WriteFailure | undefined;
    try {
      write();
    } catch (e) {
      cause = 'setter';
      failed.errors.push(e);
    } finally {
      // Mark after the setter so a nested write cannot take the mark.
      // Reading drawTarget can itself throw, after the setter's error.
      if (decl.restore.kind === 'prop') {
        try {
          if (drawsItself(target)) {
            if (deferred) deferred.changed(target, decl, before, first);
            else this.#changed.add(target);
          }
        } catch (e) {
          cause ??= 'getter';
          failed.errors.push(e);
        }
      }
    }
    if (cause) {
      failed.skip(target, key);
      this.invalidate(target);
    }
    return cause;
  }

  #apply(decl: Decl, value: Scalar | typeof REMOVED): void {
    const t = decl.target;
    if (value === REMOVED) {
      // Only a style declaration or an attribute is ever absent (bind).
      if (decl.restore.kind === 'style') {
        const el = t as HTMLElement;
        if (!this.#styleAbsent.has(el))
          this.#styleAbsent.set(el, !el.hasAttribute('style'));
        const had = el.style.length;
        const hadAttr = el.hasAttribute('style');
        el.style.removeProperty(decl.prop);
        // Chrome leaves style="" where the last declaration goes, and once
        // an element's inline style was written, writes style="" for the
        // removal of one it lacks even with no attribute. absent removes
        // that empty attribute; it keeps one the call found there with no
        // declarations. Restore puts back the page's attribute, an empty
        // one included, as #styleAbsent records it (issue 1, item 132).
        if (el.style.length === 0 && (had > 0 || !hadAttr))
          el.removeAttribute('style');
      } else if (decl.restore.kind === 'attr') {
        (t as Element).removeAttribute(decl.prop);
      }
      return;
    }
    switch (decl.restore.kind) {
      case 'style': {
        const el = t as HTMLElement;
        if (!this.#styleAbsent.has(el))
          this.#styleAbsent.set(el, !el.hasAttribute('style'));
        el.style.setProperty(decl.prop, String(value), decl.restore.priority);
        break;
      }
      case 'attr':
        (t as Element).setAttribute(decl.prop, String(value));
        break;
      case 'text':
        (t as Element).textContent = String(value);
        break;
      case 'prop':
        (t as Record<string, unknown>)[decl.prop] = value;
        break;
    }
  }

  /**
   * The targets that draw themselves changed since the last call, in the
   * order first changed, and forgets them: the caller draws them (§5.7).
   */
  takeChanged(): DrawTarget[] {
    if (this.deferred)
      return this.deferred.take(this.#invalid, (decl) => this.expected(decl));
    if (this.#changed.size === 0) return [];
    const changed = [...this.#changed];
    this.#changed.clear();
    return changed;
  }

  #shownBase(decl: Decl): Decl | undefined {
    return this.#base.get(decl.target)?.get(decl.key);
  }

  #setBase(decl: Decl): void {
    const t = decl.target;
    let m = this.#base.get(t);
    if (!m) this.#base.set(t, (m = new Map()));
    const old = m.get(decl.key);
    if (old === decl) return;
    const undo = this.#baseUndo;
    if (undo) {
      let u = undo.get(t);
      if (!u) undo.set(t, (u = new Map()));
      if (!u.has(decl.key)) u.set(decl.key, old);
    }
    m.set(decl.key, decl);
  }

  /** A bind read this declaration's baseline from the page (§5.5 rule 1). */
  noteBaseline(decl: Decl): void {
    this.changes++;
    if (!this.#record.get(decl.target)?.has(decl.key)) this.#setBase(decl);
  }

  #restore(decl: Decl): void {
    this.#setBase(decl);
    this.#putBase(decl);
  }

  #putBase(decl: Decl): void {
    const t = decl.target;
    const r = decl.restore;
    switch (r.kind) {
      case 'style': {
        const el = t as HTMLElement;
        if (r.value === null) el.style.removeProperty(decl.prop);
        else el.style.setProperty(decl.prop, r.value, r.priority);
        if (el.style.length === 0) {
          // The style attribute is present again exactly when it was before.
          const absent = this.#styleAbsent.get(el);
          if (absent && el.hasAttribute('style')) el.removeAttribute('style');
          if (absent === false && !el.hasAttribute('style'))
            el.setAttribute('style', '');
        }
        break;
      }
      case 'attr':
        if (r.value === null) (t as Element).removeAttribute(decl.prop);
        else (t as Element).setAttribute(decl.prop, r.value);
        break;
      case 'text':
        (t as Element).textContent = r.value;
        break;
      case 'prop':
        if (r.has) (t as Record<string, unknown>)[decl.prop] = r.value;
        else delete (t as Record<string, unknown>)[decl.prop];
        break;
    }
  }

  /** Counts the value as written on the declaration. */
  #count(decl: Decl, value: Scalar | typeof REMOVED): Written {
    let rec = this.#record.get(decl.target);
    if (!rec) this.#record.set(decl.target, (rec = new Map()));
    const written: Written = { decl, value };
    rec.set(decl.key, written);
    return written;
  }

  #forget(target: object, key: string): void {
    const m = this.#record.get(target);
    if (!m) return;
    m.delete(key);
    if (m.size === 0) {
      this.#record.delete(target);
      this.#styleAbsent.delete(target as Element);
    }
  }

  /**
   * Writes the desired declaration values. With `only`, the sample covers
   * those targets and the others are unchanged. `since` is the count of
   * invalidations when the caller began the write, before it sampled: a
   * mark made after it (by user code the sampling or the write ran) is kept.
   */
  write(
    desired: Map<object, Map<string, { decl: Decl; value: Writable }>>,
    only?: ReadonlySet<object>,
    since = this.#invalidations,
    failed = new WriteFailures(),
    refresh?: ReadonlySet<object>
  ): void {
    const changes = ++this.changes;
    const before = since;
    // Declarations written before that the sample does not cover.
    // With refresh the channels are exactly those of the last clean
    // write. Every recorded declaration is still covered (item 188).
    for (const [target, m] of refresh ? [] : [...this.#record]) {
      // A held target still owns its recorded values.
      if ((only && !only.has(target)) || failed.held?.has(target)) continue;
      const want = desired.get(target);
      for (const [key, w] of [...m]) {
        if (!want?.has(key)) {
          // A detach can already have tried this key while sampling.
          if (failed.byTarget.get(target)?.has(key)) continue;
          // A dormant target has no sample. Retry the baseline the detach
          // chose, even if another period wrote the recorded value.
          this.#restoreWritten(failed, w);
        }
      }
    }
    for (const target of desired.keys()) {
      if (failed.held?.has(target)) continue;
      // After a nested write, restore or invalidation, even a resting
      // target may need its turn. Earlier targets have had theirs.
      if (refresh && this.changes === changes && !refresh.has(target)) continue;
      const m = desired.get(target)!;
      // Take the mark before a setter can run a write of the same value.
      const invalid = this.#invalid.delete(target);
      for (const [key, { decl, value }] of m) {
        // A nested write may have put the target back in the page.
        if (failed.byTarget.get(target)?.has(key)) continue;
        const written = this.#record.get(target)?.get(key);
        // REMOVED is written and counted as written even where the page had
        // nothing, so a value the page sets meanwhile is put back (§4.3).
        if (value === BASELINE) {
          // The sampled period's baseline, which may not be the one the
          // page shows: recorded when the value was written, or put back
          // by a write in another period.
          if (written) {
            const cause = this.#writing(failed, decl, () =>
              this.#restore(decl)
            );
            // Keep a record left by a write from the setter (item 228).
            if (this.#record.get(target)?.get(key) !== written)
              this.invalidate(target);
            if (!cause && this.#record.get(target)?.get(key) === written)
              this.#forget(target, key);
          } else if (invalid || this.#shownBase(decl) !== decl) {
            this.#writing(failed, decl, () => this.#restore(decl));
          }
          continue;
        }
        // The same value from another period's binding is written again:
        // its priority, and the baseline it restores to, may differ.
        if (
          written &&
          written.value === value &&
          written.decl === decl &&
          !invalid
        )
          continue;
        // Recorded before, so a restore reaches a value a setter that
        // throws may have assigned, and again after, whether it throws or
        // not, over what a write or a restore run from the setter recorded.
        let counted: Written | undefined;
        this.#writing(failed, decl, () => {
          counted = this.#count(decl, value);
          this.#apply(decl, value);
        });
        // If a command from the setter replaced or forgot this record,
        // the page may still show its value. Retry even at the same time
        // (item 228). A nested write that skipped this key leaves it alone.
        if (this.#record.get(target)?.get(key) !== counted)
          this.invalidate(target);
        this.#count(decl, value);
      }
    }
    // Marks made before the write began go, as before: the sample reached
    // its targets above, and a write over the touched targets only runs
    // when no target was invalidated since the last write began writing its
    // targets (Core records the generation before them). A mark made since
    // the write began (by user code its sampling or its setters ran) is
    // kept.
    for (const [target, at] of [...this.#invalid])
      if (at <= before) this.#invalid.delete(target);
    // This write or a nested one may have taken a failed target's mark.
    // Keep it even when a healthy sibling was in the desired sample.
    for (const target of failed.byTarget.keys())
      if (!this.#invalid.has(target)) this.invalidate(target);
    if (failed.held)
      for (const target of failed.held)
        if (!this.#invalid.has(target)) this.invalidate(target);
  }

  /**
   * A write found the target no longer connected (§5.5 rule 4): what the
   * writer had written on it goes back to its baseline once and is no
   * longer counted as written, so a target that comes back later shows its
   * baseline until a write reaches it.
   */
  detach(
    target: object,
    sampled: ReadonlyMap<string, Decl>,
    failed: WriteFailures
  ): void {
    const rec = this.#record.get(target);
    if (!rec) return;
    this.changes++;
    for (const [key, w] of [...rec]) {
      if (failed.byTarget.get(target)?.has(key)) continue;
      this.#restoreWritten(failed, w, sampled);
    }
  }

  // Retry the baseline the detach chose, whatever period this write is
  // in. If it fails again, keep what threw on this attempt for check().
  #restoreWritten(
    failed: WriteFailures,
    w: Written,
    sampled?: ReadonlyMap<string, Decl>
  ): void {
    const { target, key } = w.decl;
    const decl = w.failedDetach?.decl ?? sampled?.get(key) ?? w.decl;
    const cause = this.#writing(failed, decl, () => this.#restore(decl));
    // A write run by the setter may have replaced this record (item 228).
    const rec = this.#record.get(target);
    if (rec?.get(key) !== w) {
      this.invalidate(target);
      return;
    }
    if (!cause) this.#forget(target, key);
    else if (sampled || w.failedDetach)
      rec.set(key, { ...w, failedDetach: { decl, cause } });
  }

  /**
   * What threw while putting back a detached target's baseline. One
   * message covers the target, so a setter that threw on any key wins.
   */
  detachFailure(target: object): WriteFailure | undefined {
    let cause: WriteFailure | undefined;
    for (const w of this.#record.get(target)?.values() ?? []) {
      if (w.failedDetach?.cause === 'setter') return 'setter';
      cause ??= w.failedDetach?.cause;
    }
    return cause;
  }

  /** Puts back every written declaration's baseline and forgets them (§5.7 `restore`). */
  restoreAll(): unknown[] {
    const failed = new WriteFailures();
    // Connected or not: a target that comes back shows its baseline. Each
    // declaration is forgotten once put back, so after a setter throws the
    // record holds what is still written.
    for (const m of [...this.#record.values()])
      for (const w of [...m.values()]) this.#restoreWritten(failed, w);
    // As before, forget any writes a setter ran during the restore.
    for (const [target, m] of this.#record) {
      const keep = failed.byTarget.get(target);
      for (const key of m.keys())
        if (!keep?.has(key)) this.#forget(target, key);
    }
    this.#invalid.clear();
    for (const target of failed.byTarget.keys()) this.invalidate(target);
    this.generation++;
    this.changes++;
    return failed.errors;
  }

  /** The next write rewrites every channel of the target (§5.5 rule 3). */
  invalidate(target: object): void {
    this.#invalid.set(target, ++this.#invalidations);
    this.generation++;
    this.changes++;
  }

  snapshot(): WriterSnapshot {
    this.#baseUndo = new Map();
    return {
      record: new Map([...this.#record].map(([t, m]) => [t, new Map(m)])),
      styleAbsent: new Map(this.#styleAbsent),
      baseUndo: this.#baseUndo,
    };
  }

  /** Nothing more is put back: baseline changes are no longer logged. */
  dropSnapshot(): void {
    this.#baseUndo = null;
  }

  /**
   * Puts the targets and the record back as they were at the snapshot.
   * A declaration on an element no longer connected is skipped: its page
   * is not touched and its record and baseline stay as they are now, so
   * what a write since then put back and forgot stays forgotten. The
   * target's other declarations, a plain object's that a build gave it
   * (§4.3), are put back. Returns the targets with a declaration skipped.
   */
  putBack(snap: WriterSnapshot, errors: unknown[]): Set<object> {
    // Each target's skipped declarations, by key.
    const failed = new WriteFailures(errors);
    const skipped = failed.byTarget;
    // A getter or setter that throws leaves this declaration as it is
    // now, just like an element out of the page. Retry it next write.
    const put = (decl: Decl, write: () => void) => {
      const { target, key } = decl;
      try {
        if (!declOnElement(decl) || (target as Element).isConnected) {
          this.#writing(failed, decl, write);
          return;
        }
      } catch (e) {
        errors.push(e);
        this.invalidate(target);
      }
      failed.skip(target, key);
    };
    // The baseline each declaration showed at the snapshot, when it changed.
    const undo = snap.baseUndo;
    const baseThen = (t: object, key: string): Decl | undefined =>
      undo.get(t)?.has(key)
        ? undo.get(t)!.get(key)
        : this.#base.get(t)?.get(key);
    for (const [target, m] of this.#record) {
      const old = snap.record.get(target);
      for (const [key, w] of m) {
        const o = old?.get(key);
        if (o && o.value === w.value && o.decl === w.decl) continue;
        put(w.decl, () => {
          if (o) this.#apply(o.decl, o.value);
          else this.#putBase(baseThen(target, key) ?? w.decl);
        });
      }
    }
    for (const [target, m] of snap.record) {
      const now = this.#record.get(target);
      for (const [key, o] of m) {
        if (now?.has(key)) continue;
        put(o.decl, () => {
          // Counted first, so a restore reaches it if a setter throws.
          this.#count(o.decl, o.value);
          this.#apply(o.decl, o.value);
        });
      }
    }
    // Baselines put back since the snapshot over a baseline it showed.
    for (const [target, u] of undo) {
      for (const [key, then] of u) {
        if (snap.record.get(target)?.has(key)) continue;
        if (this.#record.get(target)?.has(key)) continue;
        if (!then || then === this.#base.get(target)?.get(key)) continue;
        put(then, () => this.#putBase(then));
      }
    }
    // The record and the baselines shown, as at the snapshot, except for
    // the skipped declarations, which keep what they have now.
    const record = new Map([...snap.record].map(([t, m]) => [t, new Map(m)]));
    for (const [t, keys] of skipped) {
      const now = this.#record.get(t);
      let m = record.get(t);
      for (const key of keys) {
        const w = now?.get(key);
        if (w) {
          if (!m) record.set(t, (m = new Map()));
          m.set(key, w);
        } else m?.delete(key);
      }
      if (m?.size === 0) record.delete(t);
    }
    for (const [target, u] of undo) {
      const keys = skipped.get(target);
      const m = this.#base.get(target);
      for (const [key, then] of u) {
        if (keys?.has(key)) continue;
        if (then) m?.set(key, then);
        else m?.delete(key);
      }
    }
    const styleAbsent = new Map(snap.styleAbsent);
    // Keep the current style attribute for elements with a skipped key.
    for (const t of skipped.keys() as Iterable<Element>) {
      const now = this.#styleAbsent.get(t);
      if (now === undefined) styleAbsent.delete(t);
      else styleAbsent.set(t, now);
    }
    this.#record = record;
    this.#styleAbsent = styleAbsent;
    // The state is the snapshot's again: changes from here on are logged
    // against it.
    snap.baseUndo.clear();
    this.#baseUndo = snap.baseUndo;
    this.generation++;
    this.changes++;
    return new Set(skipped.keys());
  }

  /**
   * Owned declarations whose value is not what the writer last wrote, or,
   * for owned declarations it has not written, not their baseline.
   */
  check(owned: Iterable<Decl>): Violation[] {
    const out: Violation[] = [];
    const seen = new Set<Decl>();
    for (const [target, m] of this.#record) {
      for (const [key, w] of m) {
        if (declOnElement(w.decl) && !(target as Element).isConnected) {
          continue;
        }
        seen.add(w.decl);
        const actual = readDecl(w.decl);
        const expected = shownAfterWrite(w.decl, w.value);
        if (actual !== expected) {
          out.push({ target, channel: key, expected, actual });
        }
      }
    }
    for (const decl of owned) {
      if (seen.has(decl)) continue;
      const t = decl.target;
      if (declOnElement(decl) && !(t as Element).isConnected) continue;
      if (this.#record.get(t)?.has(decl.key)) continue;
      const expected = restoreValueOf(decl);
      const actual = readDecl(decl);
      if ((actual ?? null) !== (expected ?? null)) {
        out.push({ target: t, channel: decl.key, expected, actual });
      }
    }
    return out;
  }

  /**
   * What reading a declaration should show: the value the writer counts as
   * written, or else the baseline the page shows.
   */
  expected(decl: Decl): Scalar | null | undefined {
    const w = this.#record.get(decl.target)?.get(decl.key);
    if (w) return shownAfterWrite(w.decl, w.value);
    return restoreValueOf(this.#shownBase(decl) ?? decl);
  }

  /** Current values of declarations, for detecting what a render changed. */
  read(decls: Iterable<Decl>): Map<Decl, Scalar | null | undefined> {
    const m = new Map<Decl, Scalar | null | undefined>();
    for (const d of decls) {
      if (declOnElement(d) && !(d.target as Element).isConnected) continue;
      m.set(d, readDecl(d));
    }
    return m;
  }
}

function fv(v: Value): string {
  return formatValue(v);
}

/**
 * How a CSS property is written (§5.3.4), or null when the page accepts no
 * form of it. Values between accepted ends are accepted, so only those
 * marked beyond are checked. One the page refuses (a negative width from a
 * back ease) goes down a chain, each step only if the page refuses the one
 * before, so every frame shows the same whatever was written before it:
 *
 * 1. the value as is;
 * 2. inside `calc()`, which the page clamps to the property's range;
 * 3. with negative numbers made 0 (`fr` refuses them even in `calc()`), as
 *    is and in `calc()`, and an integer moved to the nearest one accepted
 *    (`grid-row-start` refuses 0);
 * 4. the nearer end of its track at that progress, down its own chain.
 *
 * Bind checks the values between the ends with the same rule (§5.3.3).
 */
export function cssValue(prop: string, v: Value): string | null {
  const s = formatValue(v);
  if (!isBeyond(v) || cssAccepts(prop, s)) return s;
  const wrapped = formatInCalc(v);
  if (wrapped !== null && cssAccepts(prop, wrapped)) return wrapped;
  const c = clampNegative(v);
  if (c !== v) {
    const plain = formatValue(c);
    if (cssAccepts(prop, plain)) return plain;
    const w = formatInCalc(c);
    if (w !== null && cssAccepts(prop, w)) return w;
  }
  if (c.type === 'number' && !c.format && Number.isInteger(c.n)) {
    for (let k = 1; k <= 3; k++) {
      for (const n of [c.n + k, c.n - k]) {
        const w = fmt(n, precisionOf(c));
        if (cssAccepts(prop, w)) return w;
      }
    }
  }
  const fallback = fallbackOf(v);
  return fallback ? cssValue(prop, fallback) : null;
}

/**
 * A capture as it is stored (§5.4.3): written as `v` is, with one level of
 * fallback at most. A value's fallback is its track's nearer end, which can
 * be a capture with its own, so a chain of interrupts would nest one level
 * per capture. Off CSS nothing reads the fallback; on CSS it is dropped
 * when the page accepts a form of the value itself, and else is the first
 * value down the chain the page accepts a form of.
 */
export function flattenFallback(chan: Channel, v: Value): Value {
  if (!fallbackOf(v)) return v;
  const own = withoutFallback(v);
  if (chan.kind !== 'css' || cssValue(chan.name, own) !== null) return own;
  for (let f = fallbackOf(v); f; f = fallbackOf(f)) {
    const plain = withoutFallback(f);
    if (cssValue(chan.name, plain) !== null)
      return { ...own, fallback: plain } as Value;
  }
  return own;
}

/**
 * What the writer writes on a plain object's channel (§5.3.1), and so what
 * its value check sees: a discrete property's value exactly as given; a
 * number as a number over a number baseline; anything else formatted, so a
 * number over a string baseline is a string.
 */
export function objectWritten(chan: Channel, v: Value): Scalar {
  if (chan.discrete && v.type === 'discrete') return v.v;
  const r = chan.decl.restore;
  const wasNumber = r.kind === 'prop' && typeof r.value === 'number';
  return wasNumber && v.type === 'number' ? v.n : fv(v);
}

/** Turns a sample into declaration values, composing transforms (§5.3.2). */
export function toDesired(
  sample: Map<Channel, Sampled>,
  failed?: WriteFailures,
  out = new Map<object, Map<string, { decl: Decl; value: Writable }>>(),
  refresh?: ReadonlySet<object>
) {
  const put = (decl: Decl, value: Writable) => {
    let m = out.get(decl.target);
    if (!m) out.set(decl.target, (m = new Map()));
    m.set(decl.key, { decl, value });
  };
  const transforms = new Map<
    Decl,
    Map<string, { chan: Channel; v: Sampled }>
  >();
  for (const chan of sample.keys()) {
    if (refresh && !refresh.has(chan.target)) continue;
    const v = sample.get(chan)!;
    if (chan.kind === 'transform') {
      let g = transforms.get(chan.decl);
      if (!g) transforms.set(chan.decl, (g = new Map()));
      g.set(chan.name, { chan, v });
      continue;
    }
    if (v === BASELINE) {
      put(chan.decl, BASELINE);
    } else if (isAbsent(v)) {
      put(chan.decl, REMOVED);
    } else if (chan.kind === 'object') {
      put(chan.decl, objectWritten(chan, v));
    } else if (chan.kind === 'css') {
      // A value with no accepted form shows the baseline rather than the
      // frame before it.
      put(chan.decl, cssValue(chan.name, v) ?? BASELINE);
    } else {
      // A text counter calls its formatter here. During a write its
      // error holds even the declarations already composed for the target.
      try {
        put(chan.decl, fv(v));
      } catch (e) {
        if (!failed) throw e;
        failed.hold(chan.target, e);
      }
    }
  }
  for (const [decl, group] of transforms) {
    // With every component at its baseline or absent, the declaration is
    // the baseline, or removed where one is absent (§4.3, issue 1, item 75).
    const values = [...group.values()];
    if (values.every(({ v }) => v === BASELINE || isAbsent(v))) {
      put(decl, values.some(({ v }) => isAbsent(v)) ? REMOVED : BASELINE);
      continue;
    }
    // A component with no value of its own, absent included, is written
    // with its value computed at bind.
    const comp = (name: string): Value => {
      const g = group.get(name);
      if (g && g.v !== BASELINE && !isAbsent(g.v)) return g.v;
      return componentDefault(decl, name, g?.chan);
    };
    let s: string;
    switch (decl.key) {
      case 'translate': {
        const z = comp('z');
        s = `${fv(comp('x'))} ${fv(comp('y'))}`;
        if (numberOf(z) !== 0) s += ` ${fv(z)}`;
        break;
      }
      case 'rotate':
        s = fv(comp('rotate'));
        break;
      case 'scale': {
        s = `${fv(comp('scaleX'))} ${fv(comp('scaleY'))}`;
        const sz = decl.defaults!.scaleZ;
        if (sz && numberOf(sz) !== 1) s += ` ${fv(sz)}`;
        break;
      }
      default: {
        const fns = ['rotateX', 'rotateY', 'skewX', 'skewY']
          .filter((n) => group.has(n))
          .map((n) => `${n}(${fv(comp(n))})`);
        s = [decl.prefix, ...fns].filter(Boolean).join(' ');
      }
    }
    put(decl, s);
  }
  return out;
}
