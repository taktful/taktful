import { within } from '@taktful/html';
import { timeline } from '@taktful/tempo';
import { drawPath, motionPath } from '@taktful/tempo/path';

// Both the plane and its smoke use the same curve, in SVG coordinates.
const flight =
  'M-60 72 C90 75 119 276 333 276 C544 276 534 53 388 53 C240 53 225 276 438 276 C563 276 575 156 680 93';

const cloud = `<path d="M0 0Q1-18 24-17A33 33 0 0 1 88-21Q116-23 121-8Q141-10 149 0Z"/>`;

export const html = `
  <svg viewBox="0 0 760 360" role="img" aria-label="A red stunt plane draws a loop over snowy peaks">
    <defs>
      <linearGradient id="air-sky" x2="0" y2="1">
        <stop stop-color="#1962be"/><stop offset="1" stop-color="#7be1ed"/>
      </linearGradient>
    </defs>
    <path fill="url(#air-sky)" d="M0 0H760V360H0Z"/>
    <circle fill="#ffda55" cx="126" cy="105" r="66"/>
    <g class="clouds" fill="#fff9df">
      <g transform="translate(36 153) scale(1.3)">${cloud}</g>
      <g transform="translate(242 87) scale(.45)">${cloud}</g>
      <g transform="translate(590 205) scale(1.75)">${cloud}</g>
      <g transform="translate(565 70) scale(.6)">${cloud}</g>
      <path d="M12 163h138v3H12zM681 215h120v4H681zM602 223h108v2H602z"/>
    </g>
    <path fill="#519bcc" d="M0 300L107 225L169 271L229 237L360 327L555 230L671 280L760 234V360H0Z"/>
    <g class="peaks">
      <path fill="#19579a" d="M-10 291L64 205L123 262L150 240L312 360H-10ZM434 360L622 226L672 265L744 175L898 322V360Z"/>
      <path fill="#c7f5ee" d="M15 262L64 205L110 250L74 232L82 249L54 233ZM554 275L622 226L661 257L621 242L608 260L606 247ZM678 258L744 175L824 251L769 220L778 242L733 210L724 238L717 227Z"/>
      <path fill="#103a70" d="M-10 257L66 287L99 280L260 360H-10ZM530 360L717 269L749 280L870 217V360Z"/>
    </g>
    <g fill="none">
      <path class="smoke" d="${flight}" stroke="#fff9df" stroke-width="17"/>
      <path class="smoke" d="${flight}" stroke="#ffaf38" stroke-width="7"/>
    </g>
    <g class="plane">
      <path fill="#9d2440" d="M-5-4L-24-36Q-19-40-11-36L21-4"/>
      <path fill="#152f57" d="M-19-4Q-15-26 6-19L18-6Z"/>
      <path fill="#a0eaf1" d="M-12-11Q-8-19 4-16L10-9Z"/>
      <path fill="#f52f36" d="M-49-4L-56-24Q-45-27-41-22L-29-9L28-13Q40 0 28 13Q3 19-49 1Z"/>
      <path fill="#ffca31" d="M-47-4L28-7V-2L-36 0ZM-52-18H-38L-34-13H-50Z"/>
      <path fill="#a11935" d="M-36 0L27 6L28 13Q3 19-36 0"/>
      <path fill="#ff423a" d="M-1 2H20L-12 34Q-18 38-29 34Z"/>
      <path fill="#ffcf36" d="M-22 26L-16 19H3L-4 26Z"/>
      <path fill="#152f57" d="M24-13H31Q38 0 31 13H24Z"/>
      <ellipse class="propeller" cx="37" cy="0" rx="4" ry="28" fill="#fff9df" opacity=".8"/>
      <path fill="#ff423a" d="M34-6Q53 0 34 6Z"/>
    </g>
  </svg>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const duration = 4800;
  const timing = { duration, ease: 'inOutSine' } as const;
  return timeline()
    .to($.one('.plane'), { ...motionPath(flight, { rotate: true }), ...timing })
    .to($.all('.smoke'), { ...drawPath([0, 0], [0, 1]), ...timing }, 0)
    .to($.one('.clouds'), { x: -64, duration, ease: 'linear' }, 0)
    .to($.one('.peaks'), { x: -36, duration, ease: 'linear' }, 0)
    .to(
      $.one('.propeller'),
      {
        scaleY: 0.12,
        duration: 60,
        iterations: 80,
        yoyo: true,
        ease: 'inSine',
      },
      0
    );
}
