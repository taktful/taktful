import { html } from '@taktful/core';
import type { FormContext } from './context.ts';
import {
  controlName,
  fieldParts,
  groupRow,
  problemsUnder,
  showCount,
  smallButton,
  type FieldParts,
} from './field.ts';
import { jsonButton } from './json.ts';
import type { Path } from './model.ts';
import { addRow, listItem } from './rows.ts';
import {
  itemsOf,
  labelOf,
  rangeText,
  rowsText,
  type PropertySchema,
} from './schema.ts';
import { columnCount, layoutSwitch, tableOf } from './table.ts';

/** A list with a row for each item; objects as cards, or in a table. */
export function listField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  const { draft } = ctx;
  const { minItems = 0, maxItems = Infinity } = prop;
  const items = itemsOf(prop) ?? {};
  const parts = fieldParts(ctx, path, prop, required);
  const add = smallButton('Add row', '', 'add', () => addRow(ctx, path));

  ctx.onRefresh(path, () => {
    const isFull = draft.rows(path).length >= maxItems;
    const name = `Add a row to ${controlName(ctx, path)}`;
    add.setAttribute('aria-label', name);
    add.title = isFull ? `${name}: it has at most ${maxItems}` : name;
    add.disabled = isFull;
  });

  if (!draft.has(path)) {
    // The two ways to start, side by side. There is no picture to fill in.
    parts.below.querySelector('.placeholder')?.remove();
    const example = parts.below.querySelector('.example');
    return groupRow(
      ctx,
      path,
      parts,
      html`<div class="line">${add}${example}</div>`
    );
  }

  addTag(ctx, parts, (count) => {
    ctx.onRefresh(path, () => {
      const { length } = draft.rows(path);
      const range = rangeText(prop);
      count.textContent = `${rowsText(length)}${range ? ` · ${range}` : ''}`;
      // The problem below the rows says so in words.
      count.classList.toggle('wrong', length > maxItems || length < minItems);
    });
  });
  addTag(ctx, parts, (problems) => {
    problems.classList.add('wrong');
    ctx.onRefresh(path, () => showCount(problems, problemsUnder(ctx, path)));
  });
  parts.tools.prepend(jsonButton(ctx, path));
  if (columnCount(prop) > 0) parts.tools.prepend(layoutSwitch(ctx, path));
  const rows = draft
    .rows(path)
    .map((_, i) => listItem(ctx, [...path, i], items));
  const body = groupRow(
    ctx,
    path,
    parts,
    ctx.isTable(path)
      ? tableOf(ctx, path, prop, rows)
      : html`<ol class="rows">
          ${rows}
        </ol>`
  );
  const { description } = items;
  if (description) {
    parts.below.append(html`<p class="hint">Each row: ${description}</p>`);
  }
  body.append(parts.problem, add);
  return body;
}

/** Puts a tag behind the name, which describes the group too. */
function addTag(
  ctx: FormContext,
  parts: FieldParts,
  show: (tag: HTMLElement) => void
): void {
  const tag = html`<span id=${ctx.id()} class="tag"></span>`;
  show(tag);
  parts.tags.append(' ', tag);
  parts.describedBy += ` ${tag.id}`;
}

/** A choice of any of the options: a box for each. */
export function multiField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  const { draft } = ctx;
  const parts = fieldParts(ctx, path, prop, required);
  const json = jsonButton(ctx, path);
  parts.tools.prepend(json);
  // The first box ticked sets it, and the row is not built again.
  ctx.onRefresh(path, () => {
    json.hidden = !draft.has(path);
  });
  const options = itemsOf(prop)?.enum ?? [];
  const boxes = options.map((option) => {
    const box = html`<input
      type="checkbox"
      data-part="control"
    />` as HTMLInputElement;
    box.checked = draft.rows(path).includes(option);
    box.addEventListener('change', () => {
      // The others keep their order, and a new one goes last.
      const others = draft.rows(path).filter((value) => value !== option);
      draft.set(path, box.checked ? [...others, option] : others);
      ctx.edited(path, 'structure');
    });
    return html`<label class="inline">${box}${labelOf(prop, option)}</label>`;
  });
  return groupRow(ctx, path, parts, html`<div class="options">${boxes}</div>`);
}
