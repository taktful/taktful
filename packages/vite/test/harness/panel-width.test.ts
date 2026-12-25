// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'taktful/panel-width';

/** The handle of a page with this width, as it is loaded. */
const load = async (width = 1600) => {
  vi.resetModules();
  const { panelHandle } = await import('../../src/harness/panel-width.ts');
  vi.stubGlobal('innerWidth', width);
  const panel = document.createElement('aside');
  panel.id = 'panel';
  const handle = panelHandle(panel);
  handle.setPointerCapture = () => {};
  document.body.replaceChildren(handle, panel);
  return handle;
};
const now = (handle: HTMLElement) => {
  const value = handle.getAttribute('aria-valuenow');
  expect(document.documentElement.style.getPropertyValue('--panel-width')).toBe(
    `${value}px`
  );
  return Number(value);
};
const press = (handle: HTMLElement, key: string, more = {}) => {
  const event = new KeyboardEvent('keydown', {
    key,
    cancelable: true,
    ...more,
  });
  handle.dispatchEvent(event);
  return event.defaultPrevented;
};
const pointer = (handle: HTMLElement, type: string, clientX = 0) =>
  handle.dispatchEvent(new PointerEvent(type, { clientX, button: 0 }));

beforeEach(() => localStorage.clear());

describe('the handle of the panel', () => {
  it('is a separator with the width of the panel', async () => {
    const handle = await load();
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute('aria-controls')).toBe('panel');
    expect(handle.getAttribute('aria-valuemin')).toBe('300');
    expect(handle.getAttribute('aria-valuemax')).toBe('1280');
    expect(now(handle)).toBe(380);
  });

  it('moves with the arrow keys, Home and End, and is remembered', async () => {
    let handle = await load();
    expect(press(handle, 'ArrowLeft')).toBe(true);
    expect(now(handle)).toBe(396);
    expect(now((handle = await load()))).toBe(396);
    press(handle, 'ArrowRight');
    expect(now(handle)).toBe(380);
    // The first width again: nothing to remember.
    expect(localStorage.getItem(KEY)).toBeNull();
    press(handle, 'End');
    expect(now(handle)).toBe(1280);
    press(handle, 'ArrowLeft');
    expect(now(handle)).toBe(1280);
    press(handle, 'Home');
    press(handle, 'ArrowRight');
    expect(now(handle)).toBe(300);
    // Alt+ArrowLeft is the browser's: back.
    expect(press(handle, 'ArrowLeft', { altKey: true })).toBe(false);
    expect(press(handle, 'a')).toBe(false);
    expect(now(handle)).toBe(300);
  });

  it('is dragged by where it was taken, and remembered at the end', async () => {
    const handle = await load();
    // 3 px beside the edge, which is at 1220.
    pointer(handle, 'pointerdown', 1217);
    expect(document.activeElement).toBe(handle);
    pointer(handle, 'pointermove', 1017);
    expect(now(handle)).toBe(580);
    expect(localStorage.getItem(KEY)).toBeNull();
    pointer(handle, 'pointermove', 5);
    expect(now(handle)).toBe(1280);
    pointer(handle, 'pointermove', 917);
    pointer(handle, 'lostpointercapture');
    expect(localStorage.getItem(KEY)).toBe('680');
    pointer(handle, 'pointermove', 500);
    expect(now(handle)).toBe(680);
    handle.dispatchEvent(new MouseEvent('dblclick'));
    expect(now(handle)).toBe(380);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('leaves the graphic room in a window that gets narrow, and comes back', async () => {
    localStorage.setItem(KEY, '800');
    const handle = await load();
    expect(now(handle)).toBe(800);
    vi.stubGlobal('innerWidth', 900);
    window.dispatchEvent(new Event('resize'));
    expect(now(handle)).toBe(580);
    expect(handle.getAttribute('aria-valuemax')).toBe('580');
    vi.stubGlobal('innerWidth', 1600);
    window.dispatchEvent(new Event('resize'));
    expect(now(handle)).toBe(800);
  });

  it('is read once from where it was kept before', async () => {
    const OLD_KEY = 'taktful:panel-width';
    localStorage.setItem(OLD_KEY, '800');
    const handle = await load();
    expect(now(handle)).toBe(800);
    expect(localStorage.getItem(OLD_KEY)).toBeNull();
    expect(now(await load())).toBe(800);
    // The first width again: the old one does not come back.
    handle.dispatchEvent(new MouseEvent('dblclick'));
    expect(now(await load())).toBe(380);
  });

  it('starts with its first width when what is stored is no width', async () => {
    localStorage.setItem(KEY, 'wide');
    expect(now(await load())).toBe(380);
  });
});
