import {
  collectRefs,
  cubicBezier,
  html,
  tempoSetup,
  timeline,
  type Timeline,
} from 'taktful';
import { loadOpenSans } from '../shared/font.ts';
import descriptor, { type Data } from './manifest.ts';

const letters = ['A', 'B', 'C', 'D'];

// The curves the stylesheet's transitions had, by their CSS names.
const ease = cubicBezier(0.25, 0.1, 0.25, 1);
const easeIn = cubicBezier(0.42, 0, 1, 1);
const easeOut = cubicBezier(0, 0, 0.58, 1);
const smooth = cubicBezier(0.2, 0.8, 0.2, 1);

/**
 * What one alternative shows at a step. Step 0 is the stylesheet's (the
 * state off air); step 1 marks the correct answer and dims the others;
 * step 2 marks it and shows how the viewers voted.
 */
function look(step: number, data: Data, i: number) {
  const correct = i + 1 === data.correct;
  const marked = step >= 1 && correct;
  return {
    opacity: step === 1 && !correct ? 0.45 : 1,
    borderColor: marked ? 'var(--overlay-accent)' : 'rgb(255 255 255 / 20%)',
    // The accent at 14 %.
    backgroundColor: marked ? 'rgb(45 209 125 / 14%)' : 'rgb(0 0 0 / 0%)',
    letter: marked ? 'var(--overlay-accent)' : 'var(--overlay-text)',
    figures: step === 2 ? 1 : 0,
    share: step === 2 ? (data.alternatives[i]?.percentage ?? 0) / 100 : 0,
  };
}

/**
 * The quiz's setup, on its own: `tempoSetup()` types it for the descriptor
 * (the data `render()` gets, and only hooks a controller knows) without
 * making an element, so graphic.ts is only the element and this file only
 * the hooks.
 *
 * Three steps, on tempo. The stylesheet is the state off air (no step);
 * each move tweens what differs between the state it leaves and the one
 * it goes to, with the length and curve the stylesheet's transitions gave
 * the state it goes to: 500 ms, and 800 for the figures and the bars into
 * step 2 (with every share at 0 no bar moves, but the figures still take
 * 800). The card's `data-step` says which step it shows. The controller
 * works out the step from `goto` and `delta`.
 */
export const setup = tempoSetup(descriptor, (graphic) => {
  const refs = collectRefs(
    html`<div data-ref="card" class="quiz">
      <p data-ref="question" class="question"></p>
      <ol data-ref="alternatives" class="alternatives"></ol>
    </div>`,
    {
      card: HTMLDivElement,
      question: HTMLParagraphElement,
      alternatives: HTMLOListElement,
    }
  );
  const { card } = refs;
  graphic.stage.append(card);
  const rows = () => [...refs.alternatives.children] as HTMLLIElement[];

  /**
   * The move from step `from` with `before` to step `to` with `data`.
   * `fresh`: the rows were made by the last render, so they show the
   * stylesheet's state; they are set to the step's at once, as new
   * elements take their state without a transition.
   */
  const move = (
    from: number,
    before: Data,
    to: number,
    data: Data,
    fresh = false
  ): Timeline => {
    const tl = timeline();
    const figures = to === 2 ? { duration: 800, ease: smooth } : { ease };
    const bars = { duration: to === 2 ? 800 : 500, ease: smooth };
    for (const [i, row] of rows().entries()) {
      const a = look(from, before, i);
      const b = look(to, data, i);
      const letter = row.querySelector('.letter')!;
      const share = row.querySelector('.share')!;
      if (fresh) {
        tl.set(
          row,
          {
            opacity: b.opacity,
            borderColor: b.borderColor,
            backgroundColor: b.backgroundColor,
            '--share': b.share,
          },
          0
        )
          .set(letter, { backgroundColor: b.letter }, 0)
          .set(share, { opacity: b.figures }, 0);
        continue;
      }
      if (
        a.opacity !== b.opacity ||
        a.borderColor !== b.borderColor ||
        a.backgroundColor !== b.backgroundColor
      ) {
        tl.to(
          row,
          {
            opacity: b.opacity,
            borderColor: { to: b.borderColor, space: 'srgb' },
            backgroundColor: { to: b.backgroundColor, space: 'srgb' },
            duration: 500,
            ease,
          },
          0
        );
      }
      if (a.letter !== b.letter) {
        tl.to(
          letter,
          {
            backgroundColor: { to: b.letter, space: 'srgb' },
            duration: 500,
            ease,
          },
          0
        );
      }
      if (a.figures !== b.figures) {
        tl.to(share, { opacity: b.figures, duration: 500, ...figures }, 0);
      }
      if (a.share !== b.share) {
        tl.to(row, { '--share': b.share, ...bars }, 0);
      }
    }
    return tl;
  };

  // `data-step` and the `correct` class below are for the tests
  // (quiz.spec.ts); the stylesheet does not read them.
  const showStep = (step: number) =>
    timeline().set(card, { 'attr:data-step': String(step) }, 0);

  return {
    build: async () => void (await loadOpenSans()),

    render(data) {
      refs.question.textContent = data.question;
      // Rows are kept when their number stays, so the bars move from their
      // old share to the new one instead of starting from zero.
      if (refs.alternatives.children.length !== data.alternatives.length) {
        refs.alternatives.replaceChildren(
          ...data.alternatives.map(
            () =>
              html`<li class="alternative">
                <span class="letter"></span>
                <span class="text"></span>
                <span class="share"></span>
                <span class="fill"></span>
              </li>`
          )
        );
      }
      for (const [i, alt] of data.alternatives.entries()) {
        const row = refs.alternatives.children[i] as HTMLLIElement;
        row.classList.toggle('correct', i + 1 === data.correct);
        row.querySelector('.letter')!.textContent = letters[i] ?? '';
        row.querySelector('.text')!.textContent = alt.text;
        row.querySelector('.share')!.textContent =
          `${Math.round(alt.percentage)} %`;
      }
    },

    take: (step, data) =>
      timeline()
        .add(showStep(step), 0)
        .to(card, { opacity: 1, duration: 500, ease: easeOut }, 0)
        .to(card, { y: 0, duration: 500, ease: smooth }, 0)
        .add(move(0, data, step, data), 0),

    step: (to, from, data) =>
      timeline()
        .add(showStep(to), 0)
        .add(move(from, data, to, data), 0),

    takeout: () =>
      timeline().to(card, { opacity: 0, y: 40, duration: 400, ease: easeIn }),

    // In place: what the new data changes at the step on screen, a new
    // correct answer or new shares. At step 0 nothing shows either.
    update: (prev, next) => ({
      in: () => {
        const step = graphic.currentStep ?? 0;
        // render() made new rows when their number changed.
        const fresh = prev.alternatives.length !== next.alternatives.length;
        return move(step, prev, step, next, fresh);
      },
    }),
  };
});
