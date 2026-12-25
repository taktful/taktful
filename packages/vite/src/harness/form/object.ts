import { html } from '@taktful/core';
import { createDefault, type JsonSchema } from '@taktful/core/check';
import { changed, isDataField, type FormContext } from './context.ts';
import {
  fieldParts,
  fieldRow,
  groupRow,
  moreKeys,
  problemsUnder,
  setsToDefault,
  smallButton,
  textsOf,
} from './field.ts';
import { jsonButton, jsonField, viewField } from './json.ts';
import { leafField } from './leaf.ts';
import { listField, multiField } from './list.ts';
import type { Path } from './model.ts';
import { countText } from './problems.ts';
import { cardField, isTableRow, rowActions, rowKeys } from './rows.ts';
import {
  kindOf,
  misfit,
  nameOf,
  ordered,
  type ObjectSchema,
  type PropertySchema,
} from './schema.ts';
import { jsonTableRow, tableRow } from './table.ts';

/**
 * The row of the property at `path`, by its schema and its value. A row of a
 * list has the list's buttons for it too.
 */
export function field(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  let row = rowOf(ctx, path, prop, required);
  if (typeof path.at(-1) !== 'number') return row;
  if (isTableRow(ctx, path)) {
    if (!row.matches('.table-row')) row = jsonTableRow(ctx, path, prop, row);
  } else if (!row.matches('.card')) {
    // A card has them beside its summary.
    row.append(rowActions(ctx, path));
  }
  rowKeys(ctx, path, row);
  return row;
}

function rowOf(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  const { draft } = ctx;
  if (draft.view(path)) return viewField(ctx, path, prop, required);
  const now = draft.get(path);
  const isPending = draft.pending(path) !== undefined;
  if (
    now?.value === null &&
    !isPending &&
    isDataField(ctx, path) &&
    setsToDefault(prop)
  ) {
    return nullField(ctx, path, prop, required);
  }
  const { kind, why = 'Unfinished JSON' } = kindOf(prop);
  const wrong = now && misfit(prop, now.value);
  // Unfinished text is for the editor it was typed in, also when the last
  // value it parsed as fits the field. A number's control keeps its own, and
  // text pasted in a table is for the control of its cell.
  const showsPending = kind === 'number' || draft.isPasted(path);
  if (kind === 'json' || wrong || (isPending && !showsPending)) {
    return jsonField(ctx, path, prop, required, wrong ?? why);
  }
  switch (kind) {
    case 'object':
      if (typeof path.at(-1) !== 'number') {
        return objectField(ctx, path, prop, required);
      }
      return isTableRow(ctx, path)
        ? tableRow(ctx, path, prop)
        : cardField(ctx, path, prop, objectFields(ctx, path, prop));
    case 'list':
      return listField(ctx, path, prop, required);
    case 'multi':
      return multiField(ctx, path, prop, required);
    default:
      return leafField(ctx, path, prop, required);
  }
}

function setButton(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  id: string,
  describedBy: string
): HTMLElement {
  const name = nameOf(path.at(-1) ?? '', prop);
  const set = smallButton('Set', `Set ${name}`, 'control', () => {
    ctx.draft.set(path, createDefault(prop as JsonSchema));
    changed(ctx, path, 'control');
  });
  set.id = id;
  set.setAttribute('aria-describedby', describedBy);
  return set;
}

/** A top-level field set to null: sent, and null after it too. */
function nullField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  const parts = fieldParts(ctx, path, prop, required);
  const id = ctx.id();
  return fieldRow(
    ctx,
    path,
    parts,
    id,
    html`<p class="line">
      null: back to default at each Update
      ${setButton(ctx, path, prop, id, parts.describedBy)}
    </p>`
  );
}

function objectField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  const parts = fieldParts(ctx, path, prop, required);
  const isSet = ctx.draft.has(path);
  if (isSet) parts.tools.prepend(jsonButton(ctx, path));
  return groupRow(
    ctx,
    path,
    parts,
    isSet
      ? objectBody(ctx, path, prop)
      : html`<p class="line">
          not set ${setButton(ctx, path, prop, ctx.id(), parts.describedBy)}
        </p>`
  );
}

/**
 * An object's fields; from the second level down in a `<details>`. In a
 * schedule that is from the row down: an action shows, its params are folded.
 */
function objectBody(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema
): HTMLElement {
  const { draft } = ctx;
  const fields = objectFields(ctx, path, prop);
  const level = ctx.kind === 'schedule' ? path.length - 2 : path.length;
  if (level < 2) return html`<div class="fields">${fields}</div>`;
  const summary = html`<summary data-part="control"></summary>`;
  ctx.onRefresh(path, () => {
    const now = textsOf(prop, draft.get(path)?.value) || 'Fields';
    const count = draft.isOpen(path) ? 0 : problemsUnder(ctx, path);
    const tag =
      count > 0 && html`<span class="tag wrong">${countText(count)}</span>`;
    summary.replaceChildren(now, ...(tag ? [' ', tag] : []));
  });
  const details = html`<details class="fields">
    ${summary}${fields}
  </details>` as HTMLDetailsElement;
  details.open = draft.isOpen(path);
  details.addEventListener('toggle', () => {
    // Also when it is shown open, as the draft has it.
    if (draft.isOpen(path) === details.open) return;
    draft.setOpen(path, details.open);
    ctx.edited(path, 'view');
  });
  return details;
}

/** The fields an object's schema declares, then the keys it does not. */
export function objectFields(
  ctx: FormContext,
  path: Path,
  schema: ObjectSchema
): HTMLElement[] {
  const required = new Set(schema.required ?? []);
  const rows = ordered(schema).map(([key, prop]) =>
    ctx.field([...path, key], prop, required.has(key))
  );
  const more = moreKeys(ctx, path, schema);
  return more ? [...rows, more] : rows;
}
