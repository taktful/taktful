import { collectRefs, html, timeline, to } from 'taktful';
import { loadOpenSans } from './font.ts';
import { slab, slabIn, slabOut } from './slab.ts';

/**
 * The tag in the top-left corner, on the EBU safe lines, that both poll
 * graphics are: "a poll opened in the chat" and the result a moderator has
 * put on air.
 */

const params = {
  durationModules: 600,
  staggerModules: 50,
  /** The result bars grow once the rows have slid in. */
  durationBars: 800,
  delayBars: 300,
  staggerBars: 50,
  // GSAP's expo and power2.out.
  easeModules: 'outExpo',
  easeBars: 'outCubic',
} as const;

export interface Alternative {
  text: string;
  /** Share of the votes, 0 to 100. */
  percentage: number;
}

export interface PollContent {
  label: string;
  question: string;
  /** The result rows; none for the opened tag. */
  alternatives?: Alternative[];
  /** Below the opened tag's slot, so the two can be on air together. */
  below?: boolean;
}

export const percentageText = (percentage: number) =>
  `${Math.round(percentage)} %`;

/** The top share, 0 when nobody voted, so nobody leads. */
export const topShare = (alternatives: Alternative[]) =>
  Math.max(0, ...alternatives.map((alt) => alt.percentage));

/** A bar's share, as render() put it on the bar. */
const share = (fill: unknown) => Number((fill as HTMLElement).dataset.share);

/**
 * The tag both poll graphics share: it builds the DOM in `stage` and returns
 * the hooks they have in common, to spread into what their setup returns,
 * and helpers for the rest. A function, so each graphic keeps its own
 * descriptor and data.
 */
export function pollTag(stage: HTMLElement) {
  const refs = collectRefs(
    html`<div data-ref="frame" class="poll-notification">
      <div class="safe-area">
        <div data-ref="box" class="box">
          <div data-ref="mainSlab" class="main-slab"></div>
          <div data-ref="leadSlab" class="lead-slab"></div>
          <div class="marker"></div>
          <div data-ref="content" class="content">
            <div data-ref="label" class="label"></div>
            <div data-ref="question" class="question"></div>
            <div data-ref="results" class="results"></div>
          </div>
        </div>
      </div>
    </div>`,
    {
      frame: HTMLDivElement,
      box: HTMLDivElement,
      mainSlab: HTMLDivElement,
      leadSlab: HTMLDivElement,
      content: HTMLDivElement,
      label: HTMLDivElement,
      question: HTMLDivElement,
      results: HTMLDivElement,
    }
  );
  stage.append(refs.frame);

  const rows = () => Array.from(refs.results.children) as HTMLElement[];
  const fills = () =>
    Array.from(refs.results.querySelectorAll<HTMLElement>('.result-fill'));
  /** The label, the question and the result rows: what slides in and out. */
  const modules = () => [refs.label, refs.question, ...rows()];

  /**
   * Put the tag's content into the DOM, without animating. Rows are kept
   * when their number stays, so a new tally can move the bars from where
   * they are; new rows start with empty bars, from the stylesheet.
   */
  const render = ({ label, question, alternatives, below }: PollContent) => {
    refs.frame.classList.toggle('below', Boolean(below));
    refs.label.textContent = label;
    refs.question.textContent = question;
    refs.box.classList.toggle('has-results', alternatives !== undefined);
    if (!alternatives) {
      refs.results.replaceChildren();
      return;
    }
    if (rows().length !== alternatives.length) {
      refs.results.replaceChildren(
        ...alternatives.map(
          () =>
            html`<div class="result">
              <div class="result-text"></div>
              <div class="result-percentage"></div>
              <div class="result-bar">
                <div class="result-fill"></div>
              </div>
            </div>`
        )
      );
    }
    // The leaders are set in bold: every alternative sharing the top share,
    // none when nobody voted.
    const top = topShare(alternatives);
    for (const [i, alt] of alternatives.entries()) {
      const row = rows()[i]!;
      row.classList.toggle('leading', top > 0 && alt.percentage === top);
      row.querySelector('.result-text')!.textContent = alt.text;
      row.querySelector('.result-percentage')!.textContent = percentageText(
        alt.percentage
      );
      const fill = row.querySelector<HTMLElement>('.result-fill')!;
      fill.dataset.share = String(alt.percentage / 100);
    }
  };

  /** Each bar to the share render() put on it, from where it is. */
  const moveBars = () =>
    to(fills(), {
      scaleX: share,
      duration: params.durationBars,
      ease: params.easeBars,
    });

  const hooks = {
    build: async () => void (await loadOpenSans()),

    take: () => {
      const take = slabIn(timeline(), refs).fromTo(
        modules(),
        { opacity: 0, x: slab.slideIn },
        {
          opacity: 1,
          x: 0,
          duration: params.durationModules,
          stagger: params.staggerModules,
          ease: params.easeModules,
        },
        0
      );
      const bars = fills();
      if (bars.length > 0) {
        // Each bar grows to its alternative's share of the votes. The
        // opened tag has none.
        take.fromTo(
          bars,
          { scaleX: 0 },
          {
            scaleX: share,
            duration: params.durationBars,
            stagger: params.staggerBars,
            ease: params.easeBars,
          },
          params.delayBars
        );
      }
      return take;
    },

    takeout: () =>
      slabOut(timeline(), refs).to(
        modules(),
        {
          x: slab.slideOut,
          opacity: 0,
          duration: slab.durationOut,
          ease: slab.easeOut,
        },
        0
      ),
  };

  return { hooks, render, moveBars };
}
