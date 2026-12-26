import { morphPlan, type MorphPlan } from '@taktful/tempo/path';
import type { DemoContext, Live } from '../src/harness.ts';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const STAR =
  'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z';
const SQUARES =
  'M20 20 h70 v70 h-70 Z M110 20 h70 v70 h-70 Z M20 110 h70 v70 h-70 Z M110 110 h70 v70 h-70 Z';

export const html = `
  <svg width="600" height="200">
    <path d="${CIRCLE}" fill="#ffb000" />
    <path d="${STAR}" fill="#3ed6b5" transform="translate(200 0)" />
    <path d="${SQUARES}" fill="#6aa7ff" transform="translate(400 0)" />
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
      'Circle to star': () => show(morphPlan(CIRCLE, STAR)),
      'Circle to squares': () => show(morphPlan(CIRCLE, SQUARES)),
      'With order: [3]': () => show(morphPlan(CIRCLE, SQUARES, { order: [3] })),
    },
  };
}
