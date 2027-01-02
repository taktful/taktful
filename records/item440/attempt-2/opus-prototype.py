s = open('src/v-main.ts').read()
def r(a, b, n=1):
    global s
    assert s.count(a) == n, (s.count(a), a)
    s = s.replace(a, b)

# --- the stack of draws ---------------------------------------------------
r("""const guardTween = (tween: gsap.core.Animation) => {
  const inner = tween as unknown as Inner;
  const { render } = inner;
  inner.render = function (this: Inner, time, muted, force) {
""", """/** One draw (or seek) that is running now. */
interface Entry {
  it: object;
  parent: unknown;
  tTime: number;
  time: number;
  args?: unknown[];
  drawn?: unknown;
  failed?: { error: unknown };
  seek?: boolean;
  /** The entry before it is the draw of the timeline (or tween) it is in. */
  linked?: boolean;
  /** A finish() has ended what this draws: GSAP's draw must not go on. */
  dropped?: boolean;
  /** The callback has sought it while this draws it. */
  disturbed?: boolean;
}
const stack: Entry[] = ((gsap as any).__stack440 ??= []);
/** The outermost draw in which a finish() ended its draw. */
const finishedIn: WeakMap<object, unknown> = ((gsap as any).__at440 ??= new WeakMap());
/** Whether that one still runs, and is the root's. */
const stillIn = (it: object) =>
  stack[0]?.it === gsap.globalTimeline && finishedIn.get(it) === stack[0];
/** Whether GSAP's own loop is what runs now, with no callback or seek in between. */
const onlyGsap = () => stack.every((e) => !e.seek && !(e.it instanceof gsap.core.Tween));
/** Thrown by a child's draw as it returns, never through a callback. */
const UNWIND = ((gsap as any).__unwind440 ??= { unwind: true });
const holderOf = (it: any) =>
  it.parent instanceof gsap.core.Tween ? it.parent : (it.parent as object);
const entering = (it: object, seek = false): Entry => {
  const entry: Entry = { it, seek, parent: (it as any).parent, tTime: (it as any)._tTime, time: (it as any)._time };
  if (seek) for (const e of stack) if (e.it === it) e.disturbed = true;
  const above = stack[stack.length - 1];
  entry.linked = !!above && !above.seek && (above.it === it || holderOf(it) === above.it);
  stack.push(entry);
  return entry;
};
/** Ends the entry, and the draw around it too if that one is dropped. */
const leaving = (entry: Entry) => {
  const popped = stack.pop();
  if (popped !== entry) throw new Error('stack440');
};
/** Lets GSAP draw it again to where it is going: what is there stays as it is. */
const again440 = ({ it: of, tTime, time }: Entry, locked: boolean) => {
  const it = of as any;
  it._lock = 0;
  // At a repeat, before its onRepeat: GSAP makes the repeat again.
  if (locked) {
    it._tTime = tTime;
    it._time = time;
    return;
  }
  const round = (at: number) => Math.max(0, Math.ceil(at / (it.duration() + (it.repeatDelay?.() ?? 0)) - 1e-6) - 1);
  const now = round(it._tTime);
  const back = round(tTime) === now ? time > it._time : it._tTime < tTime !== !!(it.yoyo?.() && now & 1);
  it._tTime += it._tTime ? -1e-8 : 1e-8;
  if (it._time || back) it._time += back ? 1e-8 : -1e-8;
  else it._time = 1e-8;
};
const onward = (entry: Entry) => {
  const above = stack[stack.length - 1];
  if (entry.dropped && above?.dropped) throw UNWIND;
};
if (!(gsap as any).__root440) {
  (gsap as any).__root440 = true;
  const root = gsap.globalTimeline as unknown as Inner;
  const { render } = root;
  root.render = function (this: Inner, ...args) {
    const entry = entering(root);
    try {
      return render.apply(this, args);
    } finally {
      leaving(entry);
    }
  };
}
const guardTween = (tween: gsap.core.Animation) => {
  const inner = tween as unknown as Inner;
  const { render: bare } = inner;
  const render: Inner['render'] = function (this: Inner, time, muted, force) {
    const entry = entering(tween);
    try {
      bare.call(this, time, muted, force);
    } catch (error) {
      if (error !== UNWIND || !entry.dropped) throw error;
    } finally {
      leaving(entry);
    }
    onward(entry);
    return this;
  };
  inner.render = function (this: Inner, time, muted, force) {
""")
r("""      return render.call(this, time, muted, force);
    } catch (error) {
      thenBack(tween);""", """      return render.call(this, time, muted, force);
    } catch (error) {
      if (error === UNWIND) throw error;
      thenBack(tween);""")
# seeks are barriers
r("""    if (args.length === 0) return totalTime.call(this);
""", """    if (args.length === 0) return totalTime.call(this);
    // An animation of it that the callback made, drawn at its own start.
    if (stillIn(animation) && onlyGsap()) {
      const at = Math.min(animation.totalTime(), animation.totalDuration());
      if (Math.abs((args[0] as number) - at) < 1e-6) return this;
    }
""")
r("""    try {
      return totalTime.apply(this, args);
    } catch (error) {
      putBackTo(found);
      throw error;
    } finally {""", """    const entry = entering(animation, true);
    try {
      return totalTime.apply(this, args);
    } catch (error) {
      putBackTo(found);
      throw error;
    } finally {
      leaving(entry);""")

# --- finish() -------------------------------------------------------------
r("""    const back = timeline.reversed();
    if (inDraw) {
      const total""", """    const back = timeline.reversed();
    const from = inDraw && !closing && !over ? dropFrom() : -1;
    if (from >= 0) {
      // Everything from its outermost draw to the callback's tween is over, as
      // if the frame had returned: then this is a finish() outside a draw.
      const dropped = stack.slice(from);
      dropped.forEach((entry, i) => {
        entry.dropped = true;
        if (i === dropped.length - 1 || dropped[i - 1]?.it === entry.it) return;
        again440(entry, dropped[i + 1]!.it === entry.it);
      });
      finishedIn.set(timeline, stack[0]);
      inDraw = false;
      // The rest of that draw first, with the callbacks due in it.
      frames.drawn = dropped[0]!.drawn as never;
      try {
        (inner.render as any).apply(timeline, dropped[0]!.args);
      } catch (error) {
        dropped[0]!.failed = { error };
      }
      inDraw = false;
      frames.drawn = undefined;
      frames.asked.delete(timeline);
    }
    if (inDraw) {
      const total""")
r("""  frames.finish.set(timeline, () => {""", """  /**
   * Where its outermost draw is in the stack, if GSAP alone is between that and
   * the callback that runs now, and that is one of a tween's in it. Else -1.
   */
  const dropFrom = () => {
    if (ELIGIBLE) return -1;
    let at = stack.length - 1;
    if (!(stack[at]?.it instanceof gsap.core.Tween) || stack[at]!.seek) return -1;
    for (; at >= 0 && stack[at]!.it !== timeline; at--) {
      if (!stack[at]!.linked || stack[at]!.dropped || stack[at]!.disturbed) return -1;
      // The callback has invalidated it: GSAP starts it anew.
      if (at < stack.length - 1 && !(stack[at]!.it as any)._initted) return -1;
      // The callback took it out.
      if (stack[at]!.it !== stack[at - 1]!.it && holderOf(stack[at]!.it) !== stack[at - 1]!.it) return -1;
    }
    if (at < 0 || stack[at]!.seek || stack[at]!.dropped) return -1;
    while (stack[at - 1]?.it === timeline && !stack[at - 1]!.seek && stack[at]!.linked) at--;
    if (!inner._initted) return -1;
    for (let i = at; i < stack.length; i++) if (stack[i]!.disturbed) return -1;
    if (stack[at]!.parent !== timeline.parent) return -1;
    for (let i = 0; i < at; i++) if (stack[i]!.it === timeline && !stack[i]!.seek && !stack[i]!.dropped) return -1;
    return at;
  };
  frames.finish.set(timeline, () => {""")
import os
r("ELIGIBLE", os.environ.get('ELIG', "!(timeline.repeat() > 0) || timeline.reversed()"))

# --- the take's own render ------------------------------------------------
r("""  const { render: plain } = inner;
""", """  const { render: bare } = inner;
  /** GSAP's draw of it, which a finish() may end early. */
  const plain: Inner['render'] = function (this: Inner, time, muted, force) {
    const entry = stack[stack.length - 1];
    try {
      bare.call(this, time, muted, force);
    } catch (error) {
      if (error !== UNWIND && entry?.it === timeline && entry.dropped && framed) {
        thenBack(timeline);
        report(error);
        throw UNWIND;
      }
      throw error;
    }
    if (entry?.it === timeline && entry.dropped) throw UNWIND;
    return this;
  };
""")
# callers that catch
r("""        return this;
      } catch (error) {
        thenBack(timeline);
        putBackTo(found);
        try {
          if (!inside) close();""", """        return this;
      } catch (error) {
        if (error === UNWIND) throw error;
        thenBack(timeline);
        putBackTo(found);
        try {
          if (!inside) close();""")
r("""        render.call(this, at, silent, force);
        return true;
      } catch (error) {
        failed = true;""", """        render.call(this, at, silent, force);
        return true;
      } catch (error) {
        if (error === UNWIND) throw error;
        failed = true;""")
r("""      // No test needs it: the next frame does the same. It takes a restart()""", """      framed = false;
      // No test needs it: the next frame does the same. It takes a restart()""")
r("""    const outer = frames.drawn;
    frames.drawn = timeline;
""", """    const outer = frames.drawn;
    frames.drawn = timeline;
    framed = true;
""")
r("""  /** closeAsked() draws it at its end now. */
  let closing = false;""", """  /** The draw that runs now is a frame's. */
  let framed = false;
  /** closeAsked() draws it at its end now. */
  let closing = false;""")
r("""      const astray = Math.abs(child.totalTime() - there) > 1e-6;""", """      const astray = Math.abs(child.totalTime() - there) > 1e-6 && !(stillIn(timeline) && (child as any)._lazy);""")
# the outermost layer
r("""      // Of a finish() in the draws after an error. No test needs it.
      if (!inside) frames.asked.delete(timeline);
    }
  };
""", """      // Of a finish() in the draws after an error. No test needs it.
      if (!inside) frames.asked.delete(timeline);
    }
  };
  let sat = false;
  const { render: guarded } = inner;
  inner.render = function (this: Inner, time, muted, force) {
    // The loop of the one around it may meet it again in that frame.
    if (sat && stillIn(timeline) && onlyGsap()) return this;
    const entry = entering(timeline);
    Object.assign(entry, { args: [time, muted, force], drawn: frames.drawn });
    const was = framed;
    sat = false;
    try {
      guarded.call(this, time, muted, force);
    } catch (error) {
      if (error !== UNWIND || !entry.dropped) throw error;
      if (entry.failed) throw entry.failed.error;
      if (stack[stack.length - 2]?.it !== timeline)
        sat = true;
    } finally {
      framed = was;
      leaving(entry);
    }
    onward(entry);
    return this;
  };
""")
open('src/v-%s.ts' % os.environ.get('OUT', 'cand'), 'w').write(s)
