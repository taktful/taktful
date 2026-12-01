import { mount, type MountedGraphic } from '@taktful/vite/testing';
import { expect, test, type Page } from '@playwright/test';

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

// Issue 1, item 85: at scale 1 in a host of another aspect, the stage has
// no transform (left and top, in whole pixels). Chromium 158 draws the
// blend fixture one way only when the stage, with no transform, covers
// the viewport exactly; any other case (a transform, a stage offset or
// smaller than the viewport, a viewport of another size) draws it the
// other way, 126 px apart, whatever the stage's style. So these tests keep
// the viewport at 1920 × 1080 and move the renderer instead (a taller one
// pulled up, a wider one pulled left), the stage covering the viewport:
// that stands for a host larger than the viewport and centred on it, and
// shows that the stage has no transform at scale 1. In a real 1920 × 1200
// page the stage can't cover the viewport, and top and a translate draw
// alike there. What every host sees is the rounding to whole pixels (a
// host a pixel larger isn't blurred).
test.describe('at scale 1 in a host of another aspect', () => {
  /** The renderer resized and moved, and two frames for the stage to fit. */
  const place = (page: Page, css: string) =>
    page.evaluate(
      (css) =>
        new Promise((resolve) => {
          document.documentElement.style.overflow = 'hidden';
          document.getElementById('renderer')!.style.cssText = css;
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
      css
    );
  const stageStyle = (g: MountedGraphic) =>
    g.host((el) =>
      el
        .shadowRoot!.querySelector<HTMLElement>('.ograf-stage')!
        .getAttribute('style')
    );
  const restyle = (page: Page, g: MountedGraphic, css: string) =>
    g
      .host((el, css) => {
        el.shadowRoot!.querySelector<HTMLElement>(
          '.ograf-stage'
        )!.style.cssText = css;
      }, css)
      .then(() =>
        page.evaluate(
          () =>
            new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r))
            )
        )
      );
  const major = (page: Page) =>
    Number(page.context().browser()!.version().split('.')[0]);

  test('a 1920 × 1200 host draws the stage as a 1920 × 1080 host does, 60 px down', async ({
    page,
  }) => {
    const g = await mount(page, 'blend', { outDir });
    await g.play({ skipAnimation: true });
    const own = await page.screenshot();
    await place(page, 'height: 1200px; margin-top: -60px');
    const taller = await page.screenshot();
    expect(taller.equals(own), 'left and top').toBe(true);
    expect(await stageStyle(g)).toBe('left: 0px; top: 60px;');
    // What a translate did there, which this graphic is made to show.
    await restyle(page, g, 'transform: translate(0px, 60px) scale(1)');
    const translated = await page.screenshot();
    if (major(page) > 115)
      expect(translated.equals(own), 'a translate').toBe(false);
  });

  test('a 2000 × 1080 host draws the stage as a 1920 × 1080 host does, 40 px right', async ({
    page,
  }) => {
    const g = await mount(page, 'blend', { outDir });
    await g.play({ skipAnimation: true });
    const own = await page.screenshot();
    await place(page, 'width: 2000px; margin-left: -40px');
    expect((await page.screenshot()).equals(own)).toBe(true);
    expect(await stageStyle(g)).toBe('left: 40px; top: 0px;');
  });

  // Half a pixel either way draws the stage's images and text between
  // pixels, blurred, with left as with a translate: the offset is rounded
  // down to whole pixels, so a host one pixel wider or taller draws the
  // stage as at its own size.
  test('a half-pixel offset is rounded down, so the stage is not blurred', async ({
    page,
  }) => {
    const g = await mount(page, 'blend', { outDir });
    await g.play({ skipAnimation: true });
    const own = await page.screenshot();
    await place(page, 'width: 1921px');
    expect((await page.screenshot()).equals(own), '1921 wide').toBe(true);
    expect(await stageStyle(g)).toBeNull();
    await restyle(page, g, 'left: 0.5px');
    const halfLeft = await page.screenshot();
    await restyle(page, g, 'transform: translate(0.5px, 0px) scale(1)');
    const halfTranslate = await page.screenshot();
    expect(halfLeft.equals(own), 'half a pixel of left').toBe(false);
    expect(halfTranslate.equals(own), 'half a pixel of translate').toBe(false);
    await restyle(page, g, '');
    await place(page, 'width: 1923px; margin-left: -1px');
    expect((await page.screenshot()).equals(own), '1923 wide').toBe(true);
    expect(await stageStyle(g)).toBe('left: 1px; top: 0px;');
    await place(page, 'height: 1081px');
    expect((await page.screenshot()).equals(own), '1081 high').toBe(true);
    expect(await stageStyle(g)).toBeNull();
  });

  test('a scaled host keeps the transform', async ({ page }) => {
    const g = await mount(page, 'blend', { outDir });
    await g.play({ skipAnimation: true });
    await place(page, 'width: 960px; height: 600px');
    const style = 'transform: translate(0px, 30px) scale(0.5);';
    expect(await stageStyle(g)).toBe(style);
    expect(
      await g.host((el) => {
        const r = el
          .shadowRoot!.querySelector('.ograf-stage')!
          .getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      })
    ).toEqual([0, 30, 960, 540]);
    // And back to scale 1 with an offset: no transform left behind.
    await place(page, 'height: 1200px; margin-top: -60px');
    expect(await stageStyle(g)).toBe('left: 0px; top: 60px;');
  });
});
