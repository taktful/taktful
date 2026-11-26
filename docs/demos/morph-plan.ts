import { morphPlan, type MorphPlan } from '@taktful/tempo/path';
import type { DemoContext, Live } from '../src/harness.ts';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const SQUARES =
  'M20 20 h70 v70 h-70 Z M110 20 h70 v70 h-70 Z M20 110 h70 v70 h-70 Z M110 110 h70 v70 h-70 Z';

export const html = `
  <svg width="600" height="200">
    <path d="${CIRCLE}" fill="#ffb000" />
    <path d="${SQUARES}" fill="#6aa7ff" transform="translate(300 0)" />
  </svg>`;

export default function (_stage: HTMLElement, { log }: DemoContext): Live {
  const show = ({ orient, fillRule, ...pins }: MorphPlan) => {
    log(`orient: ${orient}, fillRule: ${fillRule}`);
    for (const [key, value] of Object.entries(pins)) {
      log(`${key}: ${JSON.stringify(value)}`);
    }
  };

  return {
    controls: {
      'Automatic plan': () => show(morphPlan(CIRCLE, SQUARES)),
      'With order: [3]': () => show(morphPlan(CIRCLE, SQUARES, { order: [3] })),
    },
  };
}
