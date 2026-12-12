import { mount } from '@taktful/vite/testing';
import { expect, test } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// The Web Animations animator in a browser, where the events it listens to
// come a frame late and the browser removes replaced animations. The pane
// keeps its take and pulse animations and returns them every time.

const state = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.pane', (el) => ({
    opacity: Number(getComputedStyle(el).opacity),
    animations: el.getAnimations().length,
  }));

const frames = (g: Awaited<ReturnType<typeof mount>>) =>
  g.host(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

test('a take returned again shows again, and every stop goes back to rest', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning') warnings.push(m.text());
  });
  const g = await mount(page, 'pane', { outDir });
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
  for (let round = 0; round < 3; round++) {
    await g.play();
    await frames(g);
    expect((await state(g)).opacity).toBe(1);
    await g.stop();
    await frames(g);
    expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
  }
  // The rest state, --on: ' ' in it, set without a word.
  expect(warnings).toEqual([]);
  expect(await g.eval('.pane', (el) => el.style.cssText)).toContain('--on');
});

test('a play right after a stop: the late cancel event does not let the take go', async ({
  page,
}) => {
  // The graphic plays the take itself: what is tested is the event alone.
  const g = await mount(page, 'pane', { outDir, data: { text: 'self' } });
  await g.play();
  // The stop's reset cancels the take; the play returns it before the
  // browser fires that cancel.
  await g.together([['stopAction'], ['playAction']]);
  await frames(g);
  expect((await state(g)).opacity).toBe(1);
  await g.stop();
  await frames(g);
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
});

test('a reversed action filling backwards is cancelled by the next reset', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir, data: { text: 'self' } });
  await g.play();
  // Skipped: finished by finish(), not by waiting. (Chromium now and then
  // never settles a backwards animation's finished promise under load.)
  await g.custom('dim', null, { skipAnimation: true });
  await frames(g);
  const scale = () =>
    g.eval('.pane', (el) => new DOMMatrix(getComputedStyle(el).transform).a);
  expect(await scale()).toBe(1.5);
  await g.stop();
  await frames(g);
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
  expect(await scale()).toBe(1);
});

test('a take the browser removed on air still plays at the next play', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir });
  await g.play();
  // The update's in replaces the take; the browser removes it.
  await g.update({ text: 'Updated' });
  await frames(g);
  await g.stop();
  await frames(g);
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
  const { ms } = await g.timed('playAction');
  expect(ms).toBeGreaterThan(80);
  await frames(g);
  expect((await state(g)).opacity).toBe(1);
  await g.stop();
  await frames(g);
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
});

test('a pulse kept and returned again plays every time, and shows', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir });
  await g.play({ skipAnimation: true });
  for (let round = 0; round < 3; round++) {
    // Its scale at its first frame inside its 300 ms, and how long the
    // action took. Waited for, not a count of frames: under load the pulse
    // can start later than two frames in, and read scale 1 there (issue 1,
    // item 210). If the action ends before such a frame, the scale is 1.
    const [scale, ms] = await g.host(async (el) => {
      const start = performance.now();
      const pane = el.shadowRoot!.querySelector('.pane')!;
      let ended = false;
      const done = (
        el as unknown as { customAction(p: object): Promise<unknown> }
      )
        .customAction({ id: 'pulse', payload: null })
        .finally(() => (ended = true));
      let now = 1;
      while (!ended) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const pulse = pane
          .getAnimations()
          .find((a) =>
            (a.effect as KeyframeEffect)
              .getKeyframes()
              .some((k) => k.scale === '1.2')
          );
        const t = Number(pulse?.currentTime ?? 0);
        if (pulse?.playState === 'running' && t > 0 && t < 300) {
          now = Number(getComputedStyle(pane).scale);
          break;
        }
      }
      await done;
      return [now, performance.now() - start];
    });
    expect(scale).toBeGreaterThan(1);
    expect(ms).toBeGreaterThan(250);
    await frames(g);
  }
});

test('getAnimations() returned as it is: the take stays, the CSS blink runs on', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir });
  const blinks = () =>
    g.eval('.dot', (el) =>
      el
        .getAnimations()
        .filter((a) => 'animationName' in a)
        .map((a) => a.playState)
    );
  expect(await blinks()).toEqual(['running']);
  await g.play();
  await frames(g);
  // Not waiting for the endless blink, not playing the finished take again.
  const { ms } = await g.timed('customAction', { id: 'all', payload: null });
  expect(ms).toBeLessThan(100);
  expect((await state(g)).opacity).toBe(1);
  // A skipped one, and a stop: the blink is not finished or cancelled.
  await g.custom('all', null, { skipAnimation: true });
  await g.stop();
  await frames(g);
  expect(await blinks()).toEqual(['running']);
  await g.play();
  await frames(g);
  expect(await blinks()).toEqual(['running']);
});

test('a CSS transition in a list: finished by a skip, never cancelled; the loop runs on', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir });
  const dot = () =>
    g.eval('.dot', (el) => ({
      scale: getComputedStyle(el).scale,
      css: el
        .getAnimations()
        .filter((a) => 'animationName' in a)
        .map((a) => a.playState),
      script: el
        .getAnimations()
        .filter((a) => !('animationName' in a) && !('transitionProperty' in a))
        .map((a) => a.playState),
    }));
  await g.play({ skipAnimation: true });
  await frames(g);
  expect((await dot()).script).toEqual(['running']);
  await g.custom('grow', null, { skipAnimation: true });
  // The transition shows its end at once; the blink and the loop run on.
  expect(await dot()).toEqual({
    scale: '2',
    css: ['running'],
    script: ['running'],
  });
  // Waited for when not skipped: 300 ms back to scale 1.
  const { ms } = await g.timed('customAction', { id: 'grow', payload: null });
  expect(ms).toBeGreaterThan(250);
  expect((await dot()).script).toEqual(['running']);
  await g.stop();
  await frames(g);
  expect(await dot()).toEqual({ scale: 'none', css: ['running'], script: [] });
});

test('a whileOnAir() returning getAnimations() leaves the take to its action', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir, data: { text: 'list' } });
  const { ms } = await g.timed('playAction');
  expect(ms).toBeGreaterThan(80);
  expect((await state(g)).opacity).toBe(1);
  await g.stop({ skipAnimation: true });
  // Skipped, the take is finished by its action, not left at its start.
  await g.play({ skipAnimation: true });
  expect((await state(g)).opacity).toBe(1);
});

test('a loop restarted by in-place updates leaves the finished take on screen', async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir, data: { text: 'list' } });
  await g.play();
  await frames(g);
  // Each update restarts the loop, which lists the finished take.
  for (const text of ['list 2', 'list 3']) {
    await g.update({ text });
    await frames(g);
  }
  expect((await state(g)).opacity).toBe(1);
  // At the take's end, not the rest state's translateX(-40px).
  expect(
    await g.eval(
      '.pane',
      (el) => new DOMMatrix(getComputedStyle(el).transform).isIdentity
    )
  ).toBe(true);
  // Owned by no handle, the take is still cancelled by the stop's reset.
  await g.stop();
  await frames(g);
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
});

test("a kept filling animation the hook plays again is its action's, after a restarted loop listed it", async ({
  page,
}) => {
  const g = await mount(page, 'pane', { outDir, data: { text: 'list' } });
  const rotate = () => g.eval('.pane', (el) => getComputedStyle(el).rotate);
  await g.play({ skipAnimation: true });
  // Idle until played, so the first loop does not list it.
  await g.custom('swell', null, { skipAnimation: true });
  expect(await rotate()).toBe('10deg');
  // The loop restarts in place and lists the finished swell, filling:
  // whileOnAir() returns getAnimations(), where it stays.
  const swells = () =>
    g.eval('.pane', (el) =>
      el
        .getAnimations()
        .filter((a) =>
          (a.effect as KeyframeEffect).getKeyframes().some((k) => k.rotate)
        )
        .map((a) => a.playState)
    );
  expect(await swells()).toEqual(['finished']);
  await g.update({ text: 'list 2' }, { skipAnimation: true });
  await frames(g);
  expect(await swells()).toEqual(['finished']);
  expect(await rotate()).toBe('10deg');
  // Played again by the hook: part way at its first frame inside its
  // 300 ms, and waited for. Waited for, not two frames in, as the pulse is
  // (issue 1, item 210); if the action ends first, the rotation is 10.
  const [part, ms] = await g.host(async (el) => {
    const start = performance.now();
    const pane = el.shadowRoot!.querySelector('.pane')!;
    let ended = false;
    const done = (
      el as unknown as { customAction(p: object): Promise<unknown> }
    )
      .customAction({ id: 'swell', payload: null })
      .finally(() => (ended = true));
    let now = 10;
    while (!ended) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const swell = pane
        .getAnimations()
        .find((a) =>
          (a.effect as KeyframeEffect).getKeyframes().some((k) => k.rotate)
        );
      const t = Number(swell?.currentTime ?? 0);
      if (swell?.playState === 'running' && t > 0 && t < 300) {
        now = parseFloat(getComputedStyle(pane).rotate);
        break;
      }
    }
    await done;
    return [now, performance.now() - start];
  });
  expect(part).toBeGreaterThan(0);
  expect(part).toBeLessThan(10);
  expect(ms).toBeGreaterThan(250);
  expect(await rotate()).toBe('10deg');
  // The stop's reset cancels it: back to rest.
  await g.stop();
  await frames(g);
  expect(await state(g)).toEqual({ opacity: 0, animations: 0 });
  expect(await rotate()).toBe('none');
});

// Non-real time, in a browser: the slate's frames follow from the time
// alone, as real time would play them, sought in any order.

test('non-real-time frames of a kept take, a reversed takeout, added steps and a pseudo-element', async ({
  page,
}) => {
  const g = await mount(page, 'slate', { outDir, renderType: 'non-realtime' });
  const play = (timestamp: number) => ({
    timestamp,
    action: { type: 'playAction', params: {} },
  });
  await g.schedule([
    play(1000),
    play(2000),
    play(2100),
    {
      timestamp: 2400,
      action: { type: 'customAction', params: { id: 'pulse', payload: null } },
    },
    { timestamp: 3000, action: { type: 'stopAction', params: {} } },
    play(5000),
  ]);
  const at = async (timestamp: number) => {
    await g.goToTime(timestamp);
    return g.eval('.card', (el) => {
      const style = getComputedStyle(el);
      return {
        opacity: Math.round(Number(style.opacity) * 100) / 100,
        translate: style.translate,
        scale: style.scale,
        before:
          Math.round(Number(getComputedStyle(el, '::before').opacity) * 100) /
          100,
      };
    });
  };
  const expected: [number, Record<string, unknown>][] = [
    // At rest: the inline rest state, nothing animated.
    [500, { opacity: 0, translate: 'none', before: 1 }],
    // The take, half way; its ::before from 0.
    [1200, { opacity: 0.5, translate: 'none', before: 0.5 }],
    [1600, { opacity: 1, translate: 'none', before: 1 }],
    // The first step half way, then the second waits for it and adds.
    [2100, { opacity: 1, translate: '10px' }],
    [2300, { opacity: 1, translate: '30px' }],
    // The pulse half way (scale 1.5), after the second step ended.
    [2500, { opacity: 1, translate: '40px', scale: '1.5' }],
    [2700, { opacity: 1, translate: '40px', scale: 'none' }],
    // The takeout plays the take back from its end.
    [3100, { opacity: 0.75 }],
    // At rest again, then the take again from its start.
    [3500, { opacity: 0, translate: 'none' }],
    // Forwards: a quarter way, not three quarters (the takeout reversed it).
    [5100, { opacity: 0.25, translate: 'none', before: 0.25 }],
  ];
  const forward = [];
  for (const [t, values] of expected) {
    const frame = await at(t);
    forward.push(frame);
    expect(frame, `at ${t} ms`).toMatchObject(values);
  }
  for (const [i, [t]] of [...expected.entries()].reverse()) {
    expect(await at(t), `at ${t} ms sought backwards`).toEqual(forward[i]);
  }
});

/** The opacity of each of the slate's chips. */
const chips = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.card', (card) =>
    [...card.parentNode!.querySelectorAll('.chip')].map(
      (chip) => Math.round(Number(getComputedStyle(chip).opacity) * 100) / 100
    )
  );

const deal = { id: 'deal', payload: null };

test('chips staggered with stagger(): they play live one after another, and the action waits for the last', async ({
  page,
}) => {
  const g = await mount(page, 'slate', { outDir });
  await g.play();
  expect(await chips(g)).toEqual([0, 0, 0]);
  await g.begin('customAction', deal);
  // Part way: each chip behind the one before it.
  await expect.poll(async () => (await chips(g))[0]).toBeGreaterThan(0);
  const [a, b, c] = await chips(g);
  expect(a).toBeGreaterThan(c!);
  expect(a).toBeGreaterThanOrEqual(b!);
  expect(b).toBeGreaterThanOrEqual(c!);
  expect(await g.settled()).toMatchObject([{ statusCode: 200 }]);
  expect(await chips(g)).toEqual([1, 1, 1]);
  // Back to rest, then dealt again: 100 + 100 + 200 ms.
  await g.stop();
  await frames(g);
  expect(await chips(g)).toEqual([0, 0, 0]);
  await g.play();
  const { ms, result } = await g.timed('customAction', deal);
  expect(result).toMatchObject({ statusCode: 200 });
  expect(ms).toBeGreaterThanOrEqual(390);
  expect(await chips(g)).toEqual([1, 1, 1]);
});

test('chips staggered with stagger(): non-real-time frames, sought in any order', async ({
  page,
}) => {
  const g = await mount(page, 'slate', { outDir, renderType: 'non-realtime' });
  await g.schedule([
    { timestamp: 1000, action: { type: 'playAction', params: {} } },
    { timestamp: 2000, action: { type: 'customAction', params: deal } },
    { timestamp: 3000, action: { type: 'stopAction', params: {} } },
  ]);
  const expected: [number, number[]][] = [
    [1900, [0, 0, 0]],
    // The second and third still in their delays: the rest state.
    [2050, [0.25, 0, 0]],
    [2150, [0.75, 0.25, 0]],
    [2250, [1, 0.75, 0.25]],
    [2400, [1, 1, 1]],
    [2900, [1, 1, 1]],
    // The takeout's reset: at rest again.
    [3500, [0, 0, 0]],
  ];
  const at = async (t: number) => (await g.goToTime(t), chips(g));
  for (const [t, values] of expected) {
    expect(await at(t), `at ${t} ms`).toEqual(values);
  }
  for (const [t, values] of [...expected].reverse()) {
    expect(await at(t), `at ${t} ms sought backwards`).toEqual(values);
  }
});

test('a stop queued behind a take, whose takeout reverses the take, ends', async ({
  page,
}) => {
  // Chromium sometimes never settles the finished promise of an animation
  // reversed as it finishes; the takeout then waits for it for ever.
  for (let round = 0; round < 10; round++) {
    const g = await mount(page, 'slate', { outDir });
    const results = await g.together([['playAction'], ['stopAction']]);
    expect(results, `round ${round}`).toMatchObject([
      { statusCode: 200 },
      { statusCode: 200 },
    ]);
    expect(await g.opacity('.card')).toBe(0);
  }
});
