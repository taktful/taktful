import { html } from '@taktful/core';
import { pageKey, readLocal, writeLocal } from './store.ts';

const KEY = pageKey('panel-width');
/** Where it was kept before: moved to `KEY` once. */
const OLD_KEY = 'taktful:panel-width';
const DEFAULT = 380;
const MIN = 300;
/** What is left for the graphic at least. */
const VIEWPORT = 320;
const STEP = 16;

function readWidth(): number {
  const old = readLocal(OLD_KEY);
  if (old !== undefined) {
    if (readLocal(KEY) === undefined) writeLocal(KEY, old);
    writeLocal(OLD_KEY, undefined);
  }
  return Number(readLocal(KEY) ?? old) || DEFAULT;
}

/**
 * The handle on the edge of the panel at the right of the page: dragged, or
 * moved with the arrow keys, it makes the panel wider. The width is kept for
 * the next time, for all graphics.
 */
export function panelHandle(panel: HTMLElement): HTMLElement {
  const handle = html`<div
    class="panel-handle"
    role="separator"
    tabindex="0"
    title="Drag to make the panel wider. Double-click for its first width"
    aria-label="Panel width"
    aria-orientation="vertical"
    aria-controls=${panel.id}
    aria-valuemin=${MIN}
  ></div>`;
  const max = () => Math.max(MIN, window.innerWidth - VIEWPORT);
  /** As the user set it: a window that is too narrow for it does not change it. */
  let wanted = readWidth();
  const width = () => Math.round(Math.min(max(), Math.max(MIN, wanted)));

  function show() {
    document.documentElement.style.setProperty('--panel-width', `${width()}px`);
    handle.setAttribute('aria-valuemax', String(max()));
    handle.setAttribute('aria-valuenow', String(width()));
    handle.setAttribute('aria-valuetext', `${width()} pixels`);
  }
  function set(next: number) {
    wanted = next;
    wanted = width();
    show();
  }
  const save = () =>
    writeLocal(KEY, wanted === DEFAULT ? undefined : String(wanted));

  handle.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    // The way the edge goes: to the left is wider.
    const next = {
      ArrowLeft: width() + STEP,
      ArrowRight: width() - STEP,
      Home: MIN,
      End: max(),
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    set(next);
    save();
  });

  /** From the pointer to the edge, while it is dragged. */
  let grip: number | undefined;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    // No text is selected on the way.
    event.preventDefault();
    handle.focus({ focusVisible: false } as FocusOptions);
    grip = window.innerWidth - event.clientX - width();
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (grip !== undefined) set(window.innerWidth - event.clientX - grip);
  });
  // Also when the drag is cancelled: the panel stays as it was left.
  handle.addEventListener('lostpointercapture', () => {
    grip = undefined;
    save();
  });
  handle.addEventListener('dblclick', () => {
    set(DEFAULT);
    save();
  });
  window.addEventListener('resize', show);
  show();
  return handle;
}
