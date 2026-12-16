import {
  absent,
  type CapturedKeywords,
  type EndSpec,
  type Fill,
  type Node,
  type RawValue,
  type TrackSpec,
} from './anim.ts';
import {
  APPENDED_COMPONENTS,
  asWritten,
  cssAccepts,
  chanOnElement,
  expandShorthand,
  longhandsOf,
  parseAttribute,
  parseOrWritten,
  readChannel,
  readDecl,
  resolveCssValue,
  resolveProperty,
  TRANSFORM_COMPONENTS,
  type Channel,
  type ChannelKind,
  type Decl,
  type PropertyTarget,
} from './channels.ts';
import { warpForward, warpInverse } from './ease.ts';
import {
  bindError,
  cutText,
  describeTarget,
  shownText,
  shownValue,
  TempoError,
  thrownMessage,
} from './errors.ts';
import { valueCheck } from './keys.ts';
import { nextUp } from './clock.ts';
import {
  copyAt,
  endsFrom,
  finishStack,
  keywordKey,
  stack,
  type EvalContext,
  type Item,
} from './evaluate.ts';
import {
  PathTimes,
  type BEnd,
  type MorphBinding,
  type MorphCheck,
  type MorphSlot,
  type BNode,
  type BPart,
  type BRepeat,
  type BReverse,
  type BTrack,
  type CaptureSlot,
  type Period,
  type Placement,
  type WrapInfo,
} from './model.ts';
import { capturedKey, endOrigin, FROM_DEFAULTS, isRelative } from './tween.ts';
import {
  ABSENT_VALUE,
  addable,
  addsTo,
  arcFlagsDiffer,
  arcFlagsWhose,
  mismatchHint,
  compatible,
  pathCommandsDiffer,
  finiteValue,
  fmt,
  formatInCalc,
  formatValue,
  interpolate,
  isAbsent,
  isAngleUnit,
  mappedValue,
  neutral,
  isBeyond,
  num,
  markBeyond,
  offsetValue,
  parseString,
  identEnd,
  parseValue,
  trimValue,
  withoutText,
  withPathRead,
  withPrecision,
  type Value,
} from './values.ts';
import { cssValue, objectWritten } from './writer.ts';

/**
 * Binding (§5.4.1, §5.5): resolves targets, properties and function values,
 * parses values, reads baselines at the first bind of a channel in the
 * period, and works out every capture's moment. Nothing is kept on error:
 * new channels and declarations are collected and committed by the caller.
 */
export interface BindContext {
  readonly period: Period;
  readonly strict: boolean;
  readonly newChans: Map<object, Map<string, Channel>>;
  readonly newDecls: Map<object, Map<string, Decl>>;
  readonly created: { chans: Channel[]; decls: Decl[] };
  nextPart: number;
  nextMarker: number;
  readonly parts: BPart[];
  /** Function ends resolved in this bind, per target: an end shared by two keyframe segments, or by two uses of one animation, is resolved once. */
  readonly ends: Map<EndSpec, Map<object, Resolved>>;
  /** The absolute end of a segment with a relative end and an authored start, per channel: the start of the next array keyframe segment (§4.3). */
  readonly segEnds: Map<EndSpec, Map<Channel, Value>>;
  /** An array keyframe chain under a default compose: 'add', read once per target in this bind and shared by its segments (chainOf). */
  readonly chains: Map<readonly EndSpec[], Map<object, ChainRead>>;
  /**
   * Page checks that passed in this bind and whose answer cannot differ
   * between targets (#1), keyed by all the check reads (the property, the
   * written text, the track's options), so a CSS track's ends are checked
   * for its first target, not for each. Kept per document of the targets:
   * cssAccepts asks the global document today, and a check that asks the
   * target's page would stay per document. The value is whether the values
   * round, else true. A failed check throws, so only passes are kept.
   */
  readonly passed: Map<Document, Map<string, boolean>>;
  /**
   * Value maps whose values between the ends were probed in this bind:
   * once per track, for its first CSS target (§5.3.3), not only for target
   * 0, which may be a plain object. Nested by the track's key, one level a
   * part (mapProbeOnce).
   */
  readonly mapProbed: ProbeKeys;
}

/** Nested maps, one level for each part of a key: a lookup is a get per part. */
type ProbeKeys = Map<unknown, ProbeKeys>;

function passedIn(ctx: BindContext, doc: Document): Map<string, boolean> {
  let m = ctx.passed.get(doc);
  if (!m) ctx.passed.set(doc, (m = new Map()));
  return m;
}

/** A value map's unit, as the spec's own property: never one on Object.prototype. */
const unitOf = (spec: TrackSpec): string | undefined =>
  Object.hasOwn(spec, 'unit') ? spec.unit : undefined;

/**
 * Whether this target is the first of its track to reach a value map's
 * probe in this bind, and marks it. The key is both ends as every target of
 * the track shares them (a function end's per-target copy by the end it was
 * copied from, endOrigin), the property, the number of targets, the map,
 * the unit, compose and the precision the values are written with. Each of
 * tempo's tweens makes its own ends, so two tweens are two tracks even when
 * they share their function ends, and the same tween placed twice is one; a
 * tree built by hand that reuses both end objects with another property,
 * target count, map or precision is still another track.
 * The count is the same for every target of one tween, so it splits none.
 */
function mapProbeOnce(ctx: BindContext, spec: TrackSpec): boolean {
  const key = [
    endOrigin(spec.start),
    endOrigin(spec.end),
    spec.prop,
    spec.count,
    spec.map,
    unitOf(spec),
    spec.compose,
    spec.precision,
  ];
  let level = ctx.mapProbed;
  let first = false;
  for (const k of key) {
    let next = level.get(k);
    if (next === undefined) {
      level.set(k, (next = new Map()));
      first = true;
    }
    level = next;
  }
  return first;
}

/**
 * Whether an end reads the same for every target: a written number or a
 * string with no `var()` or `currentColor`, which resolve on the target, or
 * no written value. A function value can give each target its own.
 */
function sameForAll(e: EndSpec): boolean {
  if (e.kind !== 'raw') return true;
  return (
    e.raw === absent ||
    typeof e.raw === 'number' ||
    (typeof e.raw === 'string' && !/currentcolor|var\(/i.test(e.raw))
  );
}

// Ends that carry no data are shared by every part.
const CAPTURED: BEnd = { k: 'c' };
const NO_START: BEnd = { k: 'none' };

// Channel sets are shared: a period's channels come back in every
// placement on them (a ticker updated for an hour), so a node's set is
// interned by its contents rather than made per node (memory per bound part).
const NO_CHANS: ReadonlySet<Channel> = new Set();
const chanIds = new WeakMap<Channel, number>();
let nextChanId = 0;
const interned = new WeakMap<Channel, Map<string, ReadonlySet<Channel>>>();

function chanId(c: Channel): number {
  let id = chanIds.get(c);
  if (id === undefined) chanIds.set(c, (id = nextChanId++));
  return id;
}

/** The one set with these channels. */
function chanSet(chans: Iterable<Channel>): ReadonlySet<Channel> {
  const list = [...new Set(chans)];
  if (list.length === 0) return NO_CHANS;
  list.sort((a, b) => chanId(a) - chanId(b));
  const key = list.map(chanId).join(',');
  let byKey = interned.get(list[0]!);
  if (!byKey) interned.set(list[0]!, (byKey = new Map()));
  let s = byKey.get(key);
  if (!s) byKey.set(key, (s = new Set(list)));
  return s;
}

function union(nodes: readonly BNode[]): ReadonlySet<Channel> {
  // Most often one child writes every channel the others write.
  let widest: ReadonlySet<Channel> = NO_CHANS;
  for (const n of nodes) if (n.chans.size > widest.size) widest = n.chans;
  if (nodes.every((n) => [...n.chans].every((c) => widest.has(c))))
    return widest;
  return chanSet(nodes.flatMap((n) => [...n.chans]));
}

export function bindTree(node: Node, ctx: BindContext): BNode {
  const root = bindNode(node, false, ctx);
  assignSlots(root);
  return root;
}

/** `inWrap`: inside a repeat, loop or reverse, where captures resolve in a virtual run. */
function bindNode(node: Node, inWrap: boolean, ctx: BindContext): BNode {
  switch (node.kind) {
    case 'track':
      return bindTrack(node.spec, node.s, node.e, inWrap, ctx, node.hold);
    case 'marker':
      return {
        kind: 'marker',
        name: node.name,
        data: node.data,
        t: node.t,
        id: ctx.nextMarker++,
        d: node.d,
        lead: node.lead,
        chans: NO_CHANS,
      };
    case 'hold':
      return { kind: 'hold', d: node.d, lead: node.lead, chans: NO_CHANS };
    case 'seq': {
      const children = node.children.map((c) => bindNode(c, inWrap, ctx));
      return {
        kind: 'seq',
        children,
        offsets: node.offsets,
        d: node.d,
        lead: node.lead,
        chans: union(children),
      };
    }
    case 'par': {
      const children = node.children.map((c) => bindNode(c, inWrap, ctx));
      return {
        kind: 'par',
        children,
        d: node.d,
        lead: node.lead,
        chans: union(children),
      };
    }
    case 'at': {
      const child = bindNode(node.child, inWrap, ctx);
      return {
        kind: 'at',
        offset: node.offset,
        child,
        d: node.d,
        lead: node.lead,
        chans: child.chans,
      };
    }
    case 'repeat': {
      const child = bindNode(node.child, true, ctx);
      return {
        kind: 'repeat',
        child,
        k: node.k,
        yoyo: node.yoyo,
        gap: node.gap,
        wrap: null,
        d: node.d,
        lead: node.lead,
        chans: child.chans,
      };
    }
    case 'reverse': {
      const child = bindNode(node.child, true, ctx);
      return {
        kind: 'reverse',
        child,
        wrap: null,
        d: node.d,
        lead: node.lead,
        chans: child.chans,
      };
    }
    case 'speed': {
      const child = bindNode(node.child, inWrap, ctx);
      return {
        kind: 'speed',
        child,
        f: node.f,
        d: node.d,
        lead: node.lead,
        chans: child.chans,
      };
    }
    case 'warp': {
      const child = bindNode(node.child, inWrap, ctx);
      return {
        kind: 'warp',
        child,
        D: node.D,
        ease: node.ease,
        d: node.d,
        lead: node.lead,
        chans: child.chans,
      };
    }
  }
}

// Capture moments (§5.4.3). Each capturing part gets the exact local time of
// every node on its way down from the root at its capture moment. They are
// worked out from the track's start upwards, so the descent finds the track
// started at its own start, whatever rounding mapping down would do.

/** An ancestor and the index of the child taken. */
type Anc = { readonly node: BNode; readonly index: number };

/** A time in the child's frame mapped up to the ancestor's (copy 0 of a repeat). */
function upStep(a: Anc, t: number): number {
  const n = a.node;
  switch (n.kind) {
    case 'seq':
      return t + n.offsets[a.index]!;
    case 'at':
      return t + n.offset;
    case 'speed':
      return t / n.f;
    case 'warp':
      return warpInverse(t, n.D, n.ease, n.child.d);
    case 'reverse':
      return n.d - t;
    default:
      return t;
  }
}

/** A time in the ancestor's frame mapped down to the child's. */
function downStep(a: Anc, t: number): number {
  const n = a.node;
  switch (n.kind) {
    case 'seq':
      return t - n.offsets[a.index]!;
    case 'at':
      return t - n.offset;
    case 'speed':
      return t * n.f;
    case 'warp':
      return warpForward(t, n.D, n.ease, n.child.d);
    case 'reverse':
      return n.d - t;
    default:
      return t;
  }
}

function cutOf(n: BNode): number | null {
  return n.kind === 'at' && n.offset < 0 ? -n.offset : null;
}

/**
 * The capture moment of local time `s` of `target` below the ancestors
 * `anc` (root first): never before the placement's start, nor before a
 * start cut above. Returns the placement-local moment and every node's local
 * time at it.
 */
function descend(
  anc: readonly Anc[],
  target: BNode,
  s: number
): { m: number; along: PathTimes } {
  const k = anc.length;
  // Upwards from s; a start cut clamps its own time at 0.
  const up: number[] = new Array<number>(k + 1);
  const clamped: boolean[] = new Array<boolean>(k).fill(false);
  up[k] = s;
  for (let j = k - 1; j >= 0; j--) {
    let v = upStep(anc[j]!, up[j + 1]!);
    if (cutOf(anc[j]!.node) !== null && v < 0) {
      v = 0;
      clamped[j] = true;
    }
    up[j] = v;
  }
  // Downwards: exact while nothing is clamped, else mapped down from above.
  const along: (BNode | number)[] = [];
  let t = Math.max(0, up[0]!);
  let exact = t === up[0];
  const m = t;
  for (let j = 0; j < k; j++) {
    const a = anc[j]!;
    along.push(a.node, t);
    if (exact && !clamped[j]) {
      t = up[j + 1]!;
    } else {
      exact = false;
      let v = Math.max(up[j + 1]!, downStep(a, t));
      const cut = cutOf(a.node);
      if (cut !== null) v = Math.max(v, cut);
      t = v;
    }
  }
  along.push(target, t);
  return { m, along: new PathTimes(along) };
}

function assignSlots(root: BNode): void {
  const infos = new Map<BNode, WrapInfo>();
  const anc: Anc[] = [];
  const visit = (node: BNode): void => {
    if (node.kind === 'track') {
      // Every part of a track captures at the same moment, so they share it.
      let slot: CaptureSlot | null = null;
      for (const part of node.parts) {
        if (part.needsCapture) part.slot = slot ??= slotOf(node, anc, infos);
      }
      return;
    }
    const kids =
      node.kind === 'seq' || node.kind === 'par'
        ? node.children
        : 'child' in node
          ? [node.child]
          : [];
    kids.forEach((c, index) => {
      anc.push({ node, index });
      visit(c);
      anc.pop();
    });
  };
  visit(root);
}

function slotOf(
  track: BTrack,
  anc: readonly Anc[],
  infos: Map<BNode, WrapInfo>
): CaptureSlot {
  const w = anc.findIndex(
    (a) => a.node.kind === 'repeat' || a.node.kind === 'reverse'
  );
  if (w < 0) {
    const { m, along } = descend(anc, track, track.s);
    return { kind: 'direct', mLocal: m, along };
  }
  const wrapper = anc[w]!.node as BRepeat | BReverse;
  let info = infos.get(wrapper);
  if (!info) {
    const { m, along } = descend(anc.slice(0, w), wrapper, 0);
    info = { wLocal: m, wIn: along.get(wrapper)!, node: wrapper, along };
    infos.set(wrapper, info);
    wrapper.wrap = info;
  }
  // The inner start: copy 0 of every repeat, reverses reflected.
  const along: (BNode | number)[] = [];
  let u = track.s;
  along.push(track, u);
  for (let j = anc.length - 1; j > w; j--) {
    u = upStep(anc[j]!, u);
    along.push(anc[j]!.node, u);
  }
  return {
    kind: 'wrapper',
    wrap: info,
    uInner: u,
    along: new PathTimes(along),
  };
}

/**
 * Refuses a channel whose answer for the target (element or plain object)
 * differs from `other`'s, a channel the target already has in the period.
 */
function checkAnswer(
  target: object,
  name: string,
  element: boolean,
  other: Channel | undefined
): void {
  if (other && chanOnElement(other) !== element) {
    const was = element ? 'a plain object' : 'an element';
    const is = element ? 'an element' : 'a plain object';
    throw bindError(
      `${describeTarget(target, element)} ${name}: an earlier build placed in this period gave the target as ${was}, this one as ${is}`
    );
  }
}

/**
 * Checks the channels a bind staged against the period again, as the bind
 * commits (§4.3). A function value or map may call place() during the
 * bind, and that placement commits first, after channelOf checked the
 * staged channels against the period without it; so a second answer for a
 * target is refused here, before anything is committed.
 */
export function recheckAnswers(ctx: BindContext): void {
  for (const [target, m] of ctx.newChans) {
    const bound = ctx.period.targets.get(target)?.chans;
    const other = bound?.values().next().value;
    const first = m.entries().next().value;
    if (!other || !first) continue;
    checkAnswer(target, first[0], chanOnElement(first[1]), other);
  }
}

function channelOf(
  ctx: BindContext,
  target: object,
  name: string,
  kind: ChannelKind
): Channel {
  const fresh = ctx.newChans.get(target);
  const bound = ctx.period.targets.get(target)?.chans;
  const known = fresh?.get(name) ?? bound?.get(name);
  // One answer per target in a period (§4.3): a channel's kind keeps the
  // answer of the build that bound it, and the target's channels agree, so
  // any one of them gives the period's answer. A build that answered
  // otherwise for the object (its prototype, or the Element constructor,
  // changed between the builds) is refused, so a write, the connectivity
  // check (program.ts) and the transform checks below see one answer.
  const other =
    known ?? fresh?.values().next().value ?? bound?.values().next().value;
  checkAnswer(target, name, kind !== 'object', other);
  if (known) return known;
  let declKey: string;
  let declProp: string;
  switch (kind) {
    case 'transform':
      declKey = TRANSFORM_COMPONENTS[name]!.decl;
      declProp = declKey;
      break;
    case 'attr':
      declKey = name;
      declProp = name.slice(5);
      break;
    case 'text':
      declKey = 'text';
      declProp = 'text';
      break;
    default:
      declKey = kind === 'object' ? `prop:${name}` : name;
      declProp = name;
  }
  // A raw transform and appended components on one target conflict (§5.3.2).
  const has = (n: string) =>
    ctx.newChans.get(target)?.has(n) ||
    ctx.period.targets.get(target)?.chans.has(n);
  if (kind === 'css' && name === 'transform' && APPENDED_COMPONENTS.some(has)) {
    throw bindError(
      `${describeTarget(target, true)} transform: a transform track and rotateX, rotateY, skewX or skewY on one target`
    );
  }
  if (kind === 'transform' && declKey === 'transform' && has('transform')) {
    throw bindError(
      `${describeTarget(target, true)} ${name}: a transform track and ${name} on one target`
    );
  }
  let decl =
    ctx.newDecls.get(target)?.get(declKey) ??
    ctx.period.targets.get(target)?.decls.get(declKey);
  if (!decl) {
    decl = readDecl(target, declKey, kind, declProp);
    let m = ctx.newDecls.get(target);
    if (!m) ctx.newDecls.set(target, (m = new Map()));
    m.set(declKey, decl);
    ctx.created.decls.push(decl);
  }
  const chan = readChannel(target, name, kind, decl);
  if (kind === 'object') {
    // Every baseline read from the object goes through its value check
    // (§5.3.1).
    const v = (target as Record<string, unknown>)[name];
    if (
      typeof v === 'number' ||
      typeof v === 'string' ||
      (typeof v === 'boolean' && chan.discrete)
    )
      checkValue(target, name, v);
  }
  let m = ctx.newChans.get(target);
  if (!m) ctx.newChans.set(target, (m = new Map()));
  m.set(name, chan);
  ctx.created.chans.push(chan);
  return chan;
}

type Resolved = string | number | boolean | typeof absent | undefined;

/**
 * A plain object's value check (`acceptsValue`, §5.3.1): a throw is a bind
 * error with the thrown error as `cause`. Only an object channel is
 * checked, so the target is described as an object.
 */
function checkValue(
  target: object,
  prop: string,
  value: string | number | boolean
): void {
  const check = valueCheck(target);
  if (!check) return;
  try {
    check(prop, value);
  } catch (e) {
    throw bindError(
      `${describeTarget(target, false)} ${prop}: ${JSON.stringify(value)} is refused: ${thrownMessage(e)}`,
      { cause: e }
    );
  }
}

/**
 * A relative value over a captured start, as the capture resolves it at
 * place() (§5.3.1): checked as a resolved authored value is.
 */
export function checkResolved(target: object, chan: Channel, v: Value): void {
  if (!valueCheck(target)) return;
  // A relative value has no authored type: only what is written.
  checkValue(target, chan.name, objectWritten(chan, v));
}

/** A resolved value with no authored form: a number as a number. */
function checkedForm(v: Value): string | number | boolean {
  if (v.type === 'number' && !v.format) return v.n;
  if (v.type === 'discrete') return v.v;
  return formatValue(v);
}

/**
 * A plain object's value as authored (resolved), and, when the writer
 * writes it in another form (a number over a string baseline is written
 * as a string), that form too (§5.3.1).
 */
function checkObject(
  target: object,
  chan: Channel,
  authored: string | number | boolean,
  v: Value
): void {
  checkValue(target, chan.name, authored);
  const written = objectWritten(chan, v);
  if (written !== authored) checkValue(target, chan.name, written);
}

function resolveEnd(
  end: EndSpec,
  spec: TrackSpec,
  target: object,
  ctx: BindContext
): Resolved {
  if (end.kind !== 'raw') return undefined;
  // Only a function can give two answers; a literal needs no cache.
  if (typeof end.raw !== 'function') return call(end.raw, spec, target);
  let byTarget = ctx.ends.get(end);
  if (byTarget === undefined) ctx.ends.set(end, (byTarget = new Map()));
  if (byTarget.has(target)) return byTarget.get(target);
  const v = call(end.raw, spec, target);
  byTarget.set(target, v);
  return v;
}

/**
 * An array keyframe chain under a default compose: 'add' (§4.3), as its
 * segments decide it: its ends, each resolved once, whether one is
 * relative, and what the segments ask of the chain, kept so each is asked
 * once per target, not once per segment.
 */
interface ChainRead {
  readonly raws: readonly Resolved[];
  readonly relative: boolean;
  /** On a shorthand: an end that fills in a part, as fillsIn says, once asked. */
  fillsIn?: string | null;
  /** Per channel: whether every value the chain would add there adds. */
  readonly adds: Map<string, boolean>;
}

function chainOf(
  ends: readonly EndSpec[],
  spec: TrackSpec,
  target: object,
  ctx: BindContext
): ChainRead {
  let byTarget = ctx.chains.get(ends);
  if (byTarget === undefined) ctx.chains.set(ends, (byTarget = new Map()));
  let read = byTarget.get(target);
  if (read === undefined) {
    const raws = ends.map((e) => resolveEnd(e, spec, target, ctx));
    read = {
      raws,
      relative: raws.some((r) => r !== undefined && isRelative(r)),
      adds: new Map(),
    };
    byTarget.set(target, read);
  }
  return read;
}

function call(
  raw: RawValue | undefined,
  spec: TrackSpec,
  target: object
): Resolved {
  if (typeof raw === 'number' && !Number.isFinite(raw)) {
    throw bindError(
      `${describeTarget(target, spec.element)} ${spec.prop}: ${raw} is not a finite number`
    );
  }
  if (typeof raw === 'function') {
    const v = raw(target, spec.index, spec.count);
    // On an element a mistyped ease (`eas: back(1.7)`) is called as a
    // function value and fails here, before the page is asked, so the hint
    // goes on this error. No CSS property is a near miss (keyframeHint). On
    // an object, resolveHinted has already hinted where the property is
    // missing, and a property the object holds gets no hint.
    const hint = spec.element ? keyframeHint(spec) : '';
    // absent is checked where it may go (checkAbsent).
    if (
      typeof v !== 'string' &&
      typeof v !== 'number' &&
      typeof v !== 'boolean' &&
      v !== absent
    ) {
      throw bindError(
        `${describeTarget(target, spec.element)} ${spec.prop}: a function value returned ${shownValue(v)}${hint}`
      );
    }
    if (typeof v === 'number' && !Number.isFinite(v)) {
      throw bindError(
        `${describeTarget(target, spec.element)} ${spec.prop}: a function value returned ${v}, which is not a finite number${hint}`
      );
    }
    return v;
  }
  return raw;
}

/** Parses one endpoint for a channel, checking it against the page. */
function parseFor(
  chan: Channel,
  raw: string | number | boolean,
  spec: TrackSpec,
  relativeAmount: boolean,
  checked = false
): Value {
  const v = parseRaw(chan, raw, spec, relativeAmount, checked);
  if (!finiteValue(v)) {
    throw bindError(
      `${describeTarget(chan.target, chanOnElement(chan))} ${spec.prop}: ${JSON.stringify(raw)} is not a finite number`
    );
  }
  return v;
}

/**
 * Names that are a near miss of an object keyframe's options beyond their
 * edit distance (§4.3). A `Map`, so a key such as `constructor` or
 * `__proto__` finds nothing of `Object.prototype`.
 */
const KEYFRAME_NEAR: ReadonlyMap<string, 'ease' | 'duration'> = new Map([
  ['easing', 'ease'],
  ['dur', 'duration'],
]);

/** The optimal string alignment distance: edits, a swap of neighbours one. */
function editDistance(a: string, b: string): number {
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    d.push([i]);
    for (let j = 1; j <= b.length; j++) {
      if (i === 0) {
        d[0]!.push(j);
        continue;
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, d[i - 2]![j - 2]! + 1);
      }
      d[i]!.push(v);
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * For a property from an object keyframe whose name is a near miss of the
 * keyframe's ease or duration, the hint that ends its unknown-property bind
 * error (§4.3): `ease` for a name one edit from it (case aside) or
 * `easing`, with a string or function value; `duration` for a name one or
 * two edits from it or `dur`, with a number value. No CSS property is such a
 * near miss (none of Chromium's, which e2e/tempo.spec.ts checks in 158 and
 * 115), so on an element the error means the page knows no such property.
 */
function keyframeHint(spec: TrackSpec): string {
  if (!spec.keyframe || spec.end.kind !== 'raw') return '';
  const name = spec.prop.toLowerCase();
  // A long name is no near miss; this also bounds the distance's work.
  if (name.length > 10) return '';
  const raw = spec.end.raw;
  let option = KEYFRAME_NEAR.get(name);
  if (option === undefined) {
    if (editDistance(name, 'ease') <= 1) option = 'ease';
    else if (editDistance(name, 'duration') <= 2) option = 'duration';
  }
  const fits =
    option === 'ease'
      ? typeof raw === 'string' || typeof raw === 'function'
      : option === 'duration' && typeof raw === 'number';
  if (!fits) return '';
  return `; did you mean the keyframe's ${option}?`;
}

/**
 * Parses an end for a channel. `checked`: the page has taken this text for
 * this property in this bind, for another target (BindContext.passed).
 */
function parseRaw(
  chan: Channel,
  raw: string | number | boolean,
  spec: TrackSpec,
  relativeAmount: boolean,
  checked = false
): Value {
  const where = `${describeTarget(chan.target, chanOnElement(chan))} ${spec.prop}`;
  const el = chan.target as Element;
  switch (chan.kind) {
    case 'text':
      if (typeof raw === 'number') {
        return { type: 'number', n: raw, format: spec.format ?? Math.round };
      }
      return { type: 'discrete', v: raw, text: String(raw) };
    case 'transform': {
      const v = parseValue(
        typeof raw === 'string' ? resolveCssValue(el, raw) : raw,
        chan.parse
      );
      const ok =
        (chan.parse === 'length' && v.type === 'length') ||
        (chan.parse === 'angle' && v.type === 'angle') ||
        (chan.parse === 'number' && v.type === 'number');
      if (!ok || typeof raw === 'boolean') {
        throw bindError(
          `${where}: ${JSON.stringify(raw)} is not a ${chan.parse === 'number' ? 'number' : chan.parse}`
        );
      }
      return v;
    }
    case 'object':
      // A discrete property's value is kept as written (§5.3.1).
      if (chan.discrete) return asWritten(raw);
      // Discrete where its numbers overflow; a relative amount is a
      // number, so parseFor() refuses an overflow.
      if (typeof raw === 'string') {
        return relativeAmount
          ? parseString(raw, spec.srgb)
          : parseOrWritten(raw, spec.srgb, true);
      }
      return parseValue(raw, 'generic');
    case 'attr':
      // Written as given, and discrete where its numbers overflow; a
      // relative amount is a number, so parseFor() refuses an overflow.
      if (typeof raw === 'string') {
        return relativeAmount
          ? parseString(raw, spec.srgb)
          : parseAttribute(raw, spec.srgb);
      }
      return parseValue(raw, 'generic');
    case 'custom':
    case 'css': {
      if (typeof raw === 'boolean') {
        throw bindError(`${where}: ${raw} is not a CSS value`);
      }
      // An add delta is never written, only the sum, which goes down the
      // write chain (§5.3.4): the page need only accept it in calc().
      const accepts = (text: string) =>
        cssAccepts(chan.name, text) ||
        (spec.compose === 'add' && cssAccepts(chan.name, `calc(${text})`));
      if (typeof raw === 'number') {
        // The number as the track writes it, with its precision (§5.3.1).
        const w = fmt(raw, spec.precision);
        if (chan.kind === 'css' && !relativeAmount && !checked && !accepts(w)) {
          if (accepts(`${w}px`)) {
            throw bindError(`${where}: the bare number ${w} needs a unit`);
          }
          throw bindError(
            `${where}: the page does not accept ${w}${keyframeHint(spec)}`
          );
        }
        return { type: 'number', n: raw };
      }
      const str = resolveCssValue(el, raw);
      if (chan.kind === 'css' && !relativeAmount && !checked && !accepts(str)) {
        throw bindError(
          `${where}: unknown property, or the page does not accept ${JSON.stringify(raw)}${keyframeHint(spec)}`
        );
      }
      // A custom property's value is its text, so its numbers can
      // overflow: discrete then, as an attribute's (issue 1, item 118).
      return chan.kind === 'custom' && !relativeAmount
        ? parseOrWritten(str, spec.srgb)
        : parseString(str, spec.srgb);
    }
  }
}

/**
 * `resolveProperty`, with the keyframe hint on an object without the
 * property, own or inherited, as `resolveProperty` reads it (§4.3): the one
 * bind error there that says the name is unknown.
 */
function resolveHinted(t: object, spec: TrackSpec): PropertyTarget {
  try {
    return resolveProperty(t, spec.prop, spec.element);
  } catch (e) {
    const hint = keyframeHint(spec);
    if (hint && !spec.element && !(spec.prop in t) && e instanceof Error) {
      throw bindError(e.message + hint);
    }
    throw e;
  }
}

function parseEnd(
  chan: Channel,
  raw: Resolved,
  spec: TrackSpec,
  checked = false
): Value | { sign: 1 | -1; amount: Value } {
  if (raw === undefined) {
    throw bindError(
      `${describeTarget(chan.target, chanOnElement(chan))} ${spec.prop}: value is undefined`
    );
  }
  // Nothing to parse or check against the page (§4.3, issue 1, item 75).
  if (raw === absent) return ABSENT_VALUE;
  if (isRelative(raw)) {
    if (chan.discrete) {
      throw bindError(
        `${describeTarget(chan.target, chanOnElement(chan))} ${spec.prop}: ${JSON.stringify(raw)}: a relative value on a discrete property`
      );
    }
    const s = (raw as string).trim();
    const sign = s[0] === '-' ? -1 : 1;
    const amountRaw = s.slice(2).trim();
    const n = Number(amountRaw);
    const amount = parseFor(
      chan,
      amountRaw !== '' && Number.isFinite(n) ? n : amountRaw,
      spec,
      true
    );
    if (!addable(amount)) {
      throw bindError(
        `${describeTarget(chan.target, chanOnElement(chan))} ${spec.prop}: ${s} is not a relative number, length or angle`
      );
    }
    return { sign, amount };
  }
  return parseFor(chan, raw, spec, false, checked);
}

const NO_SLOT: CaptureSlot = {
  kind: 'direct',
  mLocal: 0,
  along: new PathTimes([]),
};

/**
 * Which ways a track fills (§5.4.4): a captured start never fills backwards
 * by request, and inside a wrapper resolves in its virtual run, then fills
 * backwards from W on (§5.4.3). A default fill's backward part acts where
 * `'auto'` fills backwards, and nowhere else (§4.3). Shared by plain, mapped
 * and morph tracks.
 */
function fillsOf(
  fill: Fill,
  start: BEnd,
  startCaptured: boolean,
  inWrap: boolean,
  where: string,
  byDefault = false
): { fwd: boolean; bwd: boolean } {
  const fwd = fill === 'auto' || fill === 'forwards' || fill === 'both';
  const askedBwd = fill === 'backwards' || fill === 'both';
  const explicitBwd = askedBwd && !byDefault;
  if (explicitBwd && startCaptured) {
    throw bindError(
      `${where}: fill: '${fill}' needs an authored start; a captured start never fills backwards`
    );
  }
  const autoBwd = fill === 'auto' || (askedBwd && byDefault);
  const resolved = startCaptured && inWrap && autoBwd;
  const bwd = explicitBwd || (autoBwd && start.k === 'v') || resolved;
  return { fwd, bwd };
}

/** Strict mode: a captured track needs a baseline set explicitly (§5.4.1). */
function checkStrict(
  ctx: BindContext,
  chan: Channel,
  needsCapture: boolean,
  where: string
): void {
  if (ctx.strict && needsCapture && !chan.explicit) {
    throw bindError(
      `${where}: strict: a captured track needs an inline, attribute or property baseline`
    );
  }
}

/**
 * Where `absent` may go (§4.3, issue 1, item 75), before any channel is
 * bound: a set's value on a CSS property, a custom property, an attribute,
 * or `translate`, `rotate` or `scale` whole, with no switch and no own
 * `compose: 'add'`. `start`: the from value is absent.
 */
function checkAbsent(
  spec: TrackSpec,
  prop: PropertyTarget,
  where: string,
  start: boolean
): void {
  if (start || spec.start.kind !== 'none') {
    throw bindError(
      `${where}: absent is a set's value; a tween's from, to and keyframes need values to interpolate`
    );
  }
  if (prop.kind === 'text') {
    throw bindError(
      `${where}: absent on text, which is no declaration or attribute to remove`
    );
  }
  if (prop.kind === 'object') {
    throw bindError(
      `${where}: absent on a plain object's property, which is no declaration or attribute to remove`
    );
  }
  if (spec.switchAt !== undefined) {
    throw bindError(
      `${where}: absent with switch; a set shows its value at its time`
    );
  }
  if (spec.compose === 'add' && !spec.composeDefault) {
    throw bindError(
      `${where}: absent with compose: 'add', which has nothing to add`
    );
  }
  if (prop.kind !== 'transform') return;
  if (APPENDED_COMPONENTS.includes(spec.prop)) {
    throw bindError(
      `${where}: absent on ${spec.prop}, which tempo appends to transform; absent takes translate, rotate and scale`
    );
  }
  const group = TRANSFORM_COMPONENTS[spec.prop]?.decl ?? spec.prop;
  if (group !== spec.prop) {
    throw bindError(
      `${where}: absent on ${spec.prop}; absent takes ${group} whole, as ${group}: absent`
    );
  }
  if (spec.withComponents) {
    throw bindError(
      `${where}: absent beside ${prop.names.length > 1 ? `${spec.prop}'s components` : spec.prop} in one set; ${spec.prop}: absent removes ${prop.names.join(', ')}`
    );
  }
}

/** Whether a part shows `absent`: a set's absent end. */
function absentEnd(p: BPart): boolean {
  return p.end.k === 'v' && isAbsent(p.end.v);
}

/**
 * `absent` on one channel (§4.3, issue 1, item 75): not on a transform
 * declaration the page had inline at bind, whose value under it tempo
 * cannot read.
 */
function checkAbsentChannel(chan: Channel, where: string): void {
  const r = chan.decl.restore;
  if (chan.kind === 'transform' && r.kind === 'style' && r.value !== null) {
    throw bindError(
      `${where}: absent on ${chan.decl.prop}, which the page sets inline (${shownText(r.value)}); tempo cannot read the value under an inline ${chan.decl.prop}, so absent is not supported there`
    );
  }
}

/** At most this many times where a stack can change are listed at bind. */
const STACK_TIMES_MAX = 10000;
/**
 * The work one placement's check may do (checkAddsOverAbsent), shared by
 * every channel and every earlier placement it lists: one step for each
 * node a search or a stack visits and each item a node's stack holds
 * (EvalContext.work). A step took 40 to 170 ns on the machine this was
 * measured on, so WORK_MAX of them about 0.2 to 0.9 s; that is a
 * measurement, not a bound. 100 adds take about 0.4 million, 300 adds or
 * 100 adds nested 40 deep about 3.5 million.
 */
interface Work {
  n: number;
}
const WORK_MAX = 5_000_000;
const WORK_WHY = `looking at them would take more than the ${WORK_MAX} steps tempo spends on one placement`;

/**
 * The first double in [-MAX_VALUE, MAX_VALUE] where `P` holds, for a `P`
 * that never goes from true back to false as its argument grows; null
 * where it holds at -MAX_VALUE already or not at MAX_VALUE. Searched from
 * `guess` outward, then by halving, down to two adjacent doubles.
 */
function firstTrue(P: (u: number) => boolean, guess: number): number | null {
  const MAX = Number.MAX_VALUE;
  if (P(-MAX) || !P(MAX)) return null;
  const g = Number.isFinite(guess) ? guess : 0;
  let step = Math.max(Math.abs(g) * Number.EPSILON, Number.MIN_VALUE);
  let lo: number;
  let hi: number;
  if (P(g)) {
    hi = g;
    lo = Math.max(g - step, -MAX);
    while (P(lo)) {
      hi = lo;
      step *= 2;
      lo = Math.max(g - step, -MAX);
    }
  } else {
    lo = g;
    hi = Math.min(g + step, MAX);
    while (!P(hi)) {
      lo = hi;
      step *= 2;
      hi = Math.min(g + step, MAX);
    }
  }
  for (;;) {
    const next = nextUp(lo);
    if (next >= hi) return hi;
    let mid = lo / 2 + hi / 2;
    if (!(mid > lo && mid < hi)) mid = next;
    if (P(mid)) hi = mid;
    else lo = mid;
  }
}

/**
 * How a node's local time follows the root's: `inn` computes it from a
 * root time with the same double arithmetic stack() uses on the way down,
 * so it never decreases (`dir` 1) or never increases (`dir` -1) as the root
 * time grows; `out` maps a local time back out, roughly, as a place to
 * start searching.
 */
interface Frame {
  readonly inn: (u: number) => number;
  readonly dir: 1 | -1;
  readonly out: (v: number) => number;
}

/**
 * The root times to list `root`'s stack for `chan` at, from `from` on, so
 * that every state the stack has at a root time at or after `from` is
 * listed. Each comparison stack() makes between a node's local time and a
 * number (a track's start, end and held end, a child's start in a seq or
 * par, a start cut, a repeat's copy, a copy's end, a wrapper's W) changes
 * at the first root double where the local time, as stack() computes it,
 * reaches the number, and at the first where it passes it. Those doubles
 * are found by search through `inn`, not by mapping the number out, which
 * could land an ulp or more off: between two of them no comparison
 * changes, so the stack is the same, and each of them, `from` and Infinity
 * (where a finish shows the end) are listed. A string says why there is no
 * such list: a loop never ends, a warp's ease need not be monotone at
 * every double, there are more than STACK_TIMES_MAX times, or the
 * placement's check has done more than WORK_MAX steps (`work`). Exported
 * for tests. @internal
 */
export function stackTimes(
  root: BNode,
  chan: Channel,
  from: number,
  work: Work = { n: 0 }
): number[] | string {
  const flips = new Set<number>();
  let why: string | null = null;
  /** The first root doubles where key(u) reaches c, and passes it. */
  const flip = (
    key: (u: number) => number,
    dir: 1 | -1,
    c: number,
    guess: number
  ): void => {
    if (why !== null || !Number.isFinite(c)) return;
    if (work.n > WORK_MAX) {
      why = WORK_WHY;
      return;
    }
    const k = dir > 0 ? key : (u: number) => -key(u);
    const cc = dir * c;
    // Each evaluation goes down through every node above this one.
    for (const x of [
      firstTrue((u) => ((work.n += depth), k(u) >= cc), guess),
      firstTrue((u) => ((work.n += depth), k(u) > cc), guess),
    ]) {
      if (x !== null && x > from) flips.add(x);
    }
    if (flips.size > STACK_TIMES_MAX)
      why = `there are more than ${STACK_TIMES_MAX} of them`;
  };
  const at = (f: Frame, c: number) => flip(f.inn, f.dir, c, f.out(c));
  let depth = 0;
  const walk = (node: BNode, f: Frame): void => {
    if (why !== null || !node.chans.has(chan)) return;
    work.n++;
    depth++;
    try {
      visit(node, f);
    } finally {
      depth--;
    }
  };
  const visit = (node: BNode, f: Frame): void => {
    switch (node.kind) {
      case 'track':
        at(f, node.s);
        at(f, node.e);
        if (node.hold !== undefined) at(f, node.hold);
        return;
      case 'marker':
      case 'hold':
        return;
      case 'seq':
      case 'par':
        node.children.forEach((c, i) => {
          if (!c.chans.has(chan)) return;
          const off = node.kind === 'seq' ? node.offsets[i]! : 0;
          // A child's rank turns at its start, `off + c.lead` in the
          // node's time (order()).
          at(f, off + c.lead);
          walk(c, {
            inn: (u) => f.inn(u) - off,
            dir: f.dir,
            out: (v) => f.out(v + off),
          });
        });
        return;
      case 'at': {
        const cf: Frame = {
          inn: (u) => f.inn(u) - node.offset,
          dir: f.dir,
          out: (v) => f.out(v + node.offset),
        };
        // Before a start cut the child is held at the cut.
        if (node.offset < 0) at(cf, -node.offset);
        walk(node.child, cf);
        return;
      }
      case 'speed':
        walk(node.child, {
          inn: (u) => f.inn(u) * node.f,
          dir: f.dir,
          out: (v) => f.out(v / node.f),
        });
        return;
      case 'warp':
        why = 'inside a warp() they are not exact';
        return;
      case 'reverse':
        if (node.wrap) at(f, node.wrap.wIn);
        walk(node.child, {
          inn: (u) => node.d - f.inn(u),
          dir: f.dir > 0 ? -1 : 1,
          out: (v) => f.out(node.d - v),
        });
        return;
      case 'repeat': {
        if (node.k === Infinity) {
          why = 'a loop has no last one';
          return;
        }
        if (node.wrap) at(f, node.wrap.wIn);
        const d = node.child.d;
        const p = d + node.gap;
        const n = Math.ceil(node.k);
        const lastEnd = (node.k - Math.ceil(node.k) + 1) * d;
        const copy = (u: number) => copyAt(f.inn(u), p, node.k);
        for (let i = 0; i < n && why === null; i++) {
          const base = i * p;
          if (i > 0) flip((u) => copy(u).i, f.dir, i, f.out(base));
          // The copy's own time, below and above it while another copy
          // plays, so it never turns back.
          const inCopy = (u: number) => {
            const r = copy(u);
            return r.i < i ? -Infinity : r.i > i ? Infinity : r.u;
          };
          // Past its end a copy is held at the end.
          const end = i === n - 1 ? lastEnd : d;
          flip(inCopy, f.dir, end, f.out(base + end));
          const reversed = node.yoyo && i % 2 === 1;
          walk(
            node.child,
            reversed
              ? {
                  inn: (u) => d - inCopy(u),
                  dir: f.dir > 0 ? -1 : 1,
                  out: (v) => f.out(base + d - v),
                }
              : { inn: inCopy, dir: f.dir, out: (v) => f.out(base + v) }
          );
        }
        return;
      }
    }
  };
  walk(root, { inn: (u) => u, dir: 1, out: (v) => v });
  if (why !== null) return why;
  return [from, ...[...flips].sort((a, b) => a - b), Infinity];
}

/**
 * A context to list stacks at bind: what is present, no value read, each
 * item that may be left out near the time listed says so (`mayOut`), and
 * the work is counted in `work`.
 */
function listing(work: Work): EvalContext {
  return {
    sentinel: null,
    capture: () => {
      throw new Error('tempo: a capture was read while listing a stack');
    },
    prune: true,
    listing: true,
    work,
  };
}

/**
 * The index of the highest `replace` in a stack that stays, or -1. An item
 * that may be left out (a morph past ±1e150 that needs its capture, a track
 * inside its interval with a value map, an ease that may give no finite
 * number or, for a morph, one that may pass ±1e148) is passed over as if
 * it were, so where it might uncover an absent set, it does.
 */
function topReplace(items: readonly Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.compose === 'replace' && !it.sentinel && !it.out && !it.mayOut)
      return i;
  }
  return -1;
}

/** Whether a stack's highest `replace` that stays is an absent set. */
function topIsAbsent(items: readonly Item[]): boolean {
  const i = topReplace(items);
  const part = i < 0 ? null : items[i]!.part;
  return part !== null && absentEnd(part);
}

/**
 * Whether an earlier placement can show an absent set on `chan` at or after
 * `at`, the new placement's time, whatever controls come later: a release
 * shows nothing; a cancel or a finish appended before `at` holds it as it
 * was then; with no control yet it plays on, and a later cancel holds it
 * where it is, a later finish shows its end. A string says why its stack
 * can't be listed (stackTimes), so it may.
 */
function showsAbsentFrom(
  A: Placement,
  chan: Channel,
  at: number,
  work: Work
): boolean | string {
  const c = A.control;
  if (c?.kind === 'release') return false;
  if (work.n > WORK_MAX) return WORK_WHY;
  const ctx = listing(work);
  if (c?.kind === 'cancel' || c?.kind === 'finish') {
    const held =
      c.kind === 'cancel'
        ? stack(A.root, c.at - A.at, chan, ctx)
        : finishStack(A.root, c.at - A.at, chan, ctx);
    if (topIsAbsent(held)) return true;
    return work.n > WORK_MAX ? WORK_WHY : false;
  }
  const times = stackTimes(A.root, chan, at - A.at, work);
  if (typeof times === 'string') return times;
  for (const u of times) {
    if (topIsAbsent(stack(A.root, u, chan, ctx))) return true;
    if (work.n > WORK_MAX) return WORK_WHY;
  }
  return false;
}

/**
 * A `compose: 'add'` track over `absent` has nothing to add to (§4.3, issue
 * 1, items 75 and 133): refused where, at some moment the track is
 * composed, the value below it is an absent set, by rank and time,
 * whatever controls come later. The placement's stack for each channel is
 * listed once at the first double of every stretch of root time over
 * which it stays the same (stackTimes): there a cancel holds it, and
 * Infinity is where a finish shows its end. An add below the
 * highest `replace` that stays is not composed there (composeKind); one
 * above it is refused where that `replace` is an absent set, or where
 * there is none and an earlier placement can show an absent set from `at`
 * on (showsAbsentFrom). A placement between them that covers it does not
 * count, since a release can take it away. An item that may be left out
 * between the times listed counts as left out (topReplace). Called once
 * the tree is bound, before anything is kept.
 */
export function checkAddsOverAbsent(
  ctx: BindContext,
  root: BNode,
  at: number
): void {
  const own = new Set<Channel>();
  const adds = new Map<Channel, BPart>();
  for (const p of ctx.parts) {
    if (absentEnd(p)) own.add(p.chan);
    if (p.compose === 'add' && !adds.has(p.chan)) adds.set(p.chan, p);
  }
  const work: Work = { n: 0 };
  const listed = listing(work);
  for (const [chan, first] of adds) {
    const list = ctx.period.byChan.get(chan) ?? [];
    // The first earlier placement that can show an absent set, or else the
    // first that may, with why tempo can't tell.
    let lower: Placement | undefined;
    let maybe: { A: Placement; why: string } | undefined;
    for (const A of list) {
      if (!A.absent?.has(chan)) continue;
      const shows = showsAbsentFrom(A, chan, at, work);
      if (shows === true) {
        lower = A;
        break;
      }
      if (typeof shows === 'string') maybe ??= { A, why: shows };
    }
    lower ??= maybe?.A;
    const lowerWhy = lower === maybe?.A ? maybe?.why : undefined;
    if (!lower && !own.has(chan)) continue;
    const origin = (d: BPart) =>
      d.spec.composeDefault === true
        ? ` (compose: 'add' ${FROM_DEFAULTS})`
        : '';
    const over = (d: BPart) =>
      `${d.where}: there is no value to add to: an absent set ranks below this track${origin(d)}`;
    const undecided = (why: string) =>
      bindError(
        `${first.where}: an absent set may rank below this track${origin(first)}; tempo decides that at bind from the times the tracks start and end, and ${why}`
      );
    const earlierMay = (d: BPart) =>
      bindError(
        `${d.where}: an absent set in an earlier animation may rank below this track${origin(d)}; tempo decides that at bind from the times its tracks start and end, and ${lowerWhy}`
      );
    // The earlier placements used up the work: they are why.
    if (lowerWhy !== undefined && work.n > WORK_MAX) throw earlierMay(first);
    const times = stackTimes(root, chan, 0, work);
    if (typeof times === 'string') throw undecided(times);
    for (const u of times) {
      if (work.n > WORK_MAX) throw undecided(WORK_WHY);
      const items = stack(root, u, chan, listed);
      const top = topReplace(items);
      const part = top < 0 ? null : items[top]!.part;
      const absentTop = part !== null && absentEnd(part);
      if (top >= 0 && !absentTop) continue;
      if (!absentTop && !lower) continue;
      for (let i = top + 1; i < items.length; i++) {
        const d = items[i]!.part;
        if (d === null || d.compose !== 'add') continue;
        if (absentTop) throw bindError(over(d));
        if (lowerWhy !== undefined) throw earlierMay(d);
        const covered = list.some(
          (X) => X.index > lower!.index && X.control?.kind !== 'release'
        );
        throw bindError(
          covered
            ? `${over(d)}; a release of the animation that covers it would uncover it`
            : over(d)
        );
      }
    }
  }
}

function bindTrack(
  spec: TrackSpec,
  s: number,
  e: number,
  inWrap: boolean,
  ctx: BindContext,
  hold?: number
): BTrack {
  const target = spec.target;
  const empty: BTrack = {
    kind: 'track',
    s,
    e,
    d: e,
    lead: s,
    parts: [],
    chans: NO_CHANS,
  };
  if (
    target === null ||
    target === undefined ||
    (typeof target !== 'object' && typeof target !== 'function')
  ) {
    if (spec.optional) return empty;
    throw bindError(
      `${describeTarget(target, spec.element)} ${spec.prop}: missing target`
    );
  }
  const t = target as object;
  const where = `${describeTarget(t, spec.element)} ${spec.prop}`;
  // A set's translate: absent stands for x, y and z (§4.3, issue 1, item
  // 75); any other translate is refused as before, once its value is known.
  const prop: PropertyTarget =
    spec.element &&
    spec.prop === 'translate' &&
    spec.start.kind === 'none' &&
    !spec.map &&
    unitOf(spec) === undefined &&
    !spec.morph &&
    resolveEnd(spec.end, spec, t, ctx) === absent
      ? { kind: 'transform', names: ['x', 'y', 'z'] }
      : resolveHinted(t, spec);
  // The writer writes and puts back single inline declarations, which a
  // write of the whole style attribute would overwrite unseen (§5.5,
  // issue 1, item 75).
  if (prop.kind === 'attr' && prop.name.toLowerCase() === 'style') {
    throw bindError(
      `${where}: the style attribute holds the inline declarations tempo writes and puts back one by one; animate the properties instead`
    );
  }
  // A unit without a map maps by (v) => v (issue 1, item 171).
  if (spec.map || unitOf(spec) !== undefined) {
    return bindMapped(spec, s, e, ctx, t, prop, where);
  }
  if (spec.morph) return bindMorph(spec, s, e, inWrap, ctx, t, prop, where);
  let startRaw = resolveEnd(spec.start, spec, t, ctx);
  let endRaw = resolveEnd(spec.end, spec, t, ctx);
  const isAbsentSet = endRaw === absent;
  if (startRaw === absent || isAbsentSet)
    checkAbsent(spec, prop, where, startRaw === absent);
  // A default compose: 'add' falls back to 'replace' where addition cannot
  // apply (§4.3), decided before the fill and the additive ends: for the
  // whole track on a relative value a function gave, or a shorthand that
  // fills in parts; per channel on a discrete one or a value that does not
  // add. An array keyframe chain is decided from all its ends (chainOf),
  // so its segments agree. Its ends are read after the track's channels,
  // so a baseline is read before a later segment's function is called, as
  // on any other track, and its values are expanded and parsed after its
  // functions are called, so each is read from one state.
  const softAdd = spec.compose === 'add' && spec.composeDefault === true;
  let chain: ChainRead | undefined;
  const relative = (r: Resolved) => r !== undefined && isRelative(r);
  // absent adds nothing: a default 'add' falls back (an own one is refused
  // by checkAbsent).
  let trackAdd =
    spec.compose === 'add' &&
    !isAbsentSet &&
    !(softAdd && (relative(startRaw) || relative(endRaw)));
  // A CSS shorthand's expansion, kept to read a chain's other ends per
  // longhand, and its checks of a default 'add'.
  let shorthand: {
    expand: (raw: Resolved) => Map<string, string> | null;
    fillsIn: (raws: readonly Resolved[]) => string | null;
    asReplace: () => void;
  } | null = null;

  // Each channel with its own endpoints.
  const perChannel: {
    name: string;
    kind: ChannelKind;
    start: Resolved;
    end: Resolved;
  }[] = [];
  switch (prop.kind) {
    case 'text':
      perChannel.push({
        name: 'text',
        kind: 'text',
        start: startRaw,
        end: endRaw,
      });
      break;
    case 'attr':
      perChannel.push({
        name: `attr:${prop.name}`,
        kind: 'attr',
        start: startRaw,
        end: endRaw,
      });
      break;
    case 'custom':
      perChannel.push({
        name: prop.name,
        kind: 'custom',
        start: startRaw,
        end: endRaw,
      });
      break;
    case 'object':
      perChannel.push({
        name: prop.name,
        kind: 'object',
        start: startRaw,
        end: endRaw,
      });
      break;
    case 'transform':
      for (const name of prop.names)
        perChannel.push({
          name,
          kind: 'transform',
          start: startRaw,
          end: endRaw,
        });
      break;
    case 'css': {
      if (isAbsentSet) {
        // A shorthand's longhands are each absent, by its name alone; a
        // longhand must be one the page knows (§4.3, issue 1, item 75).
        const longhands = longhandsOf(prop.name);
        if (!longhands && !cssAccepts(prop.name, 'initial')) {
          throw bindError(`${where}: unknown property`);
        }
        for (const name of longhands ?? [prop.name])
          perChannel.push({ name, kind: 'css', start: undefined, end: absent });
        break;
      }
      const el = t as Element;
      // A relative value expands by its amount, to tell a shorthand.
      const expand = (
        raw: Resolved,
        double = false
      ): Map<string, string> | null => {
        if (raw === undefined) return null;
        // Trimmed as tokenize trims, keeping a space an unescaped backslash
        // at the end escapes (`fade2\ `), which `trim()` would leave as
        // `fade2\`, read by the page as `fade2` and U+FFFD.
        const v = isRelative(raw) ? trimValue(raw as string).slice(2) : raw;
        const resolved =
          typeof v === 'string' ? resolveCssValue(el, trimValue(v)) : String(v);
        const str = double ? doubleTokens(resolved) : resolved;
        const m = expandShorthand(prop.name, str);
        // An add delta is never written, only the sum (§5.3.4), so a
        // signed amount the page refuses as is expands as it does in calc().
        return m === null && trackAdd ? expandInCalc(prop.name, str) : m;
      };
      // A default 'add' chain on a shorthand: the baselines are read by
      // its name alone, then the chain's functions are called, so the ends
      // below expand from the state after them. On a longhand, also told by
      // its name, nothing is resolved here: its ends are resolved and parsed
      // after the chain's functions are called (below).
      const longhands = softAdd && spec.chainEnds && longhandsOf(prop.name);
      if (longhands) {
        for (const name of longhands) channelOf(ctx, t, name, 'css');
        chain = chainOf(spec.chainEnds!, spec, t, ctx);
        if (chain.relative) trackAdd = false;
      } else if (softAdd && spec.chainEnds) {
        perChannel.push({
          name: prop.name,
          kind: 'css',
          start: startRaw,
          end: endRaw,
        });
        break;
      }
      const sampleMap = expand(endRaw !== undefined ? endRaw : startRaw);
      if (sampleMap === null) {
        // A longhand, or a value the page rejects (reported when parsed).
        perChannel.push({
          name: prop.name,
          kind: 'css',
          start: startRaw,
          end: endRaw,
        });
        break;
      }
      if (
        (startRaw !== undefined && isRelative(startRaw)) ||
        (endRaw !== undefined && isRelative(endRaw))
      ) {
        throw bindError(
          `${where}: relative values are not allowed on a shorthand`
        );
      }
      const sMap = expand(startRaw);
      const eMap = expand(endRaw);
      for (const [raw, m] of [
        [startRaw, sMap],
        [endRaw, eMap],
      ] as const) {
        if (raw !== undefined && m === null) {
          throw bindError(
            `${where}: unknown property, or the page does not accept ${JSON.stringify(raw)}`
          );
        }
      }
      // A shorthand fills in the parts it is not given (flex: -1 is -1 1
      // 0%), which an add delta would add. With every value token doubled,
      // every part written changes; a part that does not change was filled
      // in, and must add nothing.
      const fillsIn = (raws: readonly Resolved[]): string | null => {
        for (const raw of raws) {
          const m = expand(raw);
          if (raw === undefined || m === null) continue;
          const doubled = expand(raw, true);
          for (const [name, v] of m) {
            if (doubled?.get(name) === v && !zeroOrNoNumber(v)) {
              return `${where}: ${JSON.stringify(raw)} fills in ${name} as ${v}, which compose: 'add' would add; write the longhands`;
            }
          }
        }
        return null;
      };
      // A default 'add' falls back: the ends expand as 'replace' does, the
      // same longhands as under 'add' unless only calc() takes an end.
      const asReplace = (): void => {
        trackAdd = false;
        for (const raw of [startRaw, endRaw] as Resolved[]) {
          if (raw !== undefined && expand(raw) === null) {
            throw bindError(
              `${where}: unknown property, or the page does not accept ${JSON.stringify(raw)}`
            );
          }
        }
      };
      // A chain's ends are checked once the channels are known (below).
      if (trackAdd && !spec.chainEnds) {
        const refused = fillsIn([startRaw, endRaw]);
        if (refused !== null && !softAdd) throw bindError(refused);
        if (refused !== null) asReplace();
      }
      shorthand = { expand, fillsIn, asReplace };
      for (const name of sampleMap.keys()) {
        if ((sMap && !sMap.has(name)) || (eMap && !eMap.has(name))) {
          throw bindError(
            `${where}: the endpoints expand to different longhands`
          );
        }
        perChannel.push({
          name,
          kind: 'css',
          start: sMap?.get(name),
          end: eMap?.get(name),
        });
      }
      break;
    }
  }
  // A CSS track whose ends read the same for every target is checked against
  // the page once, for the first target in each document (BindContext.passed).
  const shared =
    spec.element && sameForAll(spec.start) && sameForAll(spec.end)
      ? passedIn(ctx, (t as Element).ownerDocument)
      : null;
  // An array keyframe chain's ends under a default 'add', read once the
  // channels have read their baselines (channelOf), if a shorthand has not
  // read them already; no end is parsed before this.
  if (softAdd && spec.chainEnds) {
    for (const pc of perChannel) channelOf(ctx, t, pc.name, pc.kind);
    chain = chainOf(spec.chainEnds, spec, t, ctx);
    if (chain.relative) trackAdd = false;
    if (trackAdd && shorthand) {
      if (chain.fillsIn === undefined) {
        chain.fillsIn = shorthand.fillsIn(chain.raws);
      }
      if (chain.fillsIn !== null) shorthand.asReplace();
    }
  }
  const parts: BPart[] = [];
  let round = false;
  // Whether every value this channel would add is a number, a length or an
  // angle (§4.3): a chain's every end, read per longhand on a shorthand,
  // asked once per target and channel.
  const addsAll = (chan: Channel, values: readonly Resolved[]): boolean => {
    for (const v of values) {
      if (v === undefined || isRelative(v)) continue;
      const parsedV = parseEnd(chan, v, spec);
      if ('type' in parsedV && !addable(parsedV)) return false;
    }
    return true;
  };
  const addsHere = (
    chan: Channel,
    name: string,
    pc: { start: Resolved; end: Resolved }
  ): boolean => {
    if (chain === undefined) return addsAll(chan, [pc.start, pc.end]);
    let adds = chain.adds.get(name);
    if (adds === undefined) {
      const expand = shorthand?.expand;
      adds = addsAll(
        chan,
        chain.raws.map((r) =>
          expand && r !== undefined ? expand(r)?.get(name) : r
        )
      );
      chain.adds.set(name, adds);
    }
    return adds;
  };
  for (const pc of perChannel) {
    round = false;
    const chan = channelOf(ctx, t, pc.name, pc.kind);
    startRaw = pc.start;
    endRaw = pc.end;
    if (isAbsentSet) checkAbsentChannel(chan, where);
    let add = trackAdd;
    if (add && softAdd && (chan.discrete || !addsHere(chan, pc.name, pc))) {
      add = false;
    }
    // The track as this channel takes it: a default 'add' that fell back is
    // 'replace' everywhere below and after (captures, checks).
    const es: TrackSpec =
      add || spec.compose !== 'add' ? spec : { ...spec, compose: 'replace' };
    if (add && chan.discrete) {
      throw bindError(
        `${where}: compose: 'add' on a discrete property, which has no arithmetic`
      );
    }
    const known = chan.kind === 'css' ? shared : null;
    // An end's text, as this channel takes it, whatever the target.
    // A value carries the track's precision from here on, so every check
    // below sees it as the track writes it (§5.3.1).
    const parsed = (raw: Resolved) => {
      if (raw === absent) return ABSENT_VALUE;
      const key =
        known &&
        JSON.stringify([
          'end',
          chan.name,
          es.compose,
          spec.precision ?? null,
          raw,
        ]);
      const v = parseEnd(chan, raw, es, key !== null && known!.has(key));
      if (key !== null) known!.set(key, true);
      return 'type' in v ? withPrecision(v, spec.precision) : v;
    };
    const startP = spec.start.kind === 'raw' ? parsed(startRaw) : undefined;
    const endP = spec.end.kind === 'raw' ? parsed(endRaw) : undefined;
    const isRel = (v: unknown): v is { sign: 1 | -1; amount: Value } =>
      v !== undefined && !('type' in (v as object));
    if (add && (isRel(startP) || isRel(endP))) {
      throw bindError(
        `${where}: '+=' and '-=' values are not allowed on compose: 'add' tracks`
      );
    }
    const like = (
      startP && !isRel(startP)
        ? startP
        : endP && !isRel(endP)
          ? endP
          : undefined
    ) as Value | undefined;
    let start: BEnd;
    if (spec.start.kind === 'none') start = NO_START;
    else if (spec.start.kind === 'capture')
      start = add
        ? {
            k: 'v',
            v: neutral(
              like ?? chan.base ?? { type: 'number', n: 0 },
              chan.isScale
            ),
          }
        : CAPTURED;
    else if (isRel(startP)) {
      // A relative value shared with the previous keyframe's end starts
      // where that end is: known now when the chain starts from an authored
      // value, else captured, so relative keyframes chain as object
      // keyframes do (§4.3).
      const prev = spec.chained
        ? ctx.segEnds.get(spec.start)?.get(chan)
        : undefined;
      start = !spec.chained
        ? { k: 'c+', amount: startP.amount, sign: startP.sign }
        : prev
          ? { k: 'v', v: prev }
          : CAPTURED;
    } else start = { k: 'v', v: startP as Value };
    let end: BEnd;
    if (spec.end.kind === 'capture')
      end = add
        ? {
            k: 'v',
            v: neutral(
              like ?? chan.base ?? { type: 'number', n: 0 },
              chan.isScale
            ),
          }
        : CAPTURED;
    else if (isRel(endP)) {
      end =
        start.k === 'v' || start.k === 'c+'
          ? { k: 's+', amount: endP.amount, sign: endP.sign }
          : { k: 'c+', amount: endP.amount, sign: endP.sign };
    } else end = { k: 'v', v: endP as Value };
    let endResolved: Value | undefined;
    if (start.k === 'v' && end.k === 's+') {
      const v = offsetValue(start.v, end.amount, end.sign);
      if (v) {
        endResolved = v;
        let byChan = ctx.segEnds.get(spec.end);
        if (!byChan) ctx.segEnds.set(spec.end, (byChan = new Map()));
        byChan.set(chan, v);
      }
    }
    // A captured keyword's stand-ins, on a captured start (§4.3); on a
    // shorthand each expands to this longhand.
    const keywords =
      spec.captured && start.k === 'c'
        ? bindKeywords(spec.captured, chan, end, es, where, t, (raw) => {
            if (!shorthand) return raw;
            return shorthand.expand(raw)?.get(pc.name);
          })
        : undefined;
    // absent is refused on a plain object (checkAbsent).
    if (chan.kind === 'object' && startRaw !== absent && endRaw !== absent) {
      // Every authored value, each keyframe's, as the writer would write
      // it, in its type, with function and relative values resolved
      // (§5.3.1). A relative value over a capture resolves only at the
      // capture, where it is checked (checkResolved). A relative value has
      // no authored type, so only the form the writer writes is checked.
      if (
        spec.start.kind === 'raw' &&
        start.k === 'v' &&
        startRaw !== undefined
      ) {
        if (isRelative(startRaw))
          checkValue(t, chan.name, objectWritten(chan, start.v));
        else checkObject(t, chan, startRaw, start.v);
      }
      if (spec.end.kind === 'raw' && endRaw !== undefined) {
        if (isRelative(endRaw)) {
          if (endResolved)
            checkValue(t, chan.name, objectWritten(chan, endResolved));
        } else if (end.k === 'v') checkObject(t, chan, endRaw, end.v);
        else if (endResolved)
          checkObject(t, chan, checkedForm(endResolved), endResolved);
      }
    }

    const needsCapture =
      start.k === 'c' || start.k === 'c+' || end.k === 'c' || end.k === 'c+';
    const startCaptured = start.k === 'c' || start.k === 'c+';
    if (add) {
      // A default 'add' that applies here keeps its baseline errors, which
      // say where the compose came from (§4.3).
      const origin = softAdd ? ` (compose: 'add' ${FROM_DEFAULTS})` : '';
      // An add track composes over the baseline when nothing is below.
      if (chan.base && !finiteValue(chan.base)) {
        throw bindError(
          `${where}: the baseline ${chan.base.text ?? formatValue(chan.base)} is not a finite number${origin}`
        );
      }
      const v = (
        end.k === 'v' ? end.v : start.k === 'v' ? start.v : undefined
      )!;
      if (!addable(v) || (start.k === 'v' && !addable(start.v))) {
        throw bindError(
          `${where}: compose: 'add' works on numbers, lengths and angles`
        );
      }
      // R3: a delta with nothing to add to, or that cannot add to the
      // baseline, would silently do nothing. Only authored ends are named;
      // the neutral value bind fills in adds wherever they do.
      if (!chan.base) {
        throw bindError(
          `${where}: there is no value to add to${origin}; set it on the element`
        );
      }
      const authored: Value[] = [];
      if (spec.start.kind === 'raw' && start.k === 'v') authored.push(start.v);
      if (spec.end.kind === 'raw' && end.k === 'v') authored.push(end.v);
      for (const d of authored) {
        if (!addsTo(chan.base, d, chan.isScale)) {
          throw bindError(
            `${where}: ${d.text ?? formatValue(d)} cannot be added to the baseline ${chan.base.text ?? formatValue(chan.base)}${origin}`
          );
        }
      }
    }
    if (
      start.k === 'v' &&
      end.k === 'v' &&
      spec.switchAt === undefined &&
      !compatible(start.v, end.v)
    ) {
      throw bindError(
        `${where}: the endpoints do not match (${shownText(startRaw)} and ${shownText(endRaw)})${mismatchReason(start.v, end.v)}`
      );
    }
    if (!needsCapture && !isAbsentSet) {
      // Both ends are known now: check them as a capture would (§5.3.3).
      // They are the same for every target unless a start chained from a
      // relative keyframe takes the previous end. (An add track's captured
      // end is the neutral value of the written one; tween refuses a track
      // with neither written.)
      const key =
        known && !(spec.chained && isRel(startP))
          ? JSON.stringify([
              'ends',
              chan.name,
              es.compose,
              spec.switchAt ?? null,
              spec.srgb === true,
              spec.straight === true,
              spec.wholeChannels === true,
              spec.byteAlpha === true,
              spec.precision ?? null,
              [spec.start.kind, startRaw ?? null],
              [spec.end.kind, endRaw ?? null],
            ])
          : null;
      const rule = key === null ? undefined : known!.get(key);
      round = rule ?? checkEnds(chan, start, end, es, where).round === true;
      if (key !== null) known!.set(key, round);
    }
    const { fwd, bwd } = fillsOf(
      spec.fill,
      start,
      startCaptured,
      inWrap,
      where,
      spec.defaultFill === true
    );
    checkStrict(ctx, chan, needsCapture, where);
    const part: BPart = {
      id: ctx.nextPart++,
      chan,
      start: precise(start, spec.precision),
      end: precise(end, spec.precision),
      needsCapture,
      ease: spec.ease,
      compose: es.compose,
      fwd,
      bwd,
      // An add chain of array keyframes adds one segment's delta at a time,
      // and fills only at its ends (§4.5).
      ...(add && spec.chainNext && { openEnd: true }),
      ...(add && spec.chained && { openStart: true }),
      ...(spec.switchAt !== undefined && { switchAt: spec.switchAt }),
      ...(spec.srgb && { srgb: true }),
      ...(spec.straight && { straight: true }),
      ...(spec.wholeChannels && { wholeChannels: true }),
      ...(spec.byteAlpha && { byteAlpha: true }),
      ...(chan.kind === 'text' && { format: spec.format ?? Math.round }),
      ...(round && { round }),
      ...(keywords && { keywords }),
      slot: NO_SLOT,
      spec: es,
      where,
      track: undefined as unknown as BTrack,
      queued: null,
    };
    parts.push(part);
    ctx.parts.push(part);
  }
  const node: BTrack = {
    kind: 'track',
    s,
    e,
    ...(typeof hold === 'number' && hold > e && { hold }),
    d: e,
    lead: s,
    parts,
    chans: chanSet(parts.map((p) => p.chan)),
  };
  for (const p of parts) p.track = node;
  return node;
}

/**
 * A captured keyword's stand-ins on one channel (§4.3), keyed as
 * `keywordKey` keys a capture. Each is parsed and checked against the end
 * as an authored start is, on every placement, whatever it captures, so a
 * broken one fails here, not on a stop that happens to capture its
 * keyword: the page must accept it, it must match the end, the values
 * between must be ones the page accepts, and with a morph the pair must
 * pass the morph's check. `rawFor` gives the value for this channel (a
 * shorthand's longhand), undefined where the page refuses it.
 */
function bindKeywords(
  keywords: CapturedKeywords,
  chan: Channel,
  end: BEnd,
  spec: TrackSpec,
  where: string,
  target: object,
  rawFor: (
    raw: string | number | boolean
  ) => string | number | boolean | undefined,
  morph?: MorphBinding
): ReadonlyMap<string, Value> {
  const out = new Map<string, Value>();
  const named = new Map<string, string>();
  for (const [keyword, raw] of keywords) {
    const name = capturedKey(keyword);
    const key =
      keywordKey(chan.kind, { type: 'discrete', v: keyword }) ?? keyword;
    const other = named.get(key);
    if (other !== undefined) {
      throw bindError(
        `${where}: ${other} and ${name} are the same keyword on a CSS property, which matches keywords in any case`
      );
    }
    named.set(key, name);
    const at = `${where}: ${name}`;
    // An error found below names the stand-in: `<div> clipPath:
    // captured.none: …`.
    const naming = <T>(f: () => T): T => {
      try {
        return f();
      } catch (e) {
        if (!(e instanceof TempoError) || e.code !== 'bind') throw e;
        const head = `${where}: `;
        const rest = e.message.startsWith(head)
          ? e.message.slice(head.length)
          : e.message;
        throw bindError(`${at}: ${rest}`, { cause: e });
      }
    };
    const r = rawFor(raw);
    if (r === undefined) {
      throw bindError(
        `${at}: unknown property, or the page does not accept ${shownText(raw)}`
      );
    }
    const v = withPrecision(
      naming(() => parseFor(chan, r, spec, false)),
      spec.precision
    );
    // The build refuses the keyword itself as written; on a CSS property
    // it is the keyword in any case.
    if (keywordKey(chan.kind, v) === key) {
      throw bindError(
        `${at} ${shownText(raw)} is the keyword itself; give the value to start from`
      );
    }
    if (chan.kind === 'object') naming(() => checkObject(target, chan, r, v));
    const ends = endsFrom(CAPTURED, end, v);
    if (morph) {
      const m = morph.check(v, ends.end);
      if (!m.ok) {
        throw bindError(`${at} ${shownText(raw)} does not morph: ${m.why}`);
      }
    } else {
      const s = ends.start!;
      if (
        end.k === 'v' &&
        !(s.type === 'discrete' && end.v.type === 'discrete') &&
        !compatible(s, end.v)
      ) {
        throw bindError(
          `${at} ${shownText(raw)} does not match ${shownText(end.v.text ?? formatValue(end.v))}; give it a value of the same shape`
        );
      }
      checkEnds(chan, CAPTURED, end, spec, at, v);
    }
    out.set(key, v);
  }
  return out;
}

/**
 * What a message on two ends that do not match says after the ends: why, if
 * there is more to say than that they differ (arc flags, or the first path
 * segment whose command differs), and the hint. The authored
 * ends' check at bind and a capture's check share it (§5.3.3).
 */
export function mismatchReason(a: Value, b: Value): string {
  const commands = pathCommandsDiffer(a, b);
  const why = arcFlagsDiffer(a, b)
    ? `: ${arcFlagsWhose(a, b)} arc flags differ, and a flag does not interpolate`
    : commands
      ? `: ${commands}`
      : '';
  return `${why}; ${mismatchHint(a, b)}`;
}

/** A value a map returned, for a message. */
function shownResult(v: unknown): string {
  if (typeof v === 'number' || v === undefined || v === null) return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  return `a ${typeof v}`;
}

/**
 * Binds a track with a value map (§4.3). Its ends are finite numbers,
 * authored or from function values, and are mapped here, once per target:
 * a map that throws or gives anything but a finite number for an end is a
 * bind error. The track writes the mapped ends as given, and the map's
 * value between them; it never captures. A unit without a map maps by
 * `(v) => v`.
 */
function bindMapped(
  spec: TrackSpec,
  s: number,
  e: number,
  ctx: BindContext,
  t: object,
  prop: PropertyTarget,
  where: string
): BTrack {
  // A unit without a map: its numbers as they are, named by unit in what
  // is refused (issue 1, item 171).
  const map = spec.map ?? ((v: number) => v);
  const named = spec.map ? 'map' : 'unit';
  if (prop.kind === 'text') {
    throw bindError(
      `${where}: ${named} on text, which writes its number through format`
    );
  }
  const endNumber = (end: EndSpec, name: string): number | undefined => {
    // A set has no start; a captured end is refused at build.
    if (end.kind !== 'raw') return undefined;
    const r = resolveEnd(end, spec, t, ctx);
    if (r === absent) {
      throw bindError(
        spec.map
          ? `${where}: absent with map; a value map gives numbers`
          : `${where}: absent with unit; both ends are numbers`
      );
    }
    if (typeof r !== 'number' || !Number.isFinite(r)) {
      throw bindError(
        spec.map
          ? `${where}: a value map's ${name} must be a finite number, got ${shownResult(r)}`
          : `${where}: with unit, ${name} must be a finite number, got ${shownResult(r)}`
      );
    }
    return r;
  };
  const from = endNumber(spec.start, 'from');
  const to = endNumber(spec.end, 'to')!;
  const mapEnd = (x: number, name: string): number => {
    let r: unknown;
    try {
      r = map(x, spec.index, spec.count);
    } catch (err) {
      throw bindError(
        `${where}: the value map threw at its ${name} ${x}: ${thrownMessage(err)}`,
        { cause: err }
      );
    }
    if (typeof r !== 'number' || !Number.isFinite(r)) {
      throw bindError(
        `${where}: the value map returns ${shownResult(r)} at its ${name} ${x}; a value map must return a finite number`
      );
    }
    return r;
  };
  const mFrom = from === undefined ? undefined : mapEnd(from, 'from');
  const mTo = mapEnd(to, 'to');
  const names: [string, ChannelKind][] =
    prop.kind === 'transform'
      ? prop.names.map((n): [string, ChannelKind] => [n, 'transform'])
      : [[prop.kind === 'attr' ? `attr:${prop.name}` : prop.name, prop.kind]];
  // By the name alone: a mapped end the page refuses must not hide one.
  const longhands = prop.kind === 'css' ? longhandsOf(prop.name) : null;
  if (prop.kind === 'css' && longhands) {
    throw bindError(
      longhands.length === 1
        ? `${where}: ${named} on ${prop.name}, an alias of ${longhands[0]}; ${spec.map ? 'map' : 'animate'} ${longhands[0]}`
        : `${where}: ${named} on the shorthand ${prop.name}; ${spec.map ? 'map' : 'animate'} its longhands`
    );
  }
  const parts: BPart[] = [];
  for (const [name, kind] of names) {
    // A bare number is written as the channel writes one (§4.3).
    let unit = unitOf(spec) ?? null;
    if (kind === 'transform') {
      const parse = TRANSFORM_COMPONENTS[name]!.parse;
      if (parse === 'length') {
        if (unit === null) unit = 'px';
        else if (isAngleUnit(unit) || (unit === '%' && name === 'z')) {
          throw bindError(
            `${where}: unit ${unit} on ${name}, which takes a length unit${name === 'z' ? ' (translateZ takes no %)' : ' or %'}`
          );
        }
      } else if (parse === 'angle') {
        if (unit === null) unit = 'deg';
        else if (!isAngleUnit(unit)) {
          throw bindError(
            `${where}: unit ${unit} on ${name}, which takes an angle unit`
          );
        }
      } else if (unit !== null) {
        throw bindError(`${where}: unit on ${name}, a factor with no unit`);
      }
    } else if (kind === 'object' && unit !== null) {
      throw bindError(
        `${where}: unit on a plain object's property, which takes a number`
      );
    }
    const chan = channelOf(ctx, t, name, kind);
    if (chan.discrete) {
      throw bindError(
        `${where}: ${named} on a discrete property, whose values are kept as written`
      );
    }
    const add = spec.compose === 'add';
    const origin = spec.composeDefault
      ? ` (compose: 'add' ${FROM_DEFAULTS})`
      : '';
    const css = chan.kind === 'css';
    // On a CSS channel every value a map gives goes down the write chain,
    // its ends too, with the end itself as the last step (§5.3.3).
    const endValue = (n: number): Value =>
      markBeyond(mappedValue(n, unit, spec.precision), css && !add);
    const start: BEnd =
      mFrom === undefined ? NO_START : { k: 'v', v: endValue(mFrom) };
    const end: BEnd = { k: 'v', v: endValue(mTo) };
    const ends = [start, end].flatMap((x) => (x.k === 'v' ? [x.v] : []));
    if (add) {
      if (!chan.base) {
        throw bindError(
          `${where}: there is no value to add to${origin}; set it on the element`
        );
      }
      if (!finiteValue(chan.base)) {
        throw bindError(
          `${where}: the baseline ${chan.base.text ?? formatValue(chan.base)} is not a finite number${origin}`
        );
      }
      for (const d of ends) {
        if (!addsTo(chan.base, d, chan.isScale)) {
          throw bindError(
            `${where}: ${formatValue(d)} cannot be added to the baseline ${chan.base.text ?? formatValue(chan.base)}${origin}`
          );
        }
      }
    }
    if (css) {
      // The property's kind, apart from the map's values, whose ends could
      // land on an accepted form by chance (a whole 0 on a length): the
      // page must take a bare number, or the unit, as is or in calc().
      // By the name and unit alone, so once per document (BindContext.passed).
      const one = unit === null ? '1' : `1${unit}`;
      const known = passedIn(ctx, (t as Element).ownerDocument);
      const unitKey = JSON.stringify(['unit', chan.name, unit]);
      if (
        !known.has(unitKey) &&
        !cssAccepts(chan.name, one) &&
        !cssAccepts(chan.name, `calc(${one})`)
      ) {
        const needsUnit = unit === null && cssAccepts(chan.name, '1px');
        throw bindError(
          unit === null
            ? `${where}: the page takes no bare number on ${chan.name}${needsUnit ? '; a bare number there needs a unit: give unit' : ''}`
            : `${where}: the page takes no ${unit} on ${chan.name}`
        );
      }
      known.set(unitKey, true);
      // As is or down the write chain; an add delta is never written, so
      // the page need only take it in calc() (§5.3.3).
      const writable = (v: Value): boolean => {
        if (!add) return cssValue(chan.name, v) !== null;
        if (cssAccepts(chan.name, formatValue(v))) return true;
        const w = formatInCalc(v);
        return w !== null && cssAccepts(chan.name, w);
      };
      const refuse = (v: Value, at: string): never => {
        const bare =
          v.type === 'number' &&
          cssAccepts(chan.name, `${fmt(v.n, spec.precision)}px`);
        throw bindError(
          `${where}: the page does not accept ${formatValue(v)} ${at}${bare ? '; a bare number there needs a unit: give unit' : ''}`
        );
      };
      const its = spec.map ? "the map's" : 'its';
      if (start.k === 'v' && !writable(start.v))
        refuse(start.v, `at ${its} from`);
      if (!writable(end.v)) refuse(end.v, `at ${its} to`);
      // Between the ends, for the first CSS target of the track, as a
      // structured value is checked, with no end to fall back on, so the
      // probe can fail on a replace track too. A map that fails there fails
      // only that sample.
      if (from !== undefined && start.k === 'v' && mapProbeOnce(ctx, spec)) {
        for (const p of [0.3, 0.5]) {
          let r: unknown;
          try {
            r = map(from + (to - from) * p, spec.index, spec.count);
          } catch {
            continue;
          }
          if (typeof r !== 'number' || !Number.isFinite(r)) continue;
          const v = markBeyond(mappedValue(r, unit, spec.precision), !add);
          if (!writable(v)) refuse(v, `at progress ${p}`);
        }
      }
    }
    if (chan.kind === 'object') {
      for (const v of ends) checkValue(t, chan.name, objectWritten(chan, v));
    }
    // A mapped track never captures.
    const { fwd, bwd } = fillsOf(
      spec.fill,
      start,
      false,
      false,
      where,
      spec.defaultFill === true
    );
    const part: BPart = {
      id: ctx.nextPart++,
      chan,
      start,
      end,
      needsCapture: false,
      ease: spec.ease,
      compose: spec.compose,
      fwd,
      bwd,
      map: {
        fn: map,
        i: spec.index,
        n: spec.count,
        from: from ?? to,
        to,
        unit,
      },
      slot: NO_SLOT,
      spec,
      where,
      track: undefined as unknown as BTrack,
      queued: null,
    };
    parts.push(part);
    ctx.parts.push(part);
  }
  const node: BTrack = {
    kind: 'track',
    s,
    e,
    d: e,
    lead: s,
    parts,
    chans: chanSet(parts.map((p) => p.chan)),
  };
  for (const p of parts) p.track = node;
  return node;
}

/**
 * Binds a track with a morph (§5.12). Its ends are path data: `attr:d`, a
 * plain object's string property, or `path()` on CSS `d`, `clip-path` or
 * `offset-path`, authored or captured, never relative or added. With both
 * ends authored the check runs here and a failure is a bind error; a
 * captured end is checked when the capture is computed (`decideEnds`). The
 * check does not pair: that waits for the first value between the ends.
 */
function bindMorph(
  spec: TrackSpec,
  s: number,
  e: number,
  inWrap: boolean,
  ctx: BindContext,
  t: object,
  prop: PropertyTarget,
  where: string
): BTrack {
  let slot: MorphSlot;
  let name: string;
  let kind: ChannelKind;
  switch (prop.kind) {
    case 'attr':
      if (prop.name !== 'd') {
        throw bindError(
          `${where}: morph on attr:${prop.name}; it takes attr:d, CSS d, clip-path and offset-path with path(), or a plain object's path data`
        );
      }
      slot = 'data';
      name = 'attr:d';
      kind = 'attr';
      break;
    case 'css':
      if (
        prop.name !== 'd' &&
        prop.name !== 'clip-path' &&
        prop.name !== 'offset-path'
      ) {
        throw bindError(
          `${where}: morph on ${prop.name}; it takes attr:d, CSS d, clip-path and offset-path with path(), or a plain object's path data`
        );
      }
      slot = prop.name;
      name = prop.name;
      kind = 'css';
      break;
    case 'object':
      slot = 'data';
      name = prop.name;
      kind = 'object';
      break;
    default:
      throw bindError(
        `${where}: morph takes attr:d, CSS d, clip-path and offset-path with path(), or a plain object's path data`
      );
  }
  if (spec.compose === 'add') {
    throw bindError(
      `${where}: morph with compose: 'add'; a path has no arithmetic to add`
    );
  }
  const chan = channelOf(ctx, t, name, kind);
  if (chan.discrete) {
    throw bindError(
      `${where}: morph on a discrete property, whose values are kept as written`
    );
  }
  if (kind === 'object') {
    const v = (t as Record<string, unknown>)[name];
    if (typeof v !== 'string') {
      throw bindError(
        `${where}: morph on a property that holds ${typeof v}, not path data`
      );
    }
  }
  const binding = spec.morph!.bind(slot);
  const endOf = (end: EndSpec): BEnd => {
    if (end.kind === 'capture') return CAPTURED;
    if (end.kind === 'none') return NO_START;
    const raw = resolveEnd(end, spec, t, ctx);
    if (typeof raw !== 'string' || isRelative(raw)) {
      throw bindError(
        `${where}: ${raw === undefined ? 'value is undefined' : `${shownText(raw)} is not path data`}; a morph's ends are paths, never relative`
      );
    }
    const v = withPrecision(parseFor(chan, raw, spec, false), spec.precision);
    if (kind === 'object') checkObject(t, chan, raw, v);
    return { k: 'v', v };
  };
  const start = endOf(spec.start);
  const end = endOf(spec.end);
  let check: MorphCheck | null = null;
  if (start.k === 'v' && end.k === 'v') {
    check = binding.check(start.v, end.v);
    if (!check.ok) throw bindError(`${where}: ${check.why}`);
  }
  const keywords =
    spec.captured && start.k === 'c'
      ? bindKeywords(
          spec.captured,
          chan,
          end,
          spec,
          where,
          t,
          (raw) => raw,
          binding
        )
      : undefined;
  const needsCapture = start.k === 'c' || end.k === 'c';
  const startCaptured = start.k === 'c';
  const { fwd, bwd } = fillsOf(
    spec.fill,
    start,
    startCaptured,
    inWrap,
    where,
    spec.defaultFill === true
  );
  checkStrict(ctx, chan, needsCapture, where);
  const part: BPart = {
    id: ctx.nextPart++,
    chan,
    start: precise(start, spec.precision),
    end: precise(end, spec.precision),
    needsCapture,
    ease: spec.ease,
    compose: spec.compose,
    fwd,
    bwd,
    morph: { binding, check, cache: null },
    ...(keywords && { keywords }),
    slot: NO_SLOT,
    spec,
    where,
    track: undefined as unknown as BTrack,
    queued: null,
  };
  ctx.parts.push(part);
  const node: BTrack = {
    kind: 'track',
    s,
    e,
    d: e,
    lead: s,
    parts: [part],
    chans: chanSet([chan]),
  };
  part.track = node;
  return node;
}

/** A CSS number token with its unit, matched at an index. */
const NUMBER_TOKEN = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:[a-z]+|%)?/iy;
/** What can stand between tokens of a shorthand value. */
const SEPARATOR = /[\s/,]/;

/**
 * A shorthand value expanded with each number in it wrapped in calc(), and
 * unwrapped again in the longhands: `padding: -5px 2px` gives `padding-top:
 * -5px` and `padding-right: 2px`. A number is a token whether whitespace,
 * `/` or `,` stands next to it (`-5px/-5px`), and a function's contents stay
 * whole. A unitless 0 stays plain, as in the writer's calc() forms, since
 * calc(0) is a number, not a length. Null when the page refuses that too.
 */
function expandInCalc(prop: string, value: string): Map<string, string> | null {
  let changed = false;
  const out = mapTokens(value, (t, kind) => {
    if (kind !== 'number' || unitlessZero(t)) return t;
    changed = true;
    return `calc(${t})`;
  });
  if (!changed) return null;
  const m = expandShorthand(prop, out);
  if (m === null) return null;
  for (const [name, v] of m) {
    const inner = /^calc\(([^()\s]+)\)$/.exec(v);
    if (inner) m.set(name, inner[1]!);
  }
  return m;
}

/**
 * Maps the top-level tokens of a shorthand value: a number with its unit,
 * or a function call kept whole (`calc(2*10px)`), each where whitespace,
 * `/` or `,` or the ends stand next to it (`-5px/-5px`). The rest, keywords
 * and separators, is kept as it is.
 */
function mapTokens(
  value: string,
  f: (token: string, kind: 'number' | 'function') => string
): string {
  // An escaped space at the end stays (`fade2\ `), as on the other CSS
  // routes (§5.3.3).
  const s = trimValue(value);
  const ends = (j: number) => j === s.length || SEPARATOR.test(s[j]!);
  let out = '';
  let depth = 0;
  for (let i = 0; i < s.length;) {
    if (depth === 0 && (i === 0 || SEPARATOR.test(s[i - 1]!))) {
      NUMBER_TOKEN.lastIndex = i;
      const t = NUMBER_TOKEN.exec(s)?.[0];
      if (t !== undefined && ends(i + t.length)) {
        out += f(t, 'number');
        i += t.length;
        continue;
      }
      const name = /[a-z-]+\(/iy;
      name.lastIndex = i;
      const open = name.exec(s)?.[0];
      if (open !== undefined) {
        let j = i + open.length;
        for (let d = 1; j < s.length && d > 0; j++) {
          if (s[j] === '(') d++;
          else if (s[j] === ')') d--;
        }
        if (ends(j)) {
          out += f(s.slice(i, j), 'function');
          i = j;
          continue;
        }
      }
    }
    // A word is read whole, as the tokenizer reads one (`identEnd`), so an
    // escaped white space in it separates nothing: in `fade\ 2` and
    // `fade\31 2` the 2 is part of the name, no number to double.
    const word = identEnd(s, i);
    if (word > i) {
      out += s.slice(i, word);
      i = word;
      continue;
    }
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    out += s[i];
    i++;
  }
  return out;
}

/** Whether a number token is a unitless 0, which stays plain in calc(). */
function unitlessZero(t: string): boolean {
  return !/[a-z%]$/i.test(t) && Number(t) === 0;
}

/**
 * A value with every top-level value token doubled, as `calc((t) * 2)`,
 * so a token changes whatever is written inside it (`calc(10px/2)`).
 * Keywords and a unitless 0, which doubles to itself, stay as they are.
 */
function doubleTokens(value: string): string {
  return mapTokens(value, (t, kind) =>
    kind === 'number' && unitlessZero(t) ? t : `calc((${t}) * 2)`
  );
}

/** Whether every number in a longhand value is 0, or it has none. */
function zeroOrNoNumber(value: string): boolean {
  const numbers = value.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi);
  return !numbers || numbers.every((n) => Number(n) === 0);
}

/** `+=10px` for an error message. */
function relText(e: BEnd): string {
  return e.k === 'c+' || e.k === 's+'
    ? `${e.sign === 1 ? '+' : '-'}=${e.amount.text ?? formatValue(e.amount)}`
    : '';
}

/** An end as its track writes it, with its precision (§5.3.1). */
function precise(e: BEnd, p: number | undefined): BEnd {
  return e.k === 'v' && e.v.precision !== p
    ? { k: 'v', v: withPrecision(e.v, p) }
    : e;
}

/**
 * What a part's values need, given its ends: `round` for an integer CSS
 * property between integer ends, `beyond` for values the page may refuse,
 * which go down the write chain (§5.3.4). The two are decided apart: a
 * rounding part can also go down the chain.
 */
export interface EndsRule {
  readonly round?: true;
  readonly beyond?: true;
  /** A lenient check refused something the strict one throws for (§5.3.3). */
  readonly refused?: true;
  /** A morph's check on the ends, the pins' fit included (§5.12). */
  readonly morph?: MorphCheck;
}

/**
 * What a capture decides for the part that reads it, without throwing
 * (§5.3.3): the decision is stored with the capture.
 */
export function decideEnds(part: BPart, C: Value): EndsRule {
  // A morph's values skip the probes and the write chain (§5.3.3): its check
  // is what the capture decides.
  if (part.morph) {
    const { start, end } = endsFrom(part.start, part.end, C);
    return { morph: part.morph.binding.check(start!, end) };
  }
  return checkEnds(
    part.chan,
    part.start,
    part.end,
    part.spec,
    part.where,
    C,
    true
  );
}

/**
 * Checks a part's ends once they are known, at bind or when its capture is
 * first resolved (§5.3.3): a relative value must add to its base, and a CSS
 * value between the ends must be one the page accepts. Returns whether the
 * values round. `lenient` decides again for a capture re-resolved after the
 * check, which a later control moved: nothing is thrown, a relative value
 * that no longer adds shows the capture, and a value the page refuses makes
 * the part's values go down the write chain. Whether they round is decided
 * all the same, after a refused relative end too.
 */
export function checkEnds(
  chan: Channel,
  startE: BEnd,
  endE: BEnd,
  spec: TrackSpec,
  where: string,
  C?: Value,
  lenient = false
): EndsRule {
  let beyond = false;
  let refused = false;
  // switch can't go with captured (a build error), so a property with
  // captured is pointed at its values instead.
  const discrete =
    spec.captured === undefined
      ? 'set switch to make it discrete'
      : 'give captured a value the page accepts on the way to the end';
  const refuse = (message: string): void => {
    if (!lenient) throw bindError(`${where}: ${message}`);
    refused = true;
    if (chan.kind === 'css') beyond = true;
  };
  // A value as the track writes it, with its precision (§5.3.1).
  const pr = (v: Value): Value => withPrecision(v, spec.precision);
  const rule = (round = false): EndsRule => ({
    ...(round && { round: true }),
    ...(beyond && { beyond: true }),
    ...(refused && { refused: true }),
  });
  // The relative start first, then a relative end on the start it gives;
  // null when it does not add.
  const offset = (e: BEnd, b: Value | undefined): Value | undefined | null => {
    if ((e.k !== 'c+' && e.k !== 's+') || b === undefined) return undefined;
    const v = offsetValue(b, e.amount, e.sign);
    if (!v) {
      if (!lenient) {
        throw bindError(
          `${where}: ${relText(e)} cannot be added to ${b.text ?? formatValue(b)}`
        );
      }
      refused = true;
    }
    return v;
  };
  // A resolved relative value is an end, written as one: the page must
  // accept it as it must a written end (§5.3.3). Only one over a base the
  // writer puts in calc() (a capture mid-overshoot, a calc() baseline) is
  // written as such values are (§5.3.4); an add sum in range is checked.
  // The text of a value the page refuses, else null.
  const refusedText = (v: Value | undefined, base: Value): string | null => {
    if (chan.kind !== 'css' || v === undefined) return null;
    if (
      isBeyond(base) &&
      !cssAccepts(chan.name, formatValue(pr(withoutText(base))))
    )
      return null;
    const text = formatValue(pr(v));
    return cssAccepts(chan.name, text) ? null : text;
  };
  const start =
    startE.k === 'v' ? startE.v : startE.k === 'c' ? C : offset(startE, C);
  if (start === null) return rule();
  for (const [e, base] of [
    [startE, startE.k === 'c+' ? C : undefined],
    [endE, endE.k === 'c+' ? C : endE.k === 's+' ? start : undefined],
  ] as const) {
    if (!base) continue;
    const v = e === startE ? start : offset(e, base);
    if (v === null) return rule();
    const text = refusedText(v, base);
    if (text !== null)
      refuse(
        `${relText(e)} resolves to ${text}, which the page does not accept`
      );
  }
  if (chan.kind !== 'css' || spec.switchAt !== undefined) return rule();
  const { start: s, end } = endsFrom(startE, endE, C);
  if (s === undefined || !compatible(s, end)) return rule();
  if (s.type === 'discrete' || end.type === 'discrete') return rule();
  const opts = {
    ...(spec.srgb && { srgb: true }),
    ...(spec.straight && { straight: true }),
    ...(spec.wholeChannels && { wholeChannels: true }),
    ...(spec.byteAlpha && { byteAlpha: true }),
    ...(spec.precision !== undefined && { precision: spec.precision }),
  };
  // A value between the ends is written by the writer's rule: as is, or, if
  // it can lie beyond the range, down the write chain. An add delta is
  // never written, so the page need only accept it in calc() (§5.3.4).
  // Every value is checked as the track writes it, with its precision.
  const writable = (u: Value): boolean => {
    const v = pr(u);
    if (cssAccepts(chan.name, formatValue(v))) return true;
    if (spec.compose === 'add') {
      const w = formatInCalc(v);
      return w !== null && cssAccepts(chan.name, w);
    }
    return isBeyond(v) && cssValue(chan.name, v) !== null;
  };
  if (s.type === 'number' && end.type === 'number') {
    // A fractional value between the ends, which the midpoint may not be.
    let probe = (s.n + end.n) / 2;
    let p = 0.5;
    for (let k = 2; Number.isInteger(probe) && s.n !== end.n && k < 64; k++) {
      p = 1 / 2 ** k;
      probe = s.n + (end.n - s.n) * p;
    }
    const v = pr(
      markBeyond(
        { type: 'number', n: probe } as Value,
        isBeyond(s) || isBeyond(end),
        p < 0.5 ? pr(s) : pr(end)
      )
    );
    // A value can be negative where the property is not, so its magnitude
    // tells an integer property: grid-row-start and z-index refuse 2.5 and
    // take 3, so the values round (and go down the write chain, which moves
    // grid-row-start's refused 0 to 1); flex-grow takes 2.5, so a refused
    // -2.5 is out of range, not fractional, and is written in calc(). The
    // magnitude asked about is the probe's whole part and a half, and that
    // plus a half, so it is at least 1 and never the 0 grid-row-start
    // refuses, even when the probe is near 0 (1.2 → -0.8 at precision 0).
    // It is asked about as plain text whatever the precision: with
    // precision 0 a fraction is written whole, and accepted, though a value
    // rounded to 0 between the ends is not. The ends are whole as written:
    // with precision 0, an end of -1.4 is written -1.
    const a = Math.floor(Math.abs(probe));
    const whole = (n: number) =>
      Number.isInteger(Number(fmt(n, spec.precision)));
    if (
      whole(s.n) &&
      whole(end.n) &&
      !cssAccepts(chan.name, String(a + 0.5)) &&
      cssAccepts(chan.name, String(a + 1))
    )
      return rule(true);
    if (cssAccepts(chan.name, formatValue(v))) return rule();
    if (!writable(v))
      refuse(
        `the page does not accept ${cutText(formatValue(v))} between the ends, so it cannot interpolate; ${discrete}`
      );
    return rule();
  }
  // The midpoint, a point where whole numbers inside are fractional, and for
  // every number that changes, a point where it is fractional, since a slot
  // like repeat(2 → 12) is whole at 0.5 and 0.3.
  for (const p of probes(s, end)) {
    const v = pr(interpolate(pr(s), pr(end), p, opts));
    if (!writable(v)) {
      refuse(
        `the page does not accept ${cutText(formatValue(v))} between the ends, so it cannot interpolate; ${discrete}`
      );
      return rule();
    }
  }
  return rule();
}

/** Progress values to check a structured value at (§5.3.3). */
function probes(a: Value, b: Value): number[] {
  const out = [0.5, 0.3];
  if (a.type !== 'struct' || b.type !== 'struct') return out;
  // The tokens as interpolation pairs them (a capture read again).
  const [sa, sb] = withPathRead(a, b);
  sa.tokens.forEach((x, i) => {
    const y = sb.tokens[i];
    if (x.k !== 'num' || y?.k !== 'num' || x.n === y.n) return;
    const at = (p: number) => x.n + (y.n - x.n) * p;
    if (out.some((p) => !Number.isInteger(at(p)))) return;
    for (let k = 2; k < 64; k++) {
      const p = 1 / 2 ** k;
      if (!Number.isInteger(at(p))) {
        out.push(p);
        return;
      }
    }
  });
  return out;
}
