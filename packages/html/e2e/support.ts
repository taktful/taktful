import { existsSync } from 'node:fs';
import { test as base, expect, type Page } from '@playwright/test';
import { CHROME_115 } from '../playwright.config.ts';
import type { Harness } from './fixture/main.ts';

/** A template's static parts and values, as a tag function gets them. */
export interface Template {
  strings: string[];
  values: unknown[];
}

/**
 * A template to build in the page. Not named `html`, so that Prettier
 * leaves the markup as written.
 */
export const tpl = (
  strings: TemplateStringsArray,
  ...values: unknown[]
): Template => ({ strings: [...strings], values });

/**
 * The template's markup with each value written in. A value is escaped
 * with character references, so that text and attribute values, quoted or
 * not, read it as the text it is (a value in raw text or a CDATA section
 * would not be read so); with `raw`, as written.
 */
export function markup({ strings, values }: Template, raw = false): string {
  const write = (value: unknown) => {
    const text = String(value);
    return raw
      ? text
      : text.replace(/[&<>"'`=\t\n\f\r ]/g, (c) => `&#${c.charCodeAt(0)};`);
  };
  return strings.reduce((out, part, i) => out + write(values[i - 1]) + part);
}

export const test = base.extend<{ major: number }, { harness: Page }>({
  /** The fixture page, one per worker. */
  harness: [
    async ({ browser }, use, workerInfo) => {
      const page = await browser.newPage();
      await page.goto(workerInfo.project.use.baseURL!);
      await page.waitForFunction(() => 'harness' in window);
      await use(page);
      await page.close();
    },
    { scope: 'worker' },
  ],
  /**
   * The browser's major version: 115 in the chrome-115 project, and 158,
   * Playwright's Chromium, in the other. The cases and html's messages say
   * what "newer Chromium, as 158" makes, so a Playwright bump that brings
   * another Chromium fails here until those claims are checked in it and
   * this is moved on.
   */
  major: [
    async ({ browser }, use, testInfo) => {
      const in115 = testInfo.project.name === 'chrome-115';
      test.skip(
        in115 && !existsSync(CHROME_115),
        `no Chrome for Testing 115 at ${CHROME_115}`
      );
      const major = Number(browser.version().split('.')[0]);
      expect(major, browser.version()).toBe(in115 ? 115 : 158);
      await use(major);
    },
    { auto: true },
  ],
});

export { expect };

type Within = Parameters<Harness['parse']>[1];

/** html's tree for the template in the page, or the message it throws. */
export const build = (page: Page, { strings, values }: Template) =>
  page.evaluate(
    ([strings, values]) =>
      (window as unknown as { harness: Harness }).harness.build(
        strings,
        values
      ),
    [strings, values] as const
  );

/**
 * The nodes the page's parser makes of `markup` in a <template>, or in an
 * <svg> or <math> in it; with `root`, without whitespace around them.
 */
export const parse = (
  page: Page,
  markup: string,
  within: Within = '',
  root = false
) =>
  page.evaluate(
    ([markup, within, root]) =>
      (window as unknown as { harness: Harness }).harness.parse(
        markup,
        within,
        root
      ),
    [markup, within, root] as const
  );

/**
 * Check that html builds the tree the page's parser makes of the template's
 * markup, in a <template> or, for an SVG element at the root, in an <svg>,
 * and return that tree.
 */
export async function same(
  page: Page,
  template: Template,
  within: Within = ''
): Promise<string> {
  const parsed = await parse(page, markup(template), within, true);
  expect(await build(page, template)).toEqual({ tree: parsed });
  return parsed;
}

/** Check that html throws a message with `message` in it, and return it. */
export async function throws(
  page: Page,
  template: Template,
  message: string
): Promise<string> {
  const built = await build(page, template);
  expect(built, 'html throws').toHaveProperty('error');
  const { error } = built as { error: string };
  expect(error).toContain(message);
  return error;
}
