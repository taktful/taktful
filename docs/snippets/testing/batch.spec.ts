import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

/** The page's list of mounted graphics, as mount() keeps it. */
type Graphics = {
  __graphics: (HTMLElement & {
    goToTime(params: object): Promise<{ statusCode?: number } | undefined>;
  })[];
};

test('the name slides in without a jump, every ms', async ({ page }) => {
  const g = await mount(page, 'lower-third', { renderType: 'non-realtime' });
  await g.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ]);
  // One round trip for 1000 seeks and reads, not two each.
  const xs = await page.evaluate(
    async ({ index, times }) => {
      const graphic = (window as unknown as Graphics).__graphics[index]!;
      const name = graphic.shadowRoot!.querySelector('.name')!;
      const read: number[] = [];
      for (const timestamp of times) {
        // A seek in the page isn't watched: check its status here, or a
        // failed seek would leave a frame that can't be relied on.
        const answer = await graphic.goToTime({ timestamp });
        if (answer?.statusCode !== 200) {
          throw new Error(`goToTime(${timestamp}): ${JSON.stringify(answer)}`);
        }
        read.push(name.getBoundingClientRect().x);
      }
      return read;
    },
    { index: g.index, times: [...Array(1000).keys()] }
  );
  for (let i = 1; i < xs.length; i++) {
    expect(Math.abs(xs[i]! - xs[i - 1]!)).toBeLessThan(5);
  }
});
