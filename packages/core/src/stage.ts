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
   * At scale 1 the stage has no inline transform: at the graphic's own size
   * none of its own inline styles, and in a host of another aspect (a
   * 1920 × 1200 host for a 1920 × 1080 graphic) an inline `left` and `top`
   * that centre it, rounded down to whole pixels. At any other scale it has
   * an inline `transform` that scales and centres it. At every size it is a
   * stacking context and the containing block of fixed descendants
   * (`isolation: isolate`, `contain: layout`). Its `transform`, `left` and
   * `top` are taktful's: a graphic's own stylesheet value for one applies
   * only at a size where taktful doesn't write it.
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
 * host and centred. At scale 1 the stage is placed with `left` and `top`
 * (none at the graphic's own size), at any other scale with a `transform`.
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
  /** Whether the stage's inline left and top are the ones fit() wrote. */
  let placed = false;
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
    // No transform at scale 1: an identity transform changes what Chromium
    // draws of mix-blend-mode content (taktful issue 1, item 26), and so
    // does a plain translate when the stage covers the viewport, as in a
    // host larger than the viewport and centred on it (item 85; in a
    // 1920 × 1200 page, where it can't, top and a translate draw alike).
    // The base styles keep at every size what the transform gave: a
    // stacking context (isolation: isolate) and the containing block of
    // fixed descendants (contain: layout, which doesn't change the drawing
    // as contain: paint does). A host of another aspect moves the stage
    // with left and top instead, rounded down to whole pixels, which every
    // host sees: a half-pixel offset (a host one pixel wider) draws the
    // stage's images and text between pixels, blurred, in Chromium 115 and
    // 158 alike, and so would a half-pixel translate.
    const left = scale === 1 ? Math.floor(x) : 0;
    const top = scale === 1 ? Math.floor(y) : 0;
    if (left !== 0 || top !== 0) {
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      placed = true;
    } else if (placed) {
      // Removed only when written here: an inline left or top written
      // by someone else at another size stays, as before item 85 (one
      // written before a resize to such an offset is overwritten there,
      // and removed on the way back).
      element.style.removeProperty('left');
      element.style.removeProperty('top');
      placed = false;
    }
    if (scale === 1) element.style.removeProperty('transform');
    else element.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    // An empty style attribute is removed too, so the stage at its own
    // size is the same as a fresh one.
    if (element.style.length === 0) {
      // Read first: Chromium (115 to 158) writes an inline style to the
      // attribute lazily, and a removeAttribute() right after an
      // `el.style` write leaves style="" behind (as in trial.ts).
      element.getAttribute('style');
      element.removeAttribute('style');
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
