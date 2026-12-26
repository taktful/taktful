import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(
  new URL('../../src/harness/harness.css', import.meta.url),
  'utf8'
);

/** The selectors in other rules that start with an element's name. */
function bareNested(text: string): string[] {
  const found: string[] = [];
  const open: string[] = [];
  const parts = text.replace(/\/\*.*?\*\//gs, '').matchAll(/([^{};]*)([{};])/g);
  for (const [, start = '', end] of parts) {
    if (end === '}') open.pop();
    if (end !== '{') continue;
    const isNested = open.some((outer) => !outer.startsWith('@'));
    const selector = start.trim();
    open.push(selector);
    if (!isNested) continue;
    // Not at the commas in an :is() or a :not().
    let list = selector;
    while (/\(/.test(list)) list = list.replace(/\([^()]*\)/g, '');
    found.push(...list.split(',').filter((one) => /^\s*[a-z]/i.test(one)));
  }
  return found.map((one) => one.trim());
}

it('starts no nested rule with an element name, which Chrome before 120 drops', () => {
  expect(
    bareNested('@media print { p { b, .c, i:is(.d, u) { x: y; } & b { } } }')
  ).toEqual(['b', 'i:is']);
  expect(bareNested(css)).toEqual([]);
});
