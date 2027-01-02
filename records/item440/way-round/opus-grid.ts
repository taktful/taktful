import { clock, errors } from '../dom.mjs';
const { gsap } = await import('gsap');
const { defineGraphic, gdd } = await import('@taktful/schema');
const { gsapElement } = await import('../src/v-main.ts');
const R = gsap.globalTimeline;
const settle = () => new Promise<void>((r) => setImmediate(r));
const tick = async (ms = 20) => {
  clock(ms);
  gsap.ticker.tick();
  await settle();
};
type Cut = (t: any) => void;
const CUTS: Record<string, [any, Cut]> = {
  'r1y yoyo(false)': [{ repeat: 1, yoyo: true }, (t) => t.yoyo(false)],
  'r2y repeat(1)': [{ repeat: 2, yoyo: true }, (t) => t.repeat(1)],
  'r1y repeat(0)': [{ repeat: 1, yoyo: true }, (t) => t.repeat(0)],
  'r3y repeat(0)': [{ repeat: 3, yoyo: true }, (t) => t.repeat(0)],
  'r2 repeat(1)': [{ repeat: 2 }, (t) => t.repeat(1)],
  'r1 yoyo(true)': [{ repeat: 1 }, (t) => t.yoyo(true)],
};
type Mode = 'now' | 'then' | 'outside';
let n = 0;
const run = async (
  mode: Mode,
  cut: string,
  from: string,
  action: string,
  skip: boolean,
  frame: number,
  stall: number,
  nested: boolean,
  later: boolean
) => {
  R.clear().resume();
  gsap.ticker.wake();
  await tick();
  errors.length = 0;
  const [vars, f] = CUTS[cut]!;
  const x = { v: 0 },
    y = { v: 0 },
    z = { v: 0 };
  let called = false,
    due = false,
    ends = 0,
    take: any,
    answered = 0,
    cutDone = false;
  const codes: any = {};
  const cutNow = () => {
    f(take);
    cutDone = true;
  };
  const ask = () => {
    const o = { skipAnimation: skip };
    const p =
      action === 'stop'
        ? g.stopAction(o)
        : action === 'play'
          ? g.playAction({ goto: 0, ...o })
          : g.updateAction({ data: { text: 'B' }, ...o });
    Promise.resolve(p).then((r: any) => {
      answered++;
      codes[action] = r?.statusCode ?? 200;
      if (mode === 'then') cutNow();
    });
    if (mode !== 'then') cutNow();
  };
  const by = (w: string) => () => {
    if (w !== from || called) return;
    called = true;
    if (mode === 'outside') due = true;
    else ask();
  };
  let takes = 0;
  const hooks: any = {
    render() {},
    take() {
      if (++takes > 1) return;
      take = gsap
        .timeline({
          ...vars,
          ...(nested ? {} : { onComplete: () => void ends++ }),
          onRepeat: by('onRepeat'),
          onUpdate: () => {
            if (take.totalTime() > 0.2) by('onUpdate')();
          },
        })
        .fromTo(
          x,
          { v: 0 },
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            immediateRender: false,
            onComplete: by('child'),
          }
        );
      take.call(by('call'), [], 0.15);
      return nested
        ? gsap.timeline({ onComplete: () => void ends++ }).add(take)
        : take;
    },
    update() {
      return gsap.timeline().to(z, { v: 1, duration: 0.1 });
    },
    takeout() {
      return gsap.timeline().to(z, { v: 2, duration: 0.1 });
    },
    // No rest state for x: what the take left stays to be seen.
    rest: () => [[z, { v: 0 }]],
  };
  const E: any = gsapElement(
    defineGraphic({
      id: 'p',
      name: 'P',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      stepCount: 1,
      supportsNonRealTime: false,
    }),
    { url: 'https://x/p.mjs', setup: () => hooks }
  );
  const tag = `p-${n++}`;
  customElements.define(tag, E);
  const g: any = document.createElement(tag);
  document.body.append(g);
  await g.load({ renderType: 'realtime', renderCharacteristics: {} });
  await settle();
  Promise.resolve(g.playAction({})).then((r: any) => {
    codes.first = r?.statusCode ?? 200;
  });
  await settle();
  for (let i = 0; i < 200 && !called; i++) await tick(i === 6 ? stall : frame);
  if (due) {
    ask();
    await settle();
  }
  if (!called) throw new Error('never called');
  const pics: string[] = [];
  const show = () => {
    const s = String(+x.v.toFixed(2));
    if (s !== pics.at(-1)) pics.push(s);
  };
  show();
  for (let i = 0; i < 20; i++) {
    await tick(frame);
    show();
  }
  if (!cutDone) throw new Error('no answer ' + JSON.stringify(codes));
  const before = pics.join();
  if (later) take.to(y, { v: 5, duration: 0.1, ease: 'none' });
  for (let i = 0; i < 40; i++) {
    await tick(frame);
    show();
  }
  const root = R.getChildren(false).length;
  g.remove();
  await g.dispose?.({});
  return {
    pics: pics.join(),
    before,
    y: y.v,
    ends,
    codes: JSON.stringify(codes),
    root,
    err: errors.length,
  };
};
const C: any = {},
  ex: any[] = [];
let rows = 0;
const only = process.argv[2];
for (const cut of Object.keys(CUTS))
  for (const from of ['child', 'call', 'onUpdate', 'onRepeat'])
    for (const action of ['update', 'stop', 'play'])
      for (const skip of [true, false])
        for (const [frame, stall] of [
          [20, 350],
          [20, 20],
          [40, 40],
          [20, 700],
          [50, 1300],
        ] as const)
          for (const nested of [false, true])
            for (const later of [false, true]) {
              const a = [
                cut,
                from,
                action,
                skip,
                frame,
                stall,
                nested,
                later,
              ] as const;
              const r: any = {};
              for (const m of ['outside', 'now', 'then'] as Mode[]) {
                try {
                  r[m] = await run(m, ...a);
                } catch (e) {
                  r[m] = { fail: String(e) };
                }
              }
              rows++;
              for (const m of ['now', 'then']) {
                const bad = Object.keys({ ...r.outside, ...r[m] }).filter(
                  (k) => r[m][k] !== r.outside[k]
                );
                const key = `${m} skip=${skip}: ${bad.filter((k) => k !== 'before').join('+') || 'as outside'}`;
                C[key] = (C[key] ?? 0) + 1;
                if (m === 'then' && bad.length)
                  ex.push([
                    a.join('|'),
                    JSON.stringify(r.outside),
                    JSON.stringify(r.now),
                    JSON.stringify(r.then),
                  ]);
              }
            }
console.log(rows, C);
console.log('then away:', ex.length);
for (const e of ex.filter((_, i) => i % Math.ceil(ex.length / 12) === 0))
  console.log(e.join('\n   '));
await import('node:fs').then((fs) =>
  fs.writeFileSync('out/way-round.json', JSON.stringify(ex))
);
process.exit(0);
