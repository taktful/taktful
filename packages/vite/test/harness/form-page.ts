import {
  asRecord,
  buildForm,
  freshRecord,
  type ChangeKind,
  type DataForm,
  type FormRecord,
  type ObjectSchema,
  type Sending,
  type SentState,
} from '../../src/harness/form.ts';

/** A form on the page, and what a user finds and does in it. */

interface Options {
  kind?: 'data' | 'payload';
  state?: () => SentState;
  how?: () => Sending;
  paused?: () => boolean;
  start?: Record<string, unknown>;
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
export const reload = (schema: unknown, built: DataForm) =>
  fromRecord(schema, asRecord(JSON.parse(JSON.stringify(built.record())))!);

/** The row at a path: "picture/url" is `url` in `picture`. */
export const row = (path: string) => {
  let at: HTMLElement | null = null;
  for (const key of path.split('/')) {
    const above: HTMLElement | null = at;
    at = [...(above ?? document).querySelectorAll<HTMLElement>('.field')].find(
      (el) =>
        el.dataset.key === key &&
        (el.parentElement?.closest('.field') ?? null) === above
    )!;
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
