import {
  asRecord,
  buildForm,
  freshRecord,
  type ChangeKind,
  type DataForm,
  type FormRecord,
  type Layouts,
  type ObjectSchema,
  type Sending,
  type SentState,
} from '../../src/harness/form.ts';

import type { FormKind } from '../../src/harness/form/context.ts';
import { isInClosedMenu } from '../../src/harness/form/table.ts';

/** A form on the page, and what a user finds and does in it. */

interface Options {
  kind?: FormKind;
  rowText?: (value: unknown) => string;
  state?: () => SentState;
  how?: () => Sending;
  paused?: () => boolean;
  start?: Record<string, unknown>;
  width?: () => number;
  layouts?: Layouts;
}

export const form = (
  schema: unknown,
  values: Record<string, unknown> = {},
  onChange: (kind: ChangeKind) => void = () => {},
  options: Options = {}
) => fromRecord(schema, freshRecord(values), onChange, options);
export const fromRecord = (
  schema: unknown,
  record: FormRecord,
  onChange: (kind: ChangeKind) => void = () => {},
  options: Options = {}
) => {
  const built = buildForm(schema as ObjectSchema, record, onChange, {
    kind: 'data',
    ...options,
  });
  document.body.replaceChildren(built.element);
  return built;
};
/** What the form sends, without applying anything. */
export const sent = (built: DataForm) => {
  const data = built.read({ apply: false });
  if ('error' in data) throw new Error(data.error);
  return data.send;
};
export const withheld = (built: DataForm, apply = false) => {
  const data = built.read({ apply });
  if ('error' in data) throw new Error(data.error);
  return data.withheld;
};
/** The form a page reload builds from what this one has stored. */
export const reload = (
  schema: unknown,
  built: DataForm,
  options: Options = {}
) =>
  fromRecord(
    schema,
    asRecord(JSON.parse(JSON.stringify(built.record())))!,
    undefined,
    options
  );
/** Lists that can be a table are one with enough room. */
export const layouts = [
  { name: 'as cards', width: () => 0 },
  { name: 'as a table', width: () => 5000 },
];

/**
 * The row at a path: "picture/url" is `url` in `picture`. In a table one cell
 * may be both of them.
 */
export const row = (path: string) => {
  let at: HTMLElement | null = null;
  for (let keys = path.split('/'); keys.length > 0;) {
    const above: HTMLElement | null = at;
    const inside: HTMLElement[] = [
      ...(above ?? document).querySelectorAll<HTMLElement>('.field'),
    ].filter((el) => (el.parentElement?.closest('.field') ?? null) === above);
    const isAt = (el: HTMLElement, count: number) =>
      el.dataset.key === keys.slice(0, count).join('/');
    const one: HTMLElement | undefined = inside.find((el) => isAt(el, 1));
    at = one ?? inside.find((el) => isAt(el, 2))!;
    keys = keys.slice(one ? 1 : 2);
  }
  return at!;
};
export const control = <T extends HTMLElement>(
  path: string,
  selector = '[data-part="control"]'
) => row(path).querySelector<T>(selector)!;
export const type = (
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string
) => {
  el.value = value;
  el.dispatchEvent(new Event('input'));
};
export const pick = (el: HTMLSelectElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('change'));
};
export const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent!.trim()) === name
  )!;
export const more = (path: string) =>
  control<HTMLSelectElement>(path, 'select.more');
/** The visible text of an element, on one line. */
export const text = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[hidden]')) hidden.remove();
  return copy.textContent!.replace(/\s+/g, ' ').trim();
};
export const tags = (path: string) => text(control(path, '.tags'));
export const status = () => text(document.querySelector('[role="status"]')!);
/** The control or the button `name` of the row at `path`. */
export const part = <T extends HTMLElement = HTMLButtonElement>(
  path: string,
  name: string
) => {
  const at = row(path);
  // Its own first: a card has rows of its own in it.
  const all = [...at.querySelectorAll<T>(`[data-part="${name}"]`)];
  return all.find((el) => el.closest('.field') === at) ?? all[0]!;
};
export const click = (path: string, name: string) => part(path, name).click();
export const focus = () => document.activeElement as HTMLElement;
/** Presses Alt and an arrow key; whether something took it. */
export const alt = (el: Element, key: 'ArrowUp' | 'ArrowDown', more = {}) => {
  const event = new KeyboardEvent('keydown', {
    key,
    altKey: true,
    bubbles: true,
    cancelable: true,
    ...more,
  });
  el.dispatchEvent(event);
  return event.defaultPrevented;
};
export const names = (rows: unknown) =>
  (rows as { name: string }[]).map((p) => p.name).join(' ');
/** Whether something is on the page, for the eye. */
export const isShown = (el: Element) =>
  !el.closest('[hidden]') && !isInClosedMenu(el);
