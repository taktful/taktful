// Checks a graphic-mode demo (src/graphic-demo.ts), for pages.spec.ts and
// built.spec.ts.

import { expect, type Locator, type Page } from '@playwright/test';
import { frameOf } from '@taktful/vite/testing';

/** Is this demo an OGraf graphic on a screen? */
export async function isGraphicDemo(demo: Locator): Promise<boolean> {
  return (await demo.locator('.stage.graphic').count()) > 0;
}

/**
 * Concrete checks for one demo on one page, keyed `<slug>/<name>`. A
 * `sequence` replaces the generic presses of every control; `after` runs
 * after them.
 */
export interface GraphicChecks {
  sequence?: (demo: Locator, page: Page) => Promise<void>;
  after?: (demo: Locator, page: Page) => Promise<void>;
}

/** Waits until every call the demo made has answered. */
export const settled = (demo: Locator) =>
  expect(demo).toHaveAttribute('data-pending', '0');

/** Presses a control and waits for its answer. */
export async function press(demo: Locator, label: string) {
  await demo
    .locator('.bar')
    .getByRole('button', { name: label, exact: true })
    .click();
  await settled(demo);
}

type Expects = Record<string, number | 'message' | 'v_problems'>;

const expectsOf = async (demo: Locator) =>
  JSON.parse((await demo.getAttribute('data-expects')) ?? '{}') as Expects;

/**
 * Every answer in the log is 200 without a statusMessage, or what the
 * demo's data-expects gives for its label (`'message'`: a 200 with one).
 */
async function answersAsExpected(demo: Locator, name: string) {
  const expects = await expectsOf(demo);
  // The schedule's line is checked by checkScrubbedGraphic.
  const lines = await demo
    .locator('.log li:not([data-action="setActionsSchedule"])')
    .evaluateAll((lis) =>
      lis.map((li) => ({
        action: (li as HTMLElement).dataset.action ?? '',
        status: (li as HTMLElement).dataset.status,
        message: (li as HTMLElement).dataset.message,
        text: li.textContent ?? '',
      }))
    );
  for (const line of lines) {
    const want = expects[line.action];
    const status = typeof want === 'number' ? want : 200;
    expect(line.status, `demo ${name}: ${line.text} (expected ${status})`).toBe(
      String(status)
    );
    if (status === 200)
      expect(
        line.message !== undefined,
        `demo ${name}: ${line.text} (a statusMessage on a 200)`
      ).toBe(want === 'message');
  }
  await expect(demo.locator('.log li.err'), `demo ${name}`).toHaveCount(0);
  return lines;
}

/** A real-time graphic demo: its load, autoplay, controls and Rebuild. */
export async function checkLiveGraphic(
  demo: Locator,
  page: Page,
  name: string,
  checks: GraphicChecks = {}
) {
  await expect(demo, `demo ${name}`).toHaveAttribute('data-state', 'live');
  const autoplay = (await demo.getAttribute('data-autoplay')) !== null;
  if (autoplay) {
    await expect(demo.locator('.log li[data-autoplay]')).toHaveCount(1);
    await settled(demo);
  }
  let presses = 0;
  if (checks.sequence) await checks.sequence(demo, page);
  else {
    const buttons = demo.locator('.bar button:not(.ghost)');
    presses = await buttons.count();
    for (let j = 0; j < presses; j++) await buttons.nth(j).click();
    await settled(demo);
    // One line per press, plus the load's and the autoplay's.
    await expect(demo.locator('.log li[data-status]')).toHaveCount(
      presses + 1 + (autoplay ? 1 : 0)
    );
  }
  await answersAsExpected(demo, name);
  await checks.after?.(demo, page);
  await expect(demo.locator('.demo-error'), `demo ${name}`).toHaveCount(0);

  // Rebuild mounts it again: a log with only the new load's line. A second
  // autoplay would add one.
  await demo.getByRole('button', { name: 'Rebuild' }).click();
  await expect(demo.locator('.log li[data-action="load"]')).toHaveCount(1);
  await settled(demo);
  await page.waitForTimeout(300);
  await settled(demo);
  const lines = await answersAsExpected(demo, name);
  expect(
    lines.map((l) => l.text),
    `demo ${name} after Rebuild`
  ).toEqual(['load: 200']);
}

/** The mounted graphic element: in its layer, on the demo's screen. */
export const graphicOf = (demo: Locator) =>
  demo.locator('.screen > [drawable] > [drawable]');

/** Moves the scrubber to `t` and waits for goToTime() to answer. */
export async function seek(demo: Locator, t: number) {
  await demo.locator('input.scrub').fill(String(t));
  await settled(demo);
}

/** What the graphic shows, as the tests of built graphics read it. */
export const frame = (demo: Locator) => graphicOf(demo).evaluate(frameOf);

/** A computed style of an element in the graphic's shadow root. */
export const styleIn = (demo: Locator, selector: string, property: string) =>
  graphicOf(demo).evaluate(
    (g, [selector, property]) => {
      const e = g.shadowRoot?.querySelector(selector!);
      if (!e) throw new Error(`no ${selector} in the graphic`);
      return getComputedStyle(e).getPropertyValue(property!);
    },
    [selector, property] as const
  );

/**
 * A non-real-time graphic demo: its load and schedule, then the scrubber.
 * Seeking moves the frame, and seeking back repeats one. That the motion is
 * right is for the demo's own checks.
 */
export async function checkScrubbedGraphic(
  demo: Locator,
  page: Page,
  name: string,
  checks: GraphicChecks = {}
) {
  await expect(demo, `demo ${name}`).toHaveAttribute('data-state', 'idle');
  await settled(demo);
  const expects = await expectsOf(demo);
  const schedule = demo.locator('.log li[data-action="setActionsSchedule"]');
  await expect(schedule, `demo ${name}`).toHaveCount(1);
  if (expects.schedule === 'v_problems')
    expect(
      await schedule.getAttribute('data-problems'),
      `demo ${name}: v_problems`
    ).not.toBeNull();
  else
    await expect(schedule, `demo ${name}: the schedule's answer`).toHaveText(
      'setActionsSchedule: undefined'
    );
  await answersAsExpected(demo, name);
  const scrub = demo.locator('input.scrub');
  await expect(scrub).toHaveAttribute('aria-label', /^Graphic time/);
  const max = Number(await scrub.getAttribute('max'));
  // A fill of the value already there fires no input: move off 0 first.
  await seek(demo, max / 2);
  await seek(demo, 0);
  const first = await frame(demo);
  const frames: string[] = [];
  for (const f of [0.25, 0.5, 0.6, 1]) {
    await seek(demo, max * f);
    frames.push(await frame(demo));
  }
  expect(
    frames.some((f) => f !== first),
    `demo ${name} changes the frame`
  ).toBe(true);
  await seek(demo, max * 0.25);
  expect(await frame(demo), `demo ${name}: the same frame again`).toBe(
    frames[0]
  );
  await checks.after?.(demo, page);
  await expect(demo.locator('.log li.err'), `demo ${name}`).toHaveCount(0);
  await expect(demo.locator('.demo-error'), `demo ${name}`).toHaveCount(0);
}

/**
 * Motion in a scrubbed demo: a computed style at two times inside a move
 * lies between its rest and end values, differs between them, and seeking
 * back to the first time gives the first value again.
 */
export function motion(
  selector: string,
  property: string,
  [t1, t2]: [number, number],
  [rest, end]: [number, number]
): GraphicChecks['after'] {
  return async (demo) => {
    const at = async (t: number) => {
      await seek(demo, t);
      return parseFloat(await styleIn(demo, selector, property));
    };
    const a = await at(t1);
    const b = await at(t2);
    const [lo, hi] = rest < end ? [rest, end] : [end, rest];
    for (const v of [a, b]) {
      expect(v, `${property} inside the move`).toBeGreaterThan(lo);
      expect(v, `${property} inside the move`).toBeLessThan(hi);
    }
    expect(a, `${property} moves`).not.toBe(b);
    expect(await at(t1), `${property} again at ${t1}`).toBe(a);
  };
}

/** The starter's text box, live on First graphic: what each press shows. */
export const starterLive: GraphicChecks = {
  async sequence(demo) {
    const box = (property: string) => styleIn(demo, '.box', property);
    // Play, and read the box's opacity every frame until the take is done.
    const seen = await graphicOf(demo).evaluate(async (g) => {
      const box = g.shadowRoot!.querySelector('.box')!;
      const play = [
        ...g
          .closest('.demo')!
          .querySelectorAll<HTMLButtonElement>('.bar button'),
      ].find((b) => b.textContent === 'Play')!;
      play.click();
      const seen: number[] = [];
      const start = performance.now();
      while (performance.now() - start < 3000) {
        await new Promise(requestAnimationFrame);
        seen.push(Number(getComputedStyle(box).opacity));
        if (seen.at(-1) === 1) break;
      }
      return seen;
    });
    expect(
      seen.some((o) => o > 0 && o < 1),
      'the box fades in'
    ).toBe(true);
    expect(seen.at(-1)).toBe(1);
    await settled(demo);
    await press(demo, 'Update');
    await expect
      .poll(() =>
        graphicOf(demo).evaluate(
          (g) => g.shadowRoot!.querySelector('.box span')!.textContent
        )
      )
      .toBe('Updated from this page');
    await press(demo, 'Stop');
    await expect.poll(() => box('opacity')).toBe('0');
    await expect(demo.locator('.log li')).toHaveText([
      'load: 200',
      'playAction: 200, currentStep 0',
      'updateAction: 200',
      'stopAction: 200',
    ]);
  },
};
