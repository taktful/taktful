import { clock, errors } from '../vt.mjs';
import { writeFileSync } from 'node:fs';
import { gsap } from 'gsap';
const path = `../src/v-${process.env.V}.ts`;
const first = await import(path),
  copy = await import(path + '?second-copy=1');
const tick = () => {
  clock(20);
  gsap.ticker.tick();
};
gsap.ticker.wake();
tick();
const rows = [];
for (const nested of [false, true])
  for (const throwing of [false, true])
    for (const pre of [false, true]) {
      gsap.globalTimeline.clear();
      errors.length = 0;
      let ran = false,
        ends = 0;
      const x = { v: 0 },
        other = { v: 0 };
      const t = gsap.timeline({
        repeat: 1,
        yoyo: true,
        onComplete: () => ends++,
      });
      let h;
      const callback = () => {
        if (ran) return;
        ran = true;
        if (pre) gsap.globalTimeline.add(t, t.startTime());
        h.finish();
        t.yoyo(false);
        if (!pre) gsap.globalTimeline.add(t, t.startTime());
        if (throwing) throw Error('edge');
      };
      const child = gsap.timeline().fromTo(
        x,
        { v: 2 },
        {
          v: 1,
          duration: 0.2,
          ease: 'none',
          immediateRender: false,
          onComplete: callback,
        }
      );
      t.add(child);
      if (nested) first.timelineHandle(child);
      h = first.timelineHandle(t);
      const render = t.render,
        desc = Object.getOwnPropertyDescriptor(t, 'parent');
      const h2 = copy.timelineHandle(t);
      const desc2 = Object.getOwnPropertyDescriptor(t, 'parent');
      let a = false,
        b = false;
      h.finished.then(() => (a = true));
      h2.finished.then(() => (b = true));
      gsap.to(other, { v: 1, duration: 0.4, ease: 'none' });
      for (let i = 0; i < 60; i++) tick();
      await new Promise((r) => setImmediate(r));
      const f =
        gsap.core.Animation[Symbol.for('@taktful/gsap-adapter:frames:2')];
      const got = {
        nested,
        throwing,
        pre,
        ran,
        x: x.v,
        other: other.v,
        ends,
        errors: [...errors],
        settled: [a, b],
        asked: f.asked.size,
        parentWorks: t.parent === null || t.parent === gsap.globalTimeline,
        renderOnce: t.render === render,
        accessorOnce: desc.get === desc2.get,
      };
      t.restart();
      for (let i = 0; i < 40; i++) tick();
      await new Promise((r) => setImmediate(r));
      got.after = x.v;
      got.afterEnds = ends;
      got.root = gsap.globalTimeline.getChildren(false).length;
      rows.push(got);
    }
gsap.ticker.sleep();
writeFileSync(
  `out/accessor-${process.env.V}.json`,
  JSON.stringify(rows, null, 2)
);
console.log(JSON.stringify(rows));
