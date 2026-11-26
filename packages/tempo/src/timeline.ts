import {
  Animation,
  atNode,
  markerNode,
  nodeOf,
  parNode,
  peek,
  usedBy,
  type Node,
} from './anim.ts';
import { buildError, checkObject, ownOptions } from './errors.ts';
import {
  checkDefaults,
  lowerTween,
  type Targets,
  type TweenOptions,
  type TweenVars,
} from './tween.ts';

/** A position in a timeline (§4.2). */
export type Position = number | string;

/**
 * A timeline's defaults (§4.3): the tween options, typed as on the tween,
 * so the editor knows each. Any other key, a property name too, is a build
 * error, and an object literal with one does not compile.
 */
export interface TimelineDefaults extends TweenOptions {
  /**
   * Not a default: a tween reads keyframes from its own vars (§4.3), so any
   * value is refused. The type refuses `undefined` only under
   * `exactOptionalPropertyTypes`; without it an optional `never` field takes
   * `undefined`, which `timeline()` still refuses.
   */
  keyframes?: never;
}

type Entry =
  | { readonly kind: 'anim'; readonly node: Node; readonly at: number }
  | { readonly kind: 'marker'; readonly node: Node; readonly at: number }
  | { readonly kind: 'label'; readonly name: string; readonly at: number };

interface State {
  readonly parent: State | null;
  readonly entry: Entry | null;
  /** The latest end so far; `Infinity` once an entry is endless. */
  readonly end: number;
  /** Start and end of the last tween or animation added. */
  readonly last: { start: number; end: number } | null;
  readonly defaults: TimelineDefaults;
}

/**
 * A timeline (§4). It is a builder until it is first used: each
 * call appends an entry, O(1), and returns the same timeline. Reading its
 * `node` (placing it, `add()` into another timeline, a combinator) freezes
 * it, and from then on a call that would change it is a build error. What
 * was placed is the immutable tree (R2). `clone()` gives an unfrozen copy
 * that shares the entries. A timeline is an animation (§4).
 */
export class Timeline extends Animation {
  #state: State;
  #node: Node | undefined;
  /** What used it first; undefined while it can still change. */
  #usedBy: string | undefined;

  constructor(state: State) {
    super();
    this.#state = state;
  }

  /** Reading it freezes the timeline (§4). */
  get node(): Node {
    this.#usedBy ??= 'reading its node';
    return this[peek]();
  }

  /**
   * The tree, without freezing: a combinator checks it before it commits
   * (§4). Cached until the next change.
   */
  [peek](): Node {
    if (this.#node === undefined) {
      const entries: Entry[] = [];
      for (let s: State | null = this.#state; s; s = s.parent) {
        if (s.entry && s.entry.kind !== 'label') entries.push(s.entry);
      }
      entries.reverse();
      this.#node = Object.freeze(
        parNode(
          entries.map((e) => {
            const node = (e as { node: Node }).node;
            return e.at === 0 ? node : atNode(e.at, node);
          })
        )
      );
    }
    return this.#node;
  }

  /** Does not freeze it: durations are static (R9). */
  override get duration(): number {
    return this.#state.end;
  }

  [usedBy](what: string): void {
    this.#usedBy ??= what;
  }

  /**
   * A new timeline with this one's entries, labels, positions and
   * defaults, not frozen, whether this one is or not. It shares the
   * entries (immutable), so it costs O(1).
   */
  clone(): Timeline {
    return new Timeline(this.#state);
  }

  /** A build error unless the timeline can still change. */
  #open(what: string): void {
    if (this.#usedBy === undefined) return;
    throw buildError(
      `${what}: this timeline cannot change: ${this.#usedBy} froze it ` +
        '(a timeline freezes when it is first used). Build the timeline ' +
        'in the hook that returns it, or clone() it and change the clone.'
    );
  }

  #label(name: string): number | undefined {
    for (let s: State | null = this.#state; s; s = s.parent) {
      if (s.entry?.kind === 'label' && s.entry.name === name) return s.entry.at;
    }
    return undefined;
  }

  #resolve(position: Position | undefined, what: string): number {
    const { end, last } = this.#state;
    const fromEnd = (): number => {
      if (end === Infinity) {
        throw buildError(
          `${what}: a position after an endless entry is not allowed`
        );
      }
      return end;
    };
    let t: number;
    if (position === undefined) {
      t = fromEnd();
    } else if (typeof position === 'number') {
      if (!Number.isFinite(position) || position < 0) {
        throw buildError(
          `${what}: position ${position} must be a finite number >= 0`
        );
      }
      t = position;
    } else if (typeof position === 'string') {
      const str = position.trim();
      const bad = () =>
        buildError(`${what}: cannot read position ${JSON.stringify(position)}`);
      let head: string;
      let rest: string;
      if (str[0] === '<' || str[0] === '>') {
        head = str[0];
        rest = str.slice(1);
      } else {
        const i = str.search(/[+-]=/);
        head = i < 0 ? str : str.slice(0, i);
        rest = i < 0 ? '' : str.slice(i);
      }
      let offset = 0;
      if (rest !== '') {
        const m = /^([+-])=\s*((?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i.exec(
          rest
        );
        if (!m) throw bad();
        offset = (m[1] === '-' ? -1 : 1) * Number(m[2]);
      }
      let base: number;
      if (head === '<') {
        base = last ? last.start : 0;
      } else if (head === '>') {
        if (last && last.end === Infinity) {
          throw buildError(
            `${what}: '>' after an endless entry is not allowed`
          );
        }
        base = last ? last.end : 0;
      } else if (head === '') {
        if (rest === '') throw bad();
        base = fromEnd();
      } else {
        const at = this.#label(head);
        if (at === undefined) {
          throw buildError(`${what}: unknown label ${JSON.stringify(head)}`);
        }
        base = at;
      }
      t = base + offset;
    } else {
      throw buildError(`${what}: position must be a number or a string`);
    }
    if (!(t >= 0)) {
      throw buildError(
        `${what}: position ${JSON.stringify(position)} is before 0`
      );
    }
    return t;
  }

  /** Appends `entry`. Checked first: every call that throws changes nothing. */
  #with(entry: Entry): Timeline {
    const s = this.#state;
    let end = s.end;
    let last = s.last;
    if (entry.kind !== 'label') {
      const d = entry.node.d;
      end = Math.max(end, entry.at + d);
      if (entry.kind === 'anim') last = { start: entry.at, end: entry.at + d };
    }
    this.#state = { parent: s, entry, end, last, defaults: s.defaults };
    this.#node = undefined;
    return this;
  }

  #tween(
    mode: 'to' | 'from' | 'fromTo' | 'set',
    targets: Targets,
    vars: TweenVars,
    fromVars: Record<string, unknown> | undefined,
    position: Position | undefined
  ): Timeline {
    this.#open(mode);
    const at = this.#resolve(position, mode);
    const node = lowerTween(
      mode,
      targets,
      vars,
      fromVars,
      this.#state.defaults
    );
    return this.#with({ kind: 'anim', node, at });
  }

  /** Tween to the values in `vars`; starts are captured (R4). */
  to(targets: Targets, vars: TweenVars, position?: Position): Timeline {
    return this.#tween('to', targets, vars, undefined, position);
  }

  /** Tween from the values in `vars` to the baseline-or-captured value. */
  from(targets: Targets, vars: TweenVars, position?: Position): Timeline {
    return this.#tween('from', targets, vars, undefined, position);
  }

  /** Both ends given; options go in `toVars`. */
  fromTo(
    targets: Targets,
    fromVars: Record<string, unknown>,
    toVars: TweenVars,
    position?: Position
  ): Timeline {
    this.#open('fromTo');
    checkObject(fromVars, 'fromTo: fromVars');
    return this.#tween('fromTo', targets, toVars, fromVars, position);
  }

  /** A zero-length tween. */
  set(targets: Targets, vars: TweenVars, position?: Position): Timeline {
    return this.#tween('set', targets, vars, undefined, position);
  }

  /**
   * Nest any animation, timelines included. A timeline added is frozen
   * (§4): changing it later would not change this one.
   */
  add(anim: Animation, position?: Position): Timeline {
    this.#open('add');
    if (!(anim instanceof Animation)) {
      throw buildError('add: expected an animation');
    }
    if (anim === this) {
      throw buildError(
        'add: a timeline cannot be added to itself; add a clone() of it'
      );
    }
    const at = this.#resolve(position, 'add');
    // Read last, so a call that throws freezes nothing.
    const node = nodeOf(anim, 'add() into another timeline');
    return this.#with({ kind: 'anim', node, at });
  }

  /** Name a time. */
  label(name: string, position?: Position): Timeline {
    this.#open('label');
    if (typeof name !== 'string' || name === '' || /^[<>]|[+-]=/.test(name)) {
      throw buildError(
        `label: ${JSON.stringify(name)} is not a usable label name`
      );
    }
    const at = this.#resolve(position, 'label');
    return this.#with({ kind: 'label', name, at });
  }

  /** A marker (§5.8). */
  marker(name: string, data?: unknown, position?: Position): Timeline {
    this.#open('marker');
    if (typeof name !== 'string')
      throw buildError('marker: name must be a string');
    const at = this.#resolve(position, 'marker');
    return this.#with({ kind: 'marker', node: markerNode(name, data), at });
  }
}

export interface TimelineOptions {
  defaults?: TimelineDefaults;
}

/**
 * An empty timeline. `defaults` apply to every tween added to it; they are
 * read from an own enumerable key, checked here, by a tween's rules, and
 * `null` is not unset (§4.3); they hold tween options alone. Any other own
 * enumerable key of the options is refused.
 */
export function timeline(options: TimelineOptions = {}): Timeline {
  checkObject(options, 'timeline: options');
  // The key checked before its value is read, which comes from its own
  // descriptor (ownCopy).
  const o = ownOptions('timeline', options, ['defaults']);
  // checkDefaults gives a copy of no prototype; a spread would give it
  // Object.prototype back, and with it any inherited option.
  const defaults = Object.freeze(checkDefaults(o.defaults));
  return new Timeline({
    parent: null,
    entry: null,
    end: 0,
    last: null,
    defaults,
  });
}
