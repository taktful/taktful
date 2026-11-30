import { mount } from '@taktful/vite/testing';
import { expect, test } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// Issue 1, item 26: at the graphic's own size the stage has no transform.
// An identity transform there (`translate(0px, 0px) scale(1)`) changes what
// Chromium draws of the blend fixture's flag, which has mix-blend-mode, by
// a few hundred pixels at its stripes' edges. The stage is isolated
// instead, so it draws as a stacking context with no transform does: the
// stage with `z-index: 2` and neither, as an older renderer's channel
// element is. Chrome 115 draws all three the same, so the check that the
// identity transform differs runs only in newer Chromium.
test('at its own size the stage has no transform, and draws blended content as a stacking context without one', async ({
  page,
}) => {
  const g = await mount(page, 'blend', { outDir });
  await g.play({ skipAnimation: true });
  const stage = () =>
    g.host((el) => {
      const s = el.shadowRoot!.querySelector<HTMLElement>('.ograf-stage')!;
      return {
        style: s.getAttribute('style') ?? '',
        isolation: getComputedStyle(s).isolation,
      };
    });
  expect(await stage()).toEqual({ style: '', isolation: 'isolate' });
  const restyle = (css: string) =>
    g.host((el, css) => {
      el.shadowRoot!.querySelector<HTMLElement>('.ograf-stage')!.style.cssText =
        css;
    }, css);
  const fixed = await page.screenshot();
  await restyle('transform: translate(0px, 0px) scale(1)');
  const identity = await page.screenshot();
  await restyle('isolation: auto; z-index: 2');
  const stackingContext = await page.screenshot();
  expect(fixed.equals(stackingContext), 'the stage as it is').toBe(true);
  // What the identity transform did, which this graphic is made to show.
  const major = Number(page.context().browser()!.version().split('.')[0]);
  if (major > 115)
    expect(identity.equals(stackingContext), 'an identity transform').toBe(
      false
    );
});

// The transform also made the stage the containing block of fixed
// descendants; `contain: layout` keeps that at the graphic's own size, so
// a fixed element is placed (and so clipped) by the stage at every size.
test('at its own size the stage still places a fixed descendant', async ({
  page,
}) => {
  const g = await mount(page, 'blend', { outDir });
  await g.play({ skipAnimation: true });
  const placed = await g.host((el) => {
    // Move the host off the viewport's origin, at the graphic's own size.
    Object.assign(el.style, {
      inset: 'auto',
      left: '100px',
      top: '50px',
      width: '1920px',
      height: '1080px',
    });
    const stage = el.shadowRoot!.querySelector<HTMLElement>('.ograf-stage')!;
    const fixed = document.createElement('div');
    fixed.style.cssText =
      'position: fixed; left: 10px; top: 10px; width: 4px; height: 4px';
    stage.append(fixed);
    const s = stage.getBoundingClientRect();
    const f = fixed.getBoundingClientRect();
    fixed.remove();
    return {
      transform: stage.style.transform,
      at: [f.left - s.left, f.top - s.top],
    };
  });
  expect(placed).toEqual({ transform: '', at: [10, 10] });
});

// A resize away from the graphic's own size and back leaves the stage as a
// fresh one: no transform and no empty style attribute, which a `[style]`
// selector would tell apart. jsdom doesn't write the attribute lazily as
// Chromium does, so only the browser shows it.
test('a resize away and back leaves no style attribute on the stage', async ({
  page,
}) => {
  const g = await mount(page, 'blend', { outDir });
  await g.play({ skipAnimation: true });
  // Away and back with no read of the attribute in between: reading it
  // writes Chromium's lazy inline style to it, which hides the bug.
  const style = await g.host(
    (el) =>
      new Promise<string | null>((resolve, reject) => {
        const stage =
          el.shadowRoot!.querySelector<HTMLElement>('.ograf-stage')!;
        const size = (width: number, height: number) =>
          Object.assign(el.style, {
            inset: 'auto',
            width: `${width}px`,
            height: `${height}px`,
          });
        // A ResizeObserver runs before the next frame is drawn.
        const frame = () => new Promise((next) => requestAnimationFrame(next));
        size(960, 540);
        void frame()
          .then(frame)
          .then(() => {
            if (stage.style.transform !== 'translate(0px, 0px) scale(0.5)')
              throw new Error(`not scaled: ${stage.style.transform}`);
            size(1920, 1080);
          })
          .then(frame)
          .then(frame)
          .then(() => resolve(stage.getAttribute('style')), reject);
      })
  );
  expect(style).toBeNull();
});
