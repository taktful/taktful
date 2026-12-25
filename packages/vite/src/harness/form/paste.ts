import type { FormContext } from './context.ts';
import type { Path } from './model.ts';
import { newRow, showNewRow } from './rows.ts';
import {
  kindOf,
  misfit,
  parseText,
  rowsText,
  schemaAt,
  type PropertySchema,
} from './schema.ts';
import type { Column } from './table.ts';

/** Cells copied in a spreadsheet, pasted in a table. */

const LINE_END = /\r\n|\r|\n/y;
// A quote in it is doubled. One that is not closed before the end of a cell is
// part of the text.
const QUOTED = /"([^"]*(?:""[^"]*)*)"(?=[\t\r\n]|$)/y;
const PLAIN = /[^\t\r\n]*/y;

/**
 * The rows of cells in a text as spreadsheets copy it: a tab between cells, a
 * line break between rows and maybe after the last, and quotes around a cell
 * with one of those in it.
 */
export function parseCells(text: string): string[][] {
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) at += match[0].length;
    return match;
  };
  const rows: string[][] = [];
  do {
    const row: string[] = [];
    do {
      const quoted = take(QUOTED)?.[1];
      row.push(quoted?.replaceAll('""', '"') ?? take(PLAIN)![0]);
    } while (text[at] === '\t' && ++at);
    rows.push(row);
  } while (take(LINE_END) && at < text.length);
  return rows;
}

/** Whether it is more than the text of one cell, which is pasted as any text. */
const isCells = (text: string): boolean =>
  /[\t\r\n]/.test(text.replace(/(\r\n|\r|\n)$/, ''));

/** Puts a cell's text in the draft, as its column's control would. */
function putText(
  { draft }: FormContext,
  path: Path,
  prop: PropertySchema,
  text: string
): void {
  const now = draft.get(path);
  const isUnset = !now && draft.pending(path) === undefined;
  // Nothing over nothing. A choice may have an empty option.
  if (text === '' && isUnset && kindOf(prop).kind !== 'select') return;
  const parsed = parseText(prop, text);
  if (!parsed) {
    draft.unset(path);
  } else if ('error' in parsed) {
    // Else the text would be shown as JSON, as the value is.
    if (now && misfit(prop, now.value)) draft.unset(path);
    draft.setPending(path, text, true);
  } else {
    draft.set(path, parsed.value);
  }
}

const countOf = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? '' : 's'}`;

/**
 * Fills the cells of the table of the list at `path`, from the focused
 * one to the right and down, and adds the rows that are missing. All of it
 * is one change. What there is no place for is said beside its Undo.
 */
export function pasteCells(
  ctx: FormContext,
  list: Path,
  columns: Column[],
  event: ClipboardEvent
): void {
  const control = (event.target as Element).closest(
    '[data-part="control"], [data-part="picker"]'
  );
  const text = event.clipboardData?.getData('text/plain') ?? '';
  // A text box has JSON, with line breaks of its own.
  if (!control || control.matches('textarea') || !isCells(text)) return;
  const cell = control.closest('.field');
  const first = Number(control.closest<HTMLElement>('.table-row')?.dataset.key);
  const left = columns.findIndex(
    (column) => ctx.element([...list, first, ...column.path]) === cell
  );
  if (left < 0) return;
  event.preventDefault();

  const { draft } = ctx;
  const { maxItems = Infinity } = schemaAt(ctx.schema, list) ?? {};
  const count = draft.rows(list).length;
  const copied = parseCells(text);
  // The empty rows at the end, as of a whole column, are not added.
  const end = copied.findLastIndex((row) => row.some((cell) => cell !== ''));
  const rows = copied.slice(0, Math.max(end + 1, count - first));
  const placed = rows.slice(0, Math.max(maxItems, count) - first);
  const total = Math.max(count, first + placed.length);

  const isNew = (path: Path) => (path[list.length] as number) >= count;
  const targets = placed.flatMap((row, i) =>
    columns.slice(left, left + row.length).map((column, j) => ({
      path: [...list, first + i, ...column.path],
      prop: column.prop,
      text: row[j]!,
    }))
  );
  // A row or an object that is shown as JSON has no cells.
  const cells = targets.filter(
    ({ path }) => isNew(path) || ctx.element(path) !== undefined
  );

  const past =
    rows.reduce((most, row) => Math.max(most, row.length), 0) -
    (columns.length - left);
  const rest = [
    rows.length > placed.length &&
      `${rowsText(rows.length - placed.length)} (the list has at most ${maxItems})`,
    past > 0 && `${countOf(past, 'column')} past the last`,
    targets.length > cells.length &&
      `${countOf(targets.length - cells.length, 'cell')} shown as JSON`,
  ].filter(Boolean);
  const message = [
    `${rowsText(placed.length)} pasted`,
    total > count && `, ${total - count} of them new`,
    rest.length > 0 && `; left out: ${rest.join(', ')}`,
  ];
  ctx.undoable(message.filter(Boolean).join(''), () => {
    for (let i = count; i < total; i++) {
      draft.insertRow(list, i, newRow(ctx, list));
    }
    for (const { path, prop, text } of cells) putText(ctx, path, prop, text);
    // One by one: a row's open menu stays.
    for (const { path } of cells) if (!isNew(path)) ctx.rebuild(path);
    for (let i = count; i < total; i++) showNewRow(ctx, [...list, i]);
    ctx.edited(list, 'structure');
  });
  ctx.focus(cells.at(-1)!.path, 'control');
}
