import { collectRefs, html, tempoElement, timeline } from 'taktful';
import { loadOpenSans } from '../shared/font.ts';
import slabStyles from '../shared/slab.css?inline';
import {
  clipToLeft,
  slab,
  slabIn,
  slabOut,
  srgb,
  unclipped,
} from '../shared/slab.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor, { type Data } from './manifest.ts';
import styles from './style.css?inline';
import { displayUserName } from './user-name.ts';

const params = {
  durationMessage: 600,
  durationMarker: 800,
  durationMarkerSlide: 400,
  delayMarker: 140,
  markerSlideIn: -80,
  // GSAP's expo, power3 and power2 (each .out).
  easeMessage: 'outExpo',
  easeMarker: 'outQuart',
  easeMarkerSlide: 'outCubic',
} as const;

/**
 * A chat message as a sports super, in the bottom-left corner on the
 * subtitle line. The box is black with the name in the user's colour, as in
 * the chat the viewers see, and the marker takes the accent green of the
 * poll tag. The stylesheets are the state off air.
 */
export default tempoElement(descriptor, {
  styles: tokens + slabStyles + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="frame" class="super-message-chat">
        <div class="safe-area">
          <div data-ref="box" class="box">
            <div data-ref="mainSlab" class="main-slab"></div>
            <div data-ref="leadSlab" class="lead-slab"></div>
            <div data-ref="marker" class="marker"></div>
            <div data-ref="content" class="content">
              <div data-ref="message" class="message"></div>
            </div>
          </div>
        </div>
      </div>`,
      {
        frame: HTMLDivElement,
        box: HTMLDivElement,
        mainSlab: HTMLDivElement,
        leadSlab: HTMLDivElement,
        marker: HTMLDivElement,
        content: HTMLDivElement,
        message: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.frame);

    const content = (data: Data): HTMLElement =>
      html`<span>
        <span class="username" style=${{ color: data.color }}>
          ${displayUserName(data.name)}
        </span>
        : <span>${data.text}</span>
      </span>`;

    return {
      build: async () => void (await loadOpenSans()),

      render(data) {
        refs.message.replaceChildren(content(data));
        refs.frame.style.setProperty(
          '--message-font-size',
          `${data.fontSize}px`
        );
      },

      take: () =>
        slabIn(timeline(), refs)
          .fromTo(
            refs.message,
            { opacity: 0, x: slab.slideIn },
            {
              opacity: 1,
              x: 0,
              duration: params.durationMessage,
              ease: params.easeMessage,
            },
            0
          )
          // The marker slides in from behind the left edge and settles on the
          // accent green.
          .fromTo(
            refs.marker,
            { clipPath: clipToLeft, backgroundColor: slab.leadColorStart },
            {
              clipPath: unclipped,
              backgroundColor: srgb(slab.leadColorEnd),
              duration: params.durationMarker,
              ease: params.easeMarker,
            },
            params.delayMarker
          )
          .fromTo(
            refs.marker,
            { x: params.markerSlideIn },
            {
              x: 0,
              duration: params.durationMarkerSlide,
              ease: params.easeMarkerSlide,
            },
            params.delayMarker
          ),

      takeout: () =>
        slabOut(timeline(), refs).to(
          refs.message,
          {
            x: slab.slideOut,
            opacity: 0,
            duration: slab.durationOut,
            ease: slab.easeOut,
          },
          0
        ),
    };
  },
});
