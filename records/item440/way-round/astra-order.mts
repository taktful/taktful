import { test, clock, errors } from '../vt.mjs';
import { gsap } from 'gsap';
import { createGsapGraphic } from '../src/v-main.ts';
import { defineGraphic, gdd } from '@taktful/schema';
import { Window } from 'happy-dom';
const win = new Window({ url: 'https://x/' });
Object.assign(globalThis, {
  document: win.document,
  window: win,
  HTMLElement: win.HTMLElement,
  CustomEvent: win.CustomEvent,
});
const descriptor = defineGraphic({
  id: 'cut',
  name: 'Cut',
  schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
  stepCount: 1,
  supportsNonRealTime: false,
});
const settle = () => new Promise((r) => setImmediate(r));
const tick = (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
};
async function run(k, stop, skip, stall, where, long = false, later = true) {
  gsap.globalTimeline.clear().resume();
  tick();
  errors.length = 0;
  let appended = false,
    chained = false,
    askFrame,
    appendBeforeAnswer = false,
    asked = false,
    answer,
    played,
    ends = 0,
    found,
    cuts = 0,
    called = false,
    t,
    atEnd;
  const x = { v: 0 },
    y = { v: 0 },
    z = { v: 0 };
  const cut = () => {
    cuts++;
    return k === 0 ? t.yoyo(false) : t.repeat(1);
  };
  const act = () => {
    if (asked) return;
    asked = true;
    const opts = skip ? { skipAnimation: true } : {};
    const p = stop
      ? g.stopAction(opts)
      : g.updateAction({ data: { text: 'B' }, ...opts });
    if (where !== 'then') cut();
    void p
      .then((res) => {
        answer = res?.statusCode ?? 200;
        if (where === 'then') cut();
      })
      .then(() => {
        chained = true;
      });
  };
  const observe = () => {
    found = x.v;
    if (long) return gsap.timeline().to(z, { v: 1, duration: 0.24 });
  };
  const hooks = {
    render() {},
    take() {
      t = gsap.timeline({
        repeat: k === 0 ? 1 : 2,
        yoyo: k !== 2,
        onComplete() {
          ends++;
          atEnd = x.v;
        },
      });
      return t.fromTo(
        x,
        { v: 0 },
        {
          v: 1,
          duration: 0.3,
          ease: 'none',
          immediateRender: false,
          onComplete() {
            called = true;
            if (where !== 'out') act();
          },
        }
      );
    },
    takeout: observe,
    update: () => {
      observe();
      return {};
    },
    rest: () => [[x, { v: -1 }]],
  };
  const g = createGsapGraphic(document.createElement('div'), descriptor, {
    url: 'https://x/cut.mjs',
    setup: () => hooks,
  });
  const load = await g.load({
    renderType: 'realtime',
    renderCharacteristics: {},
  });
  if (load?.statusCode !== 200) throw Error(JSON.stringify(load));
  void g.playAction({}).then((r) => {
    played = r?.statusCode ?? 200;
  });
  await settle();
  for (let i = 0; i < 30 && !called; i++) {
    tick(i === 6 ? stall : 20);
    if (called && where === 'out') act();
    if (called) askFrame = x.v;
    await settle();
  }
  if (!called) throw Error('No callback ' + JSON.stringify({ played, errors }));
  const shown = [];
  const show = () => {
    const v = +x.v.toFixed(3);
    if (v !== shown.at(-1)) shown.push(v);
  };
  show();
  for (let i = 0; i < 40; i++) {
    if (
      (i === 10 && later && (!wait || !!answer)) ||
      (i > 10 && later && wait && !!answer && !appended)
    ) {
      appended = true;
      appendBeforeAnswer = !answer;
      t.to(y, { v: 5, duration: 0.1, ease: 'none' });
    }
    tick();
    await settle();
    show();
  }
  return {
    askFrame,
    found,
    atEnd,
    ends,
    shown,
    added: y.v,
    cuts,
    answer,
    played,
    root: !!t.parent,
    chained,
    appendBeforeAnswer,
    errors: errors.slice(),
  };
}
let wait = false;
test('actions', async () => {
  gsap.ticker.wake();
  tick();
  let total = 0,
    different = 0,
    bad = 0,
    pending = 0,
    first = 0;
  const shapes = new Map();
  for (wait of [false, true])
    for (const stop of [false, true])
      for (const long of stop ? [true, false] : [false])
        for (const skip of [false, true])
          for (const stall of [20, 350])
            for (const [k, later] of [
              [0, false],
              [1, false],
              [0, true],
              [2, true],
            ]) {
              const rs = [];
              for (const mode of ['out', 'in', 'then']) {
                const r = await run(k, stop, skip, stall, mode, long, later);
                rs.push(r);
                if (
                  r.answer !== 200 ||
                  r.played !== 200 ||
                  r.errors.length ||
                  r.cuts !== 1
                )
                  bad++;
                if (!r.chained) pending++;
              }
              const [a, b, c] = rs;
              total++;
              if (a.askFrame !== c.askFrame) first++;
              if (JSON.stringify(a) !== JSON.stringify(c)) {
                different++;
                console.log('diff', wait, stop, skip, stall, k, a, c);
              }
              const shape = JSON.stringify([
                k,
                later,
                stall,
                a.found,
                b.found,
                c.found,
                a.added,
                b.added,
                c.added,
                a.ends,
                b.ends,
                c.ends,
                c.appendBeforeAnswer,
              ]);
              shapes.set(shape, (shapes.get(shape) || 0) + 1);
            }
  console.log({ total, different, first, bad, pending });
});
