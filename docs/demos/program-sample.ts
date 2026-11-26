import { createProgram, timeline } from '@taktful/tempo';
import type { DemoContext, Live } from '../src/harness.ts';

export default function (_stage: HTMLElement, { log }: DemoContext): Live {
  const score = { home: 0, away: 0 };
  const program = createProgram();
  program.place(
    timeline({ defaults: { ease: 'linear', duration: 1000 } })
      .to(score, { home: 3 })
      .marker('goal', { team: 'away' })
      .to(score, { away: 1 }),
    { at: 500 }
  );

  const sample = (t: number) => {
    const values = [...(program.sample(t).get(score) ?? [])].map(
      ([prop, v]) => `${prop}: ${JSON.stringify(v)}`
    );
    log(`sample(${t}): ${values.join(', ') || 'nothing bound yet'}`);
  };

  return {
    controls: {
      'sample(0)': () => sample(0),
      'sample(1000)': () => sample(1000),
      'sample(2000)': () => sample(2000),
      'markersBetween(0, 2000)': () => {
        for (const m of program.markersBetween(0, 2000))
          log(`marker ${m.name} ${JSON.stringify(m.data)} at ${m.time}`);
      },
      // Nothing above wrote the object.
      'Read score': () => log(`score is ${JSON.stringify(score)}`),
    },
  };
}
