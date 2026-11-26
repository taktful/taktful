import type { Timeline } from 'taktful';

/**
 * The animation pieces the chat message and the poll tags share, in the
 * style of sports supers: a black slab wipes in from the left with a lead
 * slab ahead of it, and the content slides into place behind it.
 *
 * Off air is in each graphic's stylesheet (`slab.css`): the box hidden, the
 * slabs and the content clipped away. A reset puts it back.
 */

/** Clipped so nothing of the element is visible, collapsed at its left edge. */
export const clipToLeft = 'inset(0% 100% 0% 0%)';
/** Clipped so nothing of the element is visible, collapsed at its right edge. */
export const clipToRight = 'inset(0% 0% 0% 100%)';
export const unclipped = 'inset(0% 0% 0% 0%)';

export const slab = {
  durationIn: 450,
  durationOut: 450,
  durationLead: 400,
  delayLead: 100,
  /** Distance the content travels while it slides in and out. */
  slideIn: 150,
  slideOut: 100,
  contentSlideOut: 32,
  // GSAP's expo, power3, power1 and power3 (each .out), as these were.
  easeSlab: 'outExpo',
  easeLead: 'outQuart',
  easeContent: 'outQuad',
  easeOut: 'outQuart',
  /**
   * The lead sweeps from a dark green to the accent green.
   */
  leadColorStart: '#016630',
  leadColorEnd: '#2dd17d',
} as const;

/** A colour that mixes in sRGB, as GSAP mixed it, not in tempo's OKLab. */
export const srgb = (to: string) => ({ to, space: 'srgb' as const });

export interface SlabParts {
  box: Element;
  mainSlab: Element;
  leadSlab: Element;
  content: Element;
}

/** The slab wiping in, onto `timeline` at 0. */
export function slabIn(timeline: Timeline, parts: SlabParts): Timeline {
  return (
    timeline
      // Shown, and unclipped, so the takeout has a clip to start from.
      .set(
        parts.box,
        { opacity: 1, visibility: 'visible', clipPath: unclipped },
        0
      )
      // The black slab grows out of the left edge.
      .fromTo(
        parts.mainSlab,
        { clipPath: clipToLeft },
        { clipPath: unclipped, duration: slab.durationIn, ease: slab.easeSlab },
        0
      )
      // The lead starts covering the whole box and retreats to the right,
      // cooling from the dark green to the accent on the way, so it looks
      // like it is sweeping ahead of the slab. Its from values show from
      // 0, before it starts.
      .fromTo(
        parts.leadSlab,
        { clipPath: unclipped, backgroundColor: slab.leadColorStart },
        {
          clipPath: clipToRight,
          backgroundColor: srgb(slab.leadColorEnd),
          duration: slab.durationLead,
          ease: slab.easeLead,
        },
        slab.delayLead
      )
      .fromTo(
        parts.content,
        { clipPath: clipToLeft },
        {
          clipPath: unclipped,
          duration: slab.durationIn,
          ease: slab.easeContent,
        },
        0
      )
  );
}

/** The slab wiping out to the right, onto `timeline` at 0. */
export function slabOut(timeline: Timeline, parts: SlabParts): Timeline {
  return timeline
    .to(
      parts.content,
      {
        x: slab.contentSlideOut,
        clipPath: clipToRight,
        duration: slab.durationOut,
        ease: slab.easeOut,
      },
      0
    )
    .to(
      parts.box,
      { clipPath: clipToRight, duration: slab.durationOut, ease: slab.easeOut },
      0
    )
    .to(
      parts.box,
      // GSAP's default ease, power1.out.
      { opacity: 0, duration: slab.durationOut, ease: 'outQuad' },
      100
    );
}
