import { expect, test } from 'vitest';
import {
  createPlayer,
  createProgram,
  fromTo,
  loop,
  set,
  timeline,
  to,
  type Playback,
} from '../src/index.ts';
import { ExportSession } from '../src/seek.ts';
import { FakeClock } from '../test/support/fake-clock.ts';
import { eventsOf } from '../test/support/live.ts';

/**
 * The benchmark of §6: a graphic with 300 text targets and a two-hour
 * schedule of about 500 actions, with live frames and random seeks. The
 * first hour is on air with no reset: a ticker updated every 7.5 s, which
 * renders a label, counts every text target to a new number and moves its
 * opacity (captured tracks), reports a marker, and releases and places again
 * a `whileOnAir` loop. It reports frame cost and retained entries and memory
 * per ten minutes, the worst frame right after a release, the cost of
 * commands, random seeks and a rebuild. No budget is set yet (§9); the check
 * is that frame cost does not grow over the hour.
 */

const FPS = 5;
const HOUR = 3600 * 1000;
const BUCKET = 10 * 60 * 1000;

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[a.length >> 1]! : NaN;
}

function heap(): number {
  (globalThis as { gc?: () => void }).gc?.();
  const p = (
    globalThis as { process?: { memoryUsage(): { heapUsed: number } } }
  ).process;
  return p ? p.memoryUsage().heapUsed / 1024 / 1024 : NaN;
}

async function runSchedule(fps: number, journal: boolean) {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  document.body.append(root);
  const spans: HTMLElement[] = [];
  for (let i = 0; i < 300; i++) {
    const s = document.createElement('span');
    s.textContent = '0';
    s.style.opacity = '1';
    root.append(s);
    spans.push(s);
  }
  const label = document.createElement('b');
  root.append(label);
  const dot = document.createElement('i');
  dot.style.scale = '1';
  root.append(dot);
  root.style.opacity = '0';

  const clock = new FakeClock();
  const player = createPlayer({ clock });
  if (journal) player.core.journal = [];
  let actions = 0;
  let pulse: Playback | null = null;
  const placePulse = () => {
    pulse = player.play(
      loop(to(dot, { scale: 1.2, duration: 600 }), { yoyo: true })
    );
  };
  const take = (n: number) => {
    actions++;
    player.play(fromTo(root, { opacity: 0 }, { opacity: 1, duration: 500 }));
    player.play(set(spans, { text: (_: unknown, i: number) => n + i }));
    placePulse();
  };
  const takeout = () => {
    actions++;
    const out = player.play(to(root, { opacity: 0, duration: 500 }));
    void player.after(out, () => {
      pulse?.release();
      pulse = null;
      player.reset();
    });
  };
  let markers = 0;
  player.on('marker', () => markers++);
  const ticker = (k: number) => {
    actions++;
    player.update(() => (label.textContent = `tick ${k}`));
    pulse?.release();
    placePulse();
    player.play(
      timeline()
        .to(spans, {
          text: (_: unknown, i: number) => k * 1000 + i,
          opacity: k % 2 ? 0.6 : 1,
          duration: 300,
        })
        .marker('tick', k)
    );
  };

  // The schedule: actions by time.
  const schedule: [number, () => void][] = [[0, () => take(0)]];
  for (let k = 1; k * 7500 < HOUR; k++)
    schedule.push([k * 7500, () => ticker(k)]);
  schedule.push([HOUR, takeout]);
  for (let c = 0; c < 18; c++) {
    const t = HOUR + 1000 + c * 200_000;
    schedule.push([t, () => take(c * 7)]);
    schedule.push([t + 100_000, takeout]);
  }
  schedule.sort((a, b) => a[0] - b[0]);

  const rows: {
    minutes: number;
    frames: number;
    meanFrameMs: number;
    medianFrameMs: number;
    maxFrameMs: number;
    maxVisited: number;
    entries: number;
    heapMb: number;
  }[] = [];
  let bucketStart = 0;
  let times: number[] = [];
  let maxVisited = 0;
  let sum = 0;
  let max = 0;
  let frames = 0;
  let next = 0;
  let commandSum = 0;
  let commandMax = 0;
  let commands = 0;
  let afterRelease = 0;
  let released = false;
  for (let t = 0; t <= 2 * HOUR; t += 1000 / fps) {
    while (next < schedule.length && schedule[next]![0] <= t) {
      clock.advance(schedule[next]![0]);
      const c = performance.now();
      schedule[next]![1]();
      const dc = performance.now() - c;
      commandSum += dc;
      commandMax = Math.max(commandMax, dc);
      commands++;
      released = true;
      next++;
      // Let deliveries run, as the event loop would.
      await new Promise((r) => setTimeout(r, 0));
    }
    clock.advance(t);
    const s = performance.now();
    clock.tick();
    const d = performance.now() - s;
    if (released && t < HOUR) afterRelease = Math.max(afterRelease, d);
    released = false;
    sum += d;
    max = Math.max(max, d);
    times.push(d);
    maxVisited = Math.max(maxVisited, player.core.visited);
    frames++;
    if (t - bucketStart >= BUCKET) {
      await new Promise((r) => setTimeout(r, 0));
      rows.push({
        minutes: Math.round(t / 60000),
        frames,
        meanFrameMs: +(sum / frames).toFixed(4),
        medianFrameMs: +median(times).toFixed(4),
        maxFrameMs: +max.toFixed(3),
        maxVisited,
        entries: player.core.entries.length,
        heapMb: +heap().toFixed(1),
      });
      bucketStart = t;
      sum = 0;
      max = 0;
      times = [];
      maxVisited = 0;
      frames = 0;
    }
  }
  player.dispose();
  return {
    rows,
    actions,
    player,
    markers,
    afterRelease,
    commandMean: commandSum / commands,
    commandMax,
  };
}

test('two hours on air: frame cost and retained memory', async () => {
  // Without the test journal, which would keep every placement alive.
  const { rows, actions, markers, afterRelease, commandMean, commandMax } =
    await runSchedule(FPS, false);
  console.log(
    `actions: ${actions}, markers: ${markers}, forced gc: ${typeof (globalThis as { gc?: unknown }).gc === 'function'}`
  );
  console.table(rows);
  console.log(
    `worst on-air frame right after a release: ${afterRelease.toFixed(3)} ms`
  );
  console.log(
    `commands: ${commandMean.toFixed(3)} ms mean, ${commandMax.toFixed(3)} ms max`
  );
  expect(markers).toBeGreaterThan(400);
  // Again with the journal, slowly, to export the same schedule.
  const { player } = await runSchedule(0.2, true);

  // Random seeks on the exported program.
  const program = createProgram();
  const session = new ExportSession(program, {
    load: () => {},
    events: eventsOf(player.core.journal!),
  });
  session.seek(2 * HOUR);
  let seekSum = 0;
  let a = 7;
  const seeks = 300;
  for (let i = 0; i < seeks; i++) {
    a = (a * 1103515245 + 12345) % 2147483648;
    const T = (a / 2147483648) * 2 * HOUR;
    const s = performance.now();
    program.write(T);
    seekSum += performance.now() - s;
  }
  console.log(
    `random seek (write only, ${program.core.entries.length} entries): ${(seekSum / seeks).toFixed(3)} ms mean`
  );
  // A seek back across renders rebuilds from the start (§5.6).
  const rebuildsBefore = session.rebuilds;
  const r0 = performance.now();
  session.seek(HOUR / 2);
  const rebuild = performance.now() - r0;
  expect(session.rebuilds).toBe(rebuildsBefore + 1);
  console.log(
    `rebuild to half an hour in (${program.core.entries.length} entries): ${rebuild.toFixed(1)} ms`
  );

  // Frame cost over the on-air hour must not grow with covered placements:
  // the targets a frame visits are counted, and the median frame time, which
  // a collection pause does not move, is compared.
  const onAir = rows.filter((r) => r.minutes <= 60);
  for (const r of onAir) expect(r.maxVisited).toBeLessThanOrEqual(302);
  const first = onAir[0]!.medianFrameMs;
  const last = onAir[onAir.length - 1]!.medianFrameMs;
  console.log(
    `on-air median frame cost: first ten minutes ${first} ms, last ${last} ms`
  );
  expect(last).toBeLessThan(first * 1.5 + 0.05);
});

test('a ticker whose render re-creates its spans: frames, updates and export writes visit only the live targets', async () => {
  // The render re-creates the 300 spans each update, which live playback
  // allows (§5.6). Placements bound to the old spans stay in the period, so
  // every update adds 600 channels of targets that are gone. A write puts
  // a detached target back once and then no longer visits it, so the
  // targets a frame visits stay at the live count however many the period
  // bound; the frame cost is printed for information.
  document.body.innerHTML = '';
  const root = document.createElement('div');
  document.body.append(root);
  let spans: HTMLElement[] = [];
  const make = () => {
    for (const s of spans) s.remove();
    spans = [];
    for (let i = 0; i < 300; i++) {
      const s = document.createElement('span');
      s.textContent = '0';
      s.style.opacity = '1';
      root.append(s);
      spans.push(s);
    }
  };
  make();
  const clock = new FakeClock();
  const player = createPlayer({ clock });
  const MIN = 60_000;
  const rows: {
    minutes: number;
    meanFrameMs: number;
    medianUpdateMs: number;
    targets: number;
    meanVisited: number;
    maxVisited: number;
    maxUpdateVisited: number;
  }[] = [];
  let sum = 0;
  let n = 0;
  let visited = 0;
  let maxVisited = 0;
  let updates: number[] = [];
  let maxUpdateVisited = 0;
  let k = 0;
  for (let t = 0; t <= 4 * MIN; t += 1000 / FPS) {
    if (t % 7500 === 0) {
      clock.advance(t);
      k++;
      const u = performance.now();
      player.update(() => make());
      updates.push(performance.now() - u);
      // The second write visits the awake targets: the 300 spans the render
      // detached, and none of the thousands it detached before.
      maxUpdateVisited = Math.max(maxUpdateVisited, player.core.visited);
      player.play(
        timeline().to(spans, {
          text: (_: unknown, i: number) => k * 1000 + i,
          opacity: k % 2 ? 0.6 : 1,
          duration: 300,
        })
      );
      await new Promise((r) => setTimeout(r, 0));
    }
    clock.advance(t);
    const s = performance.now();
    clock.tick();
    sum += performance.now() - s;
    visited += player.core.visited;
    maxVisited = Math.max(maxVisited, player.core.visited);
    n++;
    if (t > 0 && t % MIN === 0) {
      rows.push({
        minutes: t / MIN,
        meanFrameMs: +(sum / n).toFixed(4),
        medianUpdateMs: +median(updates).toFixed(3),
        targets: player.core.period.byTarget.size,
        meanVisited: +(visited / n).toFixed(1),
        maxVisited,
        maxUpdateVisited,
      });
      sum = 0;
      n = 0;
      visited = 0;
      maxVisited = 0;
      updates = [];
      maxUpdateVisited = 0;
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  // An update with no render visits the live spans only.
  player.update();
  expect(player.core.visited).toBeLessThanOrEqual(300);
  player.dispose();
  console.table(rows);
  const last = rows[rows.length - 1]!;
  // Bound by the end: 300 live spans and 4800 gone (an update every 15 s).
  expect(last.targets).toBeGreaterThan(5000);
  for (const r of rows) {
    // A frame visits the live spans; a frame that writes nothing new
    // visits none.
    expect(r.meanVisited).toBeLessThanOrEqual(300);
    expect(r.maxVisited).toBeLessThanOrEqual(300);
    expect(r.maxUpdateVisited).toBeLessThanOrEqual(300);
  }
  expect(last.meanVisited).toBeLessThanOrEqual(rows[0]!.meanVisited + 1);
  // Export of the same schedule: an update and a placement per tick, and
  // frames written in between.
  document.body.innerHTML = '';
  const root2 = document.createElement('div');
  document.body.append(root2);
  spans = [];
  const make2 = () => {
    for (const s of spans) s.remove();
    spans = [];
    for (let i = 0; i < 300; i++) {
      const s = document.createElement('span');
      s.textContent = '0';
      s.style.opacity = '1';
      root2.append(s);
      spans.push(s);
    }
  };
  make2();
  const program = createProgram();
  let exportVisited = 0;
  let updateVisited = 0;
  k = 0;
  for (let t = 0; t <= 4 * MIN; t += 1000 / FPS) {
    if (t % 7500 === 0) {
      k++;
      program.update(t, make2);
      updateVisited = Math.max(updateVisited, program.core.visited);
      program.place(
        timeline().to(spans, {
          text: (_: unknown, i: number) => k * 1000 + i,
          opacity: k % 2 ? 0.6 : 1,
          duration: 300,
        }),
        { at: t }
      );
    }
    program.write(t);
    exportVisited = Math.max(exportVisited, program.core.visited);
  }
  console.log(
    `export: ${program.core.period.byTarget.size} targets bound, at most ${exportVisited} visited by a write, ${updateVisited} by an update`
  );
  expect(program.core.period.byTarget.size).toBeGreaterThan(5000);
  expect(exportVisited).toBeLessThanOrEqual(300);
  expect(updateVisited).toBeLessThanOrEqual(300);
});

test('an hour on air of updates that let go: frame cost, placements kept and the export walk stay flat', async () => {
  // The song-contest scoreboard's shape (SOAK.md, "Reading: song-contest"):
  // a take that fills forwards, then an in-place update every 8 s, each
  // placing an `out` whose tweens have `fill: 'none'` and an `in` whose
  // tweens have `fill: 'backwards'` on some of 26 rows. Every update's
  // placements let go at their ends, and nothing resets. The skip of quiet
  // placements (§5.4.6) and the drop of spent ones (§5.7) keep a frame from
  // walking them; without them it grows with the hour.
  const rows = Array.from({ length: 26 }, (_, i) => ({
    x: 0,
    y: i * 40,
    opacity: 1,
  }));
  const UPDATE = 8000;
  const updates = Math.floor(HOUR / UPDATE);
  const lin = { ease: 'linear' } as const;
  let a = 11;
  const rand = () => (a = (a * 1103515245 + 12345) % 2147483648) / 2147483648;
  /** The animations of update k, the same live and in export. */
  const step = (k: number) => {
    const moved = rows.filter(() => rand() < 0.4);
    const out = timeline({ defaults: { duration: 200, fill: 'none', ...lin } });
    const inn = timeline({
      defaults: { duration: 400, fill: 'backwards', ...lin },
    });
    for (const r of moved) {
      out.to(r, { opacity: 0.5 }, 0);
      inn.fromTo(r, { x: -20 }, { x: 0 }, 0);
      inn.fromTo(r, { y: r.y + 10 }, { y: (k * 7 + r.y) % 1040 }, 0);
    }
    return [out, inn];
  };
  const take = () =>
    fromTo(rows, { opacity: 0 }, { opacity: 1, duration: 500 });

  const clock = new FakeClock();
  const player = createPlayer({ clock });
  player.play(take());
  const table: {
    minutes: number;
    medianFrameMs: number;
    maxFrameMs: number;
    placements: number;
    heapMb: number;
  }[] = [];
  let times: number[] = [];
  let k = 0;
  for (let t = 0; t <= HOUR; t += 1000 / FPS) {
    if (k < updates && (k + 1) * UPDATE <= t) {
      k++;
      clock.advance(k * UPDATE);
      for (const anim of step(k)) player.play(anim);
    }
    clock.advance(t);
    const s = performance.now();
    clock.tick();
    times.push(performance.now() - s);
    if (t > 0 && t % BUCKET === 0) {
      await new Promise((r) => setTimeout(r, 0));
      table.push({
        minutes: t / 60000,
        medianFrameMs: +median(times).toFixed(4),
        maxFrameMs: +Math.max(...times).toFixed(3),
        placements: player.core.entries.filter((e) => e.kind === 'place')
          .length,
        heapMb: +heap().toFixed(1),
      });
      times = [];
    }
  }
  player.dispose();
  console.table(table);

  // Export: the same schedule on a program, which keeps every placement.
  a = 11;
  for (const r of rows) Object.assign(r, { x: 0, opacity: 1 });
  rows.forEach((r, i) => (r.y = i * 40));
  const program = createProgram();
  const b0 = performance.now();
  program.place(take(), { at: 0 });
  for (let j = 1; j <= updates; j++)
    for (const anim of step(j)) program.place(anim, { at: j * UPDATE });
  const build = performance.now() - b0;
  const frameAt = (T: number) => {
    const s = performance.now();
    for (let i = 0; i < 50; i++) program.write(T + i * 20);
    return (performance.now() - s) / 50;
  };
  const early = frameAt(5 * 60 * 1000);
  const late = frameAt(HOUR - 60 * 1000);
  console.log(
    `export: ${program.core.entries.length} entries, build ${build.toFixed(0)} ms; a frame 5 min in ${early.toFixed(3)} ms, 59 min in ${late.toFixed(3)} ms`
  );

  for (const r of table) expect(r.placements).toBeLessThan(10);
  const first = table[0]!.medianFrameMs;
  const last = table[table.length - 1]!.medianFrameMs;
  expect(last).toBeLessThan(first * 1.5 + 0.05);
  expect(late).toBeLessThan(early * 3 + 0.1);
});
