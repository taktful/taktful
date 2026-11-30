import type { Resolution } from '@taktful/schema';

const baseStyles = (width: number, height: number) => `
:host {
  display: block;
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.ograf-stage {
  position: absolute;
  top: 0;
  left: 0;
  width: ${width}px;
  height: ${height}px;
  overflow: hidden;
  isolation: isolate;
  contain: layout;
  transform-origin: 0 0;
}
`;

export interface Stage {
  readonly root: ShadowRoot | HTMLElement;
  /** Where the content goes, laid out at the graphic's resolution. */
  readonly element: HTMLDivElement;
  /**
   * Scale the stage to the host and keep it scaled as the host resizes.
   * `fallback` is the renderer's resolution, used until the host has a size.
   * At the graphic's own size (scale 1, no offset) the stage has no inline
   * transform. At every size it is a stacking context and the containing
   * block of fixed descendants (`isolation: isolate`, `contain: layout`).
   * Its `transform` is taktful's: a graphic's own stylesheet transform on
   * the stage applies only at its own size.
   */
  observe(fallback?: Resolution): void;
  /** Stop following the host's size. */
  disconnect(): void;
}

/**
 * The shadow root and stage of a graphic's element: an open shadow root (so
 * a renderer that wraps light-DOM content, such as DevTool's video export,
 * sees one is there), or a root the element already owns, with the
 * styles and a stage laid out at `resolution`, scaled uniformly to fit the
 * host and centred. The stage gets an inline transform only when the host's
 * size differs from `resolution`.
 */
export function attachStage(
  host: HTMLElement,
  resolution: Resolution,
  styles = '',
  /** A root to render into instead of a new shadow root. */
  existingRoot?: ShadowRoot | HTMLElement
): Stage {
  const root = existingRoot ?? host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = baseStyles(resolution.width, resolution.height) + styles;
  const element = document.createElement('div');
  element.className = 'ograf-stage';
  root.append(style, element);

  let observer: ResizeObserver | undefined;
  let fallbackSize: Resolution | undefined;
  const fit = () => {
    let w = host.clientWidth;
    let h = host.clientHeight;
    if (!w || !h) {
      if (!fallbackSize) return;
      ({ width: w, height: h } = fallbackSize);
    }
    const scale = Math.min(w / resolution.width, h / resolution.height);
    const x = (w - resolution.width * scale) / 2;
    const y = (h - resolution.height * scale) / 2;
    // No transform at the graphic's own size: an identity transform still
    // changes what Chromium draws of mix-blend-mode content (taktful issue
    // 1, item 26). The base styles keep at every size what the transform
    // gave: a stacking context (isolation: isolate) and the containing
    // block of fixed descendants (contain: layout, which doesn't change
    // the drawing as contain: paint does). An empty style attribute is
    // removed too, so the stage is the same as a fresh one.
    if (scale === 1 && x === 0 && y === 0) {
      element.style.removeProperty('transform');
      if (element.style.length === 0) {
        // Read first: Chromium (115 to 158) writes an inline style to the
        // attribute lazily, and a removeAttribute() right after an
        // `el.style` write leaves style="" behind (as in trial.ts).
        element.getAttribute('style');
        element.removeAttribute('style');
      }
    } else {
      element.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    }
  };

  return {
    root,
    element,
    observe(fallback) {
      fallbackSize = fallback;
      if (typeof ResizeObserver !== 'undefined' && !observer) {
        observer = new ResizeObserver(fit);
        observer.observe(host);
      }
      fit();
    },
    disconnect() {
      observer?.disconnect();
      observer = undefined;
    },
  };
}
