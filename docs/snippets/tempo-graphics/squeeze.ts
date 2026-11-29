import { set, tempoElement, timeline, trialStyles } from 'taktful';
import { defineGraphic, gdd } from 'taktful/schema';

// A title squeezed to fit 600 px: its letter spacing is found by measuring,
// starting from the spacing the last take or update left.
const descriptor = defineGraphic({
  id: 'title',
  name: 'Title',
  supportsNonRealTime: true,
  schema: gdd.object({ title: gdd.singleLine({ default: 'Title' }) }),
});

export default tempoElement(descriptor, {
  styles: 'h1 { display: inline-block; white-space: nowrap; opacity: 0; }',
  url: import.meta.url,
  setup(graphic) {
    const title = document.createElement('h1');
    graphic.stage.append(title);
    /** The title's width with a letter spacing of `px`, in a trial. */
    const widthAt = (px: number) =>
      trialStyles(
        title,
        { letterSpacing: `${px}px` },
        () => title.getBoundingClientRect().width
      );
    /** The spacing the last animation left, which render() can't know. */
    const current = () => parseFloat(title.style.letterSpacing) || 0;
    /**
     * One pass from `from` px: the widest spacing at which the title fits,
     * down to -4 px. A letter spacing adds after each letter, so the width
     * moves by the title's length per px.
     */
    const fit = (from: number) => {
      const letters = Math.max(1, title.textContent?.length ?? 0);
      const px = from + (600 - widthAt(from)) / letters;
      return Math.min(0, Math.max(-4, Math.floor(px * 2) / 2));
    };
    return {
      render(data) {
        title.textContent = data.title;
      },
      // Two passes in a take, the second from where the first ended; one in
      // an update, from the spacing on air.
      take: () =>
        timeline()
          .add(set(title, { letterSpacing: `${fit(fit(current()))}px` }))
          .to(title, { opacity: 1, duration: 300 }),
      takeout: () => timeline().to(title, { opacity: 0, duration: 300 }),
      update: () => ({
        in: () => set(title, { letterSpacing: `${fit(current())}px` }),
      }),
    };
  },
});
