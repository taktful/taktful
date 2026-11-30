import { afterEach, describe, expect, test, vi } from 'vitest';
import { attachStage } from '../src/stage.ts';

// Issue 1, item 26: an identity transform on the stage changes what Chromium
// draws of mix-blend-mode content, so the stage has none at the graphic's
// own size, and is isolated and contains fixed descendants at every size
// instead.
describe('attachStage: the stage transform', () => {
  const resolution = { width: 1920, height: 1080 };
  /** The ResizeObserver callbacks attachStage() registered. */
  let resized: (() => void)[] = [];

  afterEach(() => {
    vi.unstubAllGlobals();
    resized = [];
    document.body.replaceChildren();
  });

  /** A host whose size the test sets, and the ResizeObserver it answers. */
  const makeHost = () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        disconnect() {}
      }
    );
    const host = document.createElement('div');
    document.body.append(host);
    let size = { width: 0, height: 0 };
    Object.defineProperty(host, 'clientWidth', { get: () => size.width });
    Object.defineProperty(host, 'clientHeight', { get: () => size.height });
    const resize = (width: number, height: number) => {
      size = { width, height };
      for (const callback of resized) callback();
    };
    return { host, resize };
  };

  test('at the graphic’s own size: no inline transform', () => {
    const { host, resize } = makeHost();
    resize(1920, 1080);
    const stage = attachStage(host, resolution);
    stage.observe();
    expect(stage.element.style.transform).toBe('');
    expect(stage.element.getAttribute('style') ?? '').toBe('');
  });

  test('at the fallback resolution before the host has a size: no inline transform', () => {
    const { host } = makeHost();
    const stage = attachStage(host, resolution);
    stage.observe(resolution);
    expect(stage.element.style.transform).toBe('');
  });

  test('at another size: the transform as before', () => {
    const { host, resize } = makeHost();
    resize(1280, 720);
    const stage = attachStage(host, resolution);
    stage.observe();
    expect(stage.element.style.transform).toBe(
      'translate(0px, 0px) scale(0.6666666666666666)'
    );
    resize(1920, 1200);
    expect(stage.element.style.transform).toBe('translate(0px, 60px) scale(1)');
  });

  test('a resize back to the graphic’s own size removes the transform', () => {
    const { host, resize } = makeHost();
    resize(960, 540);
    const stage = attachStage(host, resolution);
    stage.observe();
    expect(stage.element.style.transform).toBe(
      'translate(0px, 0px) scale(0.5)'
    );
    resize(1920, 1080);
    expect(stage.element.style.transform).toBe('');
    // No empty style attribute left behind: the same as a fresh stage.
    expect(stage.element.hasAttribute('style')).toBe(false);
  });

  test('a resize back keeps other inline styles', () => {
    const { host, resize } = makeHost();
    resize(960, 540);
    const stage = attachStage(host, resolution);
    stage.observe();
    stage.element.style.opacity = '0.5';
    resize(1920, 1080);
    expect(stage.element.getAttribute('style')).toBe('opacity: 0.5;');
  });

  test('the base styles isolate the stage', () => {
    const { host } = makeHost();
    const stage = attachStage(host, resolution);
    const css = stage.root.querySelector('style')!.textContent!;
    const rule = css.slice(css.indexOf('.ograf-stage {'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('isolation: isolate;');
  });

  test('the base styles keep fixed descendants in the stage', () => {
    const { host } = makeHost();
    const stage = attachStage(host, resolution);
    const css = stage.root.querySelector('style')!.textContent!;
    const rule = css.slice(css.indexOf('.ograf-stage {'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('contain: layout;');
  });
});
