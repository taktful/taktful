import { describe, expect, it } from 'vitest';
import { outputName } from '../src/output-name.ts';

describe('outputName', () => {
  it.each([
    // Kept: letters, digits, dots, underscores, hyphens.
    ['lower-third', 'lower-third'],
    ['com.my-company.my-lowerthird', 'com.my-company.my-lowerthird'],
    ['Card_2', 'Card_2'],
    // Not safe in a file name or a relative URL in `main`.
    ['a:b?c', 'a_b_c'],
    ['a#b', 'a_b'],
    ['a%20b', 'a_20b'],
    ['a\\b', 'a_b'],
    ['a b', 'a_b'],
    ['café', 'caf_'],
    // "/" is refused by defineGraphic(), as the spec has it; a descriptor
    // made without it still gets a name in the output folder.
    ['a/b', 'a_b'],
    ['a/../b', 'a_.._b'],
    ['../a', '_._a'],
    ['a//b', 'a__b'],
    ['/a/', '_a_'],
    ['/', '_'],
    ['.', '_'],
    // A dot at either end: hidden, or dropped on Windows.
    ['..', '__'],
    ['.x', '_x'],
    ['x.', 'x_'],
    // Windows device names, whatever the case or extension.
    ['CON', 'CON_'],
    ['nul.json', 'nul_.json'],
    ['com1', 'com1_'],
    ['console', 'console'],
  ])('%s is %s', (id, name) => {
    expect(outputName(id)).toBe(name);
  });
});
