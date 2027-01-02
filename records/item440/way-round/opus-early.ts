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
let V = '';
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
  let early = false;
  let upd = 0;
  let takes = 0;
  const len = V === 'slowUpdate' || V === 'early' ? 0.6 : 0.1;
  let host: any;
  const hooks: any = {
    render() {},
    take() {
      if (++takes > 1) return;
      take = gsap
        .timeline({
          ...vars,
          ...(V === 'refresh'
            ? { repeatRefresh: true }
            : V === 'delay'
              ? { repeatDelay: 0.1 }
              : V === 'endless'
                ? { repeat: -1 }
                : {}),
          ...(nested
            ? {}
            : {
                onComplete: () => {
                  ends++;
                  by('own')();
                },
              }),
          onRepeat: by('onRepeat'),
          onUpdate: () => {
            if (V === 'back' ? take.totalTime() < 0.2 : take.totalTime() > 0.2)
              by('onUpdate')();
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
      if (V === 'back') {
        take.totalTime(take.totalDuration(), true);
        take.reverse();
      }
      if (V === 'host' || V === 'hostSmooth') {
        host = gsap
          .timeline({ smoothChildTiming: V === 'hostSmooth' })
          .to({}, { duration: 20 });
        host.add(take, 0);
      }
      return nested
        ? gsap.timeline({ onComplete: () => void ends++ }).add(take)
        : take;
    },
    update() {
      upd++;
      return gsap.timeline().to(z, { v: 1, duration: len });
    },
    takeout() {
      return gsap.timeline().to(z, { v: 2, duration: len });
    },
    // No rest state for x: what the take left stays to be seen.
    rest: () =>
      V === 'restX'
        ? [
            [z, { v: 0 }],
            [x, { v: 0 }],
          ]
        : [[z, { v: 0 }]],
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
  for (let i = 0; i < 60; i++) {
    await tick(frame);
    show();
    if (V === 'early' && later && i === 4) {
      take.to(y, { v: 5, duration: 0.1, ease: 'none' });
      early = cutDone;
    }
  }
  if (!cutDone) throw new Error('no answer ' + JSON.stringify(codes));
  const before = pics.join();
  if (later && V !== 'early') take.to(y, { v: 5, duration: 0.1, ease: 'none' });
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
    upd,
  };
};
const C: any = {};
const ex: any = {};
for (V of ['slowUpdate', 'early', 'refresh'])
  for (const cut of Object.keys(CUTS))
    for (const from of ['child', 'call', 'onUpdate', 'onRepeat', 'own'])
      for (const action of ['update', 'stop', 'play'])
        for (const skip of [true, false])
          for (const [frame, stall] of [
            [20, 350],
            [20, 20],
          ] as const)
            for (const later of [false, true]) {
              const a = [
                cut,
                from,
                action,
                skip,
                frame,
                stall,
                false,
                later,
              ] as const;
              const r: any = {};
              for (const m of ['outside', 'now', 'then'] as Mode[]) {
                try {
                  r[m] = await run(m, ...a);
                } catch (e) {
                  r[m] = { fail: String(e).slice(0, 40) };
                }
              }
              if (r.outside.fail === 'Error: never called') {
                C[V + ' not called'] = (C[V + ' not called'] ?? 0) + 1;
                continue;
              }
              for (const m of ['now', 'then']) {
                const bad = Object.keys({ ...r.outside, ...r[m] }).filter(
                  (k) => r[m][k] !== r.outside[k]
                );
                const key = `${V} ${m} later=${later}: ${bad.filter((k) => k !== 'before').join('+') || 'as outside'}`;
                C[key] = (C[key] ?? 0) + 1;
                if (m === 'then' && bad.length)
                  (ex[V + later] ??= []).push([
                    a.join('|'),
                    'out ' + JSON.stringify(r.outside),
                    'now ' + JSON.stringify(r.now),
                    'then ' + JSON.stringify(r.then),
                  ]);
              }
            }
for (const [k, c] of Object.entries(C)) console.log(k, c);
for (const [k, l] of Object.entries(ex) as any) {
  console.log('##', k, l.length);
  for (const e of (k === 'refreshtrue' ? l : l.slice(0, 5)).filter(
    (e: any, i: number) => i % 2 === 0
  ))
    console.log(e.join('\n   '));
}
process.exit(0);
