import { html } from '@taktful/core';
import { changed, type FormContext, type Layout } from './context.ts';
import {
  controlName,
  fieldParts,
  markInvalid,
  moreKeys,
  named,
  smallButton,
} from './field.ts';
import { jsonButton } from './json.ts';
import type { Path } from './model.ts';
import { pasteCells } from './paste.ts';
import { rowActions } from './rows.ts';
import {
  hasAlpha,
  itemsOf,
  kindOf,
  misfit,
  nameOf,
  ordered,
  type PropertySchema,
} from './schema.ts';

/**
 * A list of objects as a table: the rows of rows.ts, with a cell for each
 * value in place of a card.
 */

export interface Column {
  /** From the row: one key, or two for a value in an object in it. */
  path: string[];
  prop: PropertySchema;
  label: string;
  required: boolean;
  hidden: boolean;
}

/** The columns of a property of the row: more than one for an object. */
interface Group {
  key: string;
  prop: PropertySchema;
  required: boolean;
  columns: Column[];
}

const CELL_KINDS = ['select', 'boolean', 'number', 'color', 'text'];

const isCellSchema = (prop: PropertySchema): boolean =>
  CELL_KINDS.includes(kindOf(prop).kind) &&
  !prop.gddType?.startsWith('multi-line');

function groupsOf(items: PropertySchema): Group[] | undefined {
  if (kindOf(items).kind !== 'object') return undefined;
  const isRequired = (of: PropertySchema, key: string) =>
    of.required?.includes(key) ?? false;
  const groups = ordered(items).map(([key, prop]): Group => {
    const label = nameOf(key, prop);
    const required = isRequired(items, key);
    const hidden = Boolean(prop.hidden);
    const own = { path: [key], prop, label, required, hidden };
    if (kindOf(prop).kind !== 'object') {
      return { key, prop, required, columns: isCellSchema(prop) ? [own] : [] };
    }
    const inner = ordered(prop);
    const fits =
      inner.length <= 2 && inner.every(([, sub]) => isCellSchema(sub));
    const columns = inner.map(([name, sub]) => ({
      path: [key, name],
      prop: sub,
      label: `${label} · ${nameOf(name, sub)}`,
      required: isRequired(prop, name),
      hidden: hidden || Boolean(sub.hidden),
    }));
    return { key, prop, required, columns: fits ? columns : [] };
  });
  return groups.every(({ columns }) => columns.length > 0) ? groups : undefined;
}

const columnsOf = (items: PropertySchema): Column[] =>
  groupsOf(items)?.flatMap((group) => group.columns) ?? [];

/**
 * How many columns a list has as a table. None when it can't be one: its rows
 * are not objects, or have something that needs more room than a cell.
 */
export const columnCount = (list: PropertySchema): number =>
  columnsOf(itemsOf(list) ?? {}).length;

/** The least width of a column. A colour has a swatch beside its text. */
const COLUMN = 80;
const COLOR_COLUMN = 110;
/** With the two digits of its alpha. */
const ALPHA_COLUMN = 126;
/** The width of a row's name and its "…" together. */
const ROW_CONTROLS = 84;
/** What the border and padding of each object around a list take, about. */
const INSET = 12;

/** The least width of a column of colours; none for another. */
function colorWidth({ prop }: Column): number | undefined {
  if (kindOf(prop).kind !== 'color') return undefined;
  return hasAlpha(prop) ? ALPHA_COLUMN : COLOR_COLUMN;
}

/** The width a table with these columns takes at least. */
const tableWidth = (columns: Column[]) =>
  columns.reduce(
    (sum, column) => sum + (colorWidth(column) ?? COLUMN),
    ROW_CONTROLS
  );

/** Whether `list`, at `path`, fits as a table in a form of this width. */
export function fitsTable(list: PropertySchema, path: Path, width: number) {
  const columns = columnsOf(itemsOf(list) ?? {});
  return (
    columns.length > 0 && tableWidth(columns) <= width - INSET * path.length
  );
}

/** The buttons that choose between the two. */
export function layoutSwitch(ctx: FormContext, path: Path): HTMLElement {
  const option = (layout: Layout, label: string) => {
    const el = named(
      ctx,
      path,
      smallButton(label, '', layout, () => ctx.showAs(path, layout)),
      (field) => `Show ${field} as ${layout === 'table' ? 'a table' : 'cards'}`
    );
    el.setAttribute(
      'aria-pressed',
      String(ctx.isTable(path) === (layout === 'table'))
    );
    return el;
  };
  return html`<span class="switch">
    ${option('table', 'Table')}${option('cards', 'Cards')}
  </span>`;
}

/** The table around the rows of a list. */
export function tableOf(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  rows: HTMLElement[]
): HTMLElement {
  const columns = columnsOf(itemsOf(prop) ?? {});
  const least = tableWidth(columns);
  // The list has its name above it, for the eye.
  const caption = html`<caption class="unseen"></caption>`;
  ctx.onRefresh(path, () => {
    caption.textContent = nameOf(path.at(-1) ?? '', prop);
  });
  const table = html`<table class="rows">
    ${caption}
    <thead>
      <tr>
        <th scope="col" class="row-name"><span class="unseen">Row</span></th>
        ${columns.map((column) => {
          const { label, prop, hidden } = column;
          const th = html`<th scope="col" title=${prop.description}>
            ${label} ${hidden && html`<span class="tag">hidden</span>`}
          </th>`;
          // Its part of a wider table too. The others share the rest.
          const width = colorWidth(column);
          if (width) th.style.width = `${(100 * width) / least}%`;
          return th;
        })}
        <th scope="col" class="row-menu">
          <span class="unseen">Actions</span>
        </th>
      </tr>
    </thead>
    ${rows}
  </table>`;
  table.style.minWidth = `${least}px`;
  table.addEventListener('paste', (event) =>
    pasteCells(ctx, path, columns, event)
  );
  return html`<div class="scroll">${table}</div>`;
}

/** Whether a row's menu is open: its actions, and what its cells have. */
const isMenuOpen = (row: Element): boolean => row.matches('.open');

/** Opens or closes the menu of a table's row. */
export function setMenu(row: Element, open: boolean): void {
  row.classList.toggle('open', open);
  row.querySelector<HTMLElement>(':scope > .menu')!.hidden = !open;
  row
    .querySelector('[data-part="menu"]')!
    .setAttribute('aria-expanded', String(open));
}

/** In the menu of a table's row while that is closed. */
export function isInClosedMenu(el: Element): boolean {
  const row = el.closest('.menu, .cell-tools')?.closest('.table-row');
  return row != null && !isMenuOpen(row);
}

/** An object in a list as a row of its table. */
export function tableRow(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema
): HTMLElement {
  const { draft } = ctx;
  const parts = fieldParts(ctx, path, prop, true);
  parts.tools.prepend(jsonButton(ctx, path));
  const groups = groupsOf(prop) ?? [];
  const notes = [moreKeys(ctx, path, prop)];
  const unsets: HTMLElement[] = [];
  const cells = groups.flatMap((group) => {
    const at = [...path, group.key];
    const isObject = kindOf(group.prop).kind === 'object';
    const now = draft.get(at);
    if (
      isObject &&
      (draft.view(at) ||
        draft.pending(at) !== undefined ||
        (now && misfit(group.prop, now.value)))
    ) {
      // It has no fields to show: its JSON, over its columns.
      const cell = ctx.field(at, group.prop, group.required);
      (cell as HTMLTableCellElement).colSpan = group.columns.length;
      return [cell];
    }
    if (isObject) {
      notes.push(moreKeys(ctx, at, group.prop));
      if (!group.required) unsets.push(unsetButton(ctx, path, group));
    }
    return group.columns.map((column) =>
      ctx.field([...path, ...column.path], column.prop, column.required)
    );
  });
  const row = rowElement(ctx, path, {
    name: parts.title,
    cells,
    span: spanOf(prop),
    menu: [parts.tools, ...unsets, parts.below],
    notes: [parts.problem, ...notes],
    describedBy: parts.describedBy,
  });
  parts.title.after(' ', parts.tags);
  // Focused to go to what is wrong with the object itself.
  row.dataset.part = 'group';
  markInvalid(ctx, path, row);
  return row;
}

/**
 * The ⊘ of an object in the table's row at `path`: the object has cells for
 * its values, and no field of its own to have it.
 */
function unsetButton(
  ctx: FormContext,
  path: Path,
  { key, prop }: Group
): HTMLElement {
  // From the row's path as it is then: the row may have moved.
  const at = () => [...path, key];
  const button = smallButton(
    `⊘ ${nameOf(key, prop)}`,
    '',
    `unset-${key}`,
    () => {
      const object = at();
      ctx.undoable(`${controlName(ctx, object)} unset`, () => {
        ctx.draft.unset(object);
        // Its first cell, where it would be set again.
        changed(ctx, object, 'control');
      });
    }
  );
  ctx.onRefresh(path, () => {
    button.disabled = !ctx.draft.has(at());
  });
  return named(ctx, path, button, () => `Unset ${controlName(ctx, at())}`);
}

/** A row of a table that is edited as JSON: `field` in one cell. */
export function jsonTableRow(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  field: HTMLElement
): HTMLElement {
  // Its label is the row's name. The rest is not in a .field of its own: the
  // row is the field.
  const [name, ...rest] = field.children as Iterable<HTMLElement>;
  const span = spanOf(prop);
  return rowElement(ctx, path, {
    name: name!,
    cells: [html`<td colspan=${span}>${rest}</td>`],
    span,
    menu: [],
    notes: [],
  });
}

const spanOf = (items: PropertySchema): number => columnsOf(items).length || 1;

function rowElement(
  ctx: FormContext,
  path: Path,
  {
    name,
    cells,
    span,
    menu,
    notes,
    describedBy,
  }: {
    name: HTMLElement;
    cells: HTMLElement[];
    /** The number of columns the cells take. */
    span: number;
    menu: HTMLElement[];
    notes: (HTMLElement | undefined)[];
    describedBy?: string;
  }
): HTMLElement {
  name.id = ctx.id();
  const menuId = ctx.id();
  const more = named(
    ctx,
    path,
    smallButton('…', '', 'menu', () => setMenu(row, !isMenuOpen(row))),
    (field) => `Actions for ${field}`
  );
  more.setAttribute('aria-controls', menuId);
  // A <tbody> each: a row is up to three of the table's.
  const row = html`<tbody
    class="field table-row"
    tabindex="-1"
    data-key=${String(path.at(-1))}
    aria-labelledby=${name.id}
    aria-describedby=${describedBy}
  >
    <tr class="cells">
      <th scope="row">${name}</th>
      ${cells}
      <td class="row-menu">${more}</td>
    </tr>
    <tr class="notes">
      <td></td>
      <td colspan=${span + 1}>${notes}</td>
    </tr>
    <tr id=${menuId} class="menu" hidden>
      <td></td>
      <td colspan=${span + 1}>
        <div class="line">${rowActions(ctx, path)}${menu}</div>
      </td>
    </tr>
  </tbody>`;
  setMenu(row, false);
  row.addEventListener('keydown', (event) => {
    const isInMenu = (event.target as Element).closest(
      '.menu, .cell-tools, [data-part="menu"]'
    );
    if (event.key !== 'Escape' || !isInMenu || !isMenuOpen(row)) return;
    event.preventDefault();
    setMenu(row, false);
    more.focus();
  });
  return row;
}
