import { html } from '@taktful/core';
import { createDefault, type JsonSchema } from '@taktful/core/check';
import type { FormContext } from './context.ts';
import {
  fieldParts,
  markInvalid,
  problemsUnder,
  reasonsUnder,
  showCount,
  smallButton,
} from './field.ts';
import { jsonButton } from './json.ts';
import { rowInserted, rowMoved, rowRemoved, type Path } from './model.ts';
import { itemsOf, kindOf, schemaAt, type PropertySchema } from './schema.ts';

/**
 * The rows of a list, and what is done with them. A row's element stays as it
 * is when the row gets another place, and so does all that is open or half
 * typed in it.
 */

/** With more rows than this, a list shows its cards closed. */
const OPEN_ROWS = 3;

const listOf = (path: Path): Path => path.slice(0, -1);
const indexOf = (path: Path): number => path.at(-1) as number;

/** Whether `path` is a row of a list that is shown as a table. */
export const isTableRow = (ctx: FormContext, path: Path): boolean =>
  typeof path.at(-1) === 'number' && ctx.isTable(listOf(path));

/** The `<ol>` or `<table>` of the list at `path`; none while it is not set. */
const rowsIn = (ctx: FormContext, path: Path) =>
  ctx.element(path)?.querySelector(':scope > .rows, :scope > .scroll > .rows');

/** The element of a row among the others. */
const itemOf = (ctx: FormContext, path: Path): Element | null | undefined =>
  ctx.element(path)?.closest('li, .table-row');

const cardAt = (ctx: FormContext, path: Path) =>
  ctx
    .element(path)
    ?.querySelector<HTMLDetailsElement>(':scope.card > .head > details');

const isCard = (ctx: FormContext, path: Path): boolean =>
  !isTableRow(ctx, path) &&
  kindOf(schemaAt(ctx.schema, path) ?? {}).kind === 'object';

/**
 * Keeps the cards of a list that are shown open, or those shown closed, as
 * they are: with another number of rows it will not be the default.
 */
function keepCards(ctx: FormContext, list: Path, open: boolean): void {
  for (const i of ctx.draft.rows(list).keys()) {
    const row = [...list, i];
    const isOpen = cardAt(ctx, row)?.open ?? ctx.draft.isOpen(row, open);
    if (isOpen === open) ctx.draft.setOpen(row, open, !open);
  }
}

/** A row as its list has it: in an `<ol>`, or as part of a table. */
export function listItem(
  ctx: FormContext,
  path: Path,
  items: PropertySchema
): HTMLElement {
  const row = ctx.field(path, items, true);
  return isTableRow(ctx, path) ? row : html`<li>${row}</li>`;
}

/** Adds a row at the end; the list is made when it is not set. */
export function addRow(ctx: FormContext, list: Path): void {
  const index = ctx.draft.rows(list).length;
  insertRow(ctx, [...list, index], newRow(ctx, list), `Row ${index + 1} added`);
}

/** The value of a row that is added to a list. */
export function newRow(ctx: FormContext, list: Path): unknown {
  const items = itemsOf(schemaAt(ctx.schema, list)) ?? {};
  // Not undefined: the draft is JSON.
  return createDefault(items as JsonSchema) ?? null;
}

/**
 * Puts the row at `path`, new in the draft, on the page among the others. Not
 * in a list that was not set: that has no rows on the page.
 */
export function showNewRow(ctx: FormContext, path: Path): void {
  const list = listOf(path);
  const next = itemOf(ctx, path);
  ctx.renumber(list, rowInserted(indexOf(path)));
  const items = itemsOf(schemaAt(ctx.schema, list)) ?? {};
  rowsIn(ctx, list)?.insertBefore(listItem(ctx, path, items), next ?? null);
}

function duplicateRow(ctx: FormContext, path: Path): void {
  const index = indexOf(path);
  insertRow(
    ctx,
    [...listOf(path), index + 1],
    structuredClone(ctx.draft.get(path)?.value),
    `Row ${index + 1} duplicated`,
    path
  );
}

/** `source`: the row above it that it is a copy of. */
function insertRow(
  ctx: FormContext,
  path: Path,
  value: unknown,
  message: string,
  source?: Path
): void {
  const { draft } = ctx;
  const list = listOf(path);
  const index = indexOf(path);
  ctx.undoable(message, () => {
    if (draft.rows(list).length === OPEN_ROWS && isCard(ctx, path)) {
      keepCards(ctx, list, true);
    }
    draft.insertRow(list, index, value);
    if (source) draft.copyEdited(source, path);
    if (isCard(ctx, path)) draft.setOpen(path, true);
    if (rowsIn(ctx, list)) showNewRow(ctx, path);
    else ctx.rebuild(list);
    ctx.edited(list, 'structure');
  });
  const first = ctx
    .element(path)
    ?.querySelector<HTMLElement>(
      ':scope > :is(.fields, .cells) :is([data-part=control], [data-part=add]):not(:disabled)'
    );
  if (first) first.focus();
  else ctx.focus(path);
}

function removeRow(ctx: FormContext, path: Path): void {
  const list = listOf(path);
  const index = indexOf(path);
  ctx.undoable(`Row ${index + 1} removed`, () => {
    const item = itemOf(ctx, path);
    if (ctx.draft.rows(list).length === OPEN_ROWS + 1 && isCard(ctx, path)) {
      keepCards(ctx, list, false);
    }
    ctx.draft.removeRow(list, index);
    ctx.renumber(list, rowRemoved(index));
    item?.remove();
    ctx.edited(list, 'structure');
  });
  const left = ctx.draft.rows(list).length;
  if (left === 0) ctx.focus(list, 'add');
  else ctx.focus([...list, Math.min(index, left - 1)], 'remove');
}

/** Moves a row one place, and keeps the focus where it is. */
function moveRow(ctx: FormContext, path: Path, by: -1 | 1): void {
  const list = listOf(path);
  const from = indexOf(path);
  const to = from + by;
  if (to < 0 || to >= ctx.draft.rows(list).length) return;
  const active = document.activeElement;
  ctx.undoable(`Row ${from + 1} moved ${by < 0 ? 'up' : 'down'}`, () => {
    const item = itemOf(ctx, path);
    // The other row goes round this one: taking an element out of the page
    // takes the focus from it.
    const other = itemOf(ctx, [...list, to]);
    ctx.draft.moveRow(list, from, to);
    ctx.renumber(list, rowMoved(from, to));
    if (other && by < 0) item?.after(other);
    else if (other) item?.before(other);
    ctx.edited(list, 'structure');
    item?.scrollIntoView({ block: 'nearest' });
  });
  // The button used is disabled at the end of the list: on to the other one.
  if (active instanceof HTMLButtonElement && active.disabled) {
    ctx.focus(path, by < 0 ? 'down' : 'up');
  }
}

/** The buttons of a row. */
export function rowActions(ctx: FormContext, path: Path): HTMLElement {
  const { draft } = ctx;
  const up = smallButton('↑', '', 'up', () => moveRow(ctx, path, -1));
  const down = smallButton('↓', '', 'down', () => moveRow(ctx, path, 1));
  const copy = smallButton('', '', 'duplicate', () => duplicateRow(ctx, path));
  // Drawn: not every system has a font with a sign for it.
  copy.replaceChildren(
    html`<svg viewBox="0 0 12 16" aria-hidden="true">
      <path d="M8.5 5.5v-3h-8v8h3M3.5 5.5h8v8h-8z" />
    </svg>`
  );
  const remove = smallButton('✕', '', 'remove', () => removeRow(ctx, path));

  /** Names a button, and disables it where there is a reason to. */
  const show = (el: HTMLButtonElement, name: string, why?: string | false) => {
    el.setAttribute('aria-label', name);
    el.title = why ? `${name}: ${why}` : name;
    el.disabled = Boolean(why);
  };
  ctx.onRefresh(path, () => {
    const list = listOf(path);
    const index = indexOf(path);
    const count = draft.rows(list).length;
    const { minItems = 0, maxItems = Infinity } =
      schemaAt(ctx.schema, list) ?? {};
    const row = `row ${index + 1}`;
    const reasons = reasonsUnder(ctx, path);
    show(up, `Move ${row} up`, index === 0 && 'it is the first');
    show(down, `Move ${row} down`, index === count - 1 && 'it is the last');
    show(
      copy,
      `Duplicate ${row}`,
      count >= maxItems
        ? `the list has at most ${maxItems}`
        : reasons.length > 0 &&
            `not all of it is a value (${reasons.join(', ')})`
    );
    show(
      remove,
      `Remove ${row}`,
      count <= minItems && `the list has at least ${minItems}`
    );
  });
  return html`<div class="tools actions">${up}${down}${copy}${remove}</div>`;
}

/** Keeps a row's key at its place, and moves it with Alt and an arrow key. */
export function rowKeys(ctx: FormContext, path: Path, row: HTMLElement): void {
  ctx.onRefresh(path, () => {
    row.dataset.key = String(path.at(-1));
  });
  row.addEventListener('keydown', (event) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key] as -1 | 1 | undefined;
    const isAlt =
      event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    // The row it is in has had it, or it is a select's own shortcut.
    if (!by || !isAlt || event.isComposing || event.defaultPrevented) return;
    if (event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    moveRow(ctx, path, by);
  });
}

/**
 * An object in a list: a card with the object's first texts as its summary.
 * The `<details>` has no more than that, so the row's buttons come between
 * the summary and the fields, for the eye and for the Tab key.
 */
export function cardField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  fields: HTMLElement[]
): HTMLElement {
  const { draft } = ctx;
  const parts = fieldParts(ctx, path, prop, true);
  parts.tools.prepend(jsonButton(ctx, path));
  const problems = html`<span id=${ctx.id()} class="tag wrong" hidden></span>`;
  const texts = html`<span class="texts"></span>`;
  parts.title.classList.add('name');
  const summary = html`<summary id=${ctx.id()} data-part="control">
    ${parts.title} ${texts}
  </summary>`;
  const details = html`<details>${summary}</details>` as HTMLDetailsElement;
  const inner = html`<div class="fields">
    ${parts.below}${parts.tools}${fields}
  </div>`;

  const count = () => ctx.problemsAt(path).length + problemsUnder(ctx, path);
  const isWrong = () => count() > 0;
  const byDefault = () =>
    isWrong() || draft.rows(listOf(path)).length <= OPEN_ROWS;
  const show = (open: boolean) => {
    details.open = open;
    inner.hidden = !open;
  };
  // An open one shows them at its fields.
  const showProblems = () => showCount(problems, details.open ? 0 : count());
  show(draft.isOpen(path, byDefault()));
  let wasWrong = isWrong();
  ctx.onRefresh(path, () => {
    texts.textContent = ctx.rowText(prop, draft.get(path)?.value);
    const wrong = isWrong();
    // One that got a problem opens, unless it was closed by hand.
    if (wrong && !wasWrong && draft.isOpen(path, true)) show(true);
    wasWrong = wrong;
    showProblems();
  });
  details.addEventListener('toggle', () => {
    inner.hidden = !details.open;
    showProblems();
    // Also when it is shown open, as the draft has it.
    if (draft.isOpen(path, byDefault()) === details.open) return;
    draft.setOpen(path, details.open, byDefault());
    ctx.edited(path, 'view');
  });
  const card = html`<div
    class="field card"
    role="group"
    data-key=${String(indexOf(path))}
    aria-labelledby=${summary.id}
    aria-describedby=${`${problems.id} ${parts.describedBy}`}
  >
    <div class="head">
      ${details}${problems}${parts.tags}${rowActions(ctx, path)}
    </div>
    ${inner}
  </div>`;
  markInvalid(ctx, path, card);
  return card;
}

/** Opens a card now, not at the event of its `<details>`. */
export function openCard(card: HTMLElement): void {
  card.querySelector<HTMLDetailsElement>(':scope > .head > details')!.open =
    true;
  card.querySelector<HTMLElement>(':scope > .fields')!.hidden = false;
}
