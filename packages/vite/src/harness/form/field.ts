import { html } from '@taktful/core';
import { allowsNull, type JsonSchema } from '@taktful/core/check';
import { PLACEHOLDER_SIZES, placeholderPath } from '../../dev-paths.ts';
import { fillImagePaths, hasImagePath } from '../image-paths.ts';
import {
  changed,
  filledDefault,
  isDataField,
  rowOfCell,
  type FormContext,
} from './context.ts';
import { asObject, cut, cutText, wasSent } from './marks.ts';
import { isRecord, NOT_DATA, parseView, type Path } from './model.ts';
import { countText, problemText } from './problems.ts';
import {
  asWalk,
  itemsOf,
  kindOf,
  misfit,
  nameOf,
  ordered,
  parseNumber,
  parseText,
  rowsText,
  schemaAt,
  type ObjectSchema,
  type PropertySchema,
} from './schema.ts';

/** A small button; `part` finds it again when its row is built again. */
export function smallButton(
  label: string,
  name: string,
  part: string,
  onClick: () => void
): HTMLButtonElement {
  const el = html`<button
    type="button"
    class="small"
    data-part=${part}
    aria-label=${name}
    title=${name}
  >
    ${label}
  </button>` as HTMLButtonElement;
  el.addEventListener('click', onClick);
  return el;
}

/** An option of a menu. Without html``: a form may have thousands of them. */
export function menuOption(
  value: string,
  label: string,
  disabled = false
): HTMLOptionElement {
  const el = document.createElement('option');
  el.value = value;
  el.textContent = label;
  el.disabled = disabled;
  return el;
}

/**
 * Names a control by its field. A row of a list is named by its place, and so
 * are the cells of a table's row: their controls get their names again when it
 * moves.
 */
export function named<T extends HTMLElement>(
  ctx: FormContext,
  path: Path,
  el: T,
  name: (field: string) => string
): T {
  const show = () => {
    const now = name(controlName(ctx, path));
    el.setAttribute('aria-label', now);
    if (el instanceof HTMLButtonElement) el.title = now;
  };
  const hasPlace =
    typeof path.at(-1) === 'number' || rowOfCell(ctx, path) !== undefined;
  if (hasPlace) ctx.onRefresh(path, show);
  else show();
  return el;
}

/**
 * The field in the name of a control of it: "row 2" for a row of a list,
 * "Club · Name, row 2" for a cell of a table.
 */
export function controlName(ctx: FormContext, path: Path): string {
  const key = path.at(-1);
  if (key === undefined) return 'the data';
  const row = rowOfCell(ctx, path);
  if (row !== undefined) {
    return `${namesTo(ctx, path, row)}, ${controlName(ctx, path.slice(0, row))}`;
  }
  return typeof key === 'number'
    ? `row ${key + 1}`
    : nameOf(key, schemaAt(ctx.schema, path));
}

/** The names of the properties on the way to `path`, from `depth` down. */
const namesTo = (ctx: FormContext, path: Path, depth: number): string =>
  path
    .slice(depth)
    .map((key, i) =>
      nameOf(key, schemaAt(ctx.schema, path.slice(0, depth + i + 1)))
    )
    .join(' · ');

export function showText(el: HTMLElement, text: string | undefined): void {
  el.textContent = text ?? '';
  el.hidden = !text;
}

/** What the graphic will find wrong at `path`, for its row. */
export function problemsText(ctx: FormContext, path: Path): string | undefined {
  const problems = ctx.problemsAt(path);
  const lines = problems.slice(0, 3).map((p) => problemText(p, path));
  const more = problems.length - lines.length;
  return [...lines, ...(more > 0 ? [`${countText(more)} more`] : [])].join(
    '; '
  );
}

/**
 * Whether the form shows what is kept at `path` beside the draft. After an
 * edit of the schema it may not: a field gone, or shown as part of its
 * parent's JSON. Then it is kept, and holds nothing back.
 */
function shown({ draft, schema }: FormContext, path: Path): boolean {
  const isForm = (at: Path) => {
    const prop = schemaAt(schema, at);
    const now = draft.get(at);
    return (
      prop !== undefined &&
      ['object', 'list'].includes(kindOf(prop).kind) &&
      draft.pending(at) === undefined &&
      !(now && misfit(prop, now.value))
    );
  };
  // A list may have fewer rows than when the text was kept.
  const isRow = typeof path.at(-1) === 'number';
  return (
    schemaAt(schema, path) !== undefined &&
    (!isRow || draft.has(path)) &&
    path.slice(1).every((_, i) => isForm(path.slice(0, i + 1)))
  );
}

/** Where, at and below `path`, the draft has not all that is written. */
export function unfinished(ctx: FormContext, path: Path) {
  const { draft } = ctx;
  return {
    pending: draft.pendingUnder(path).filter((at) => shown(ctx, at)),
    edits: draft.editsUnder(path).filter((at) => shown(ctx, at)),
  };
}

/**
 * Why the draft has not all that is written at and below `path`: text that is
 * not a value yet, and JSON views with edits. Each with its field, unless it
 * is the one at `path`.
 */
export function reasonsUnder(ctx: FormContext, path: Path): string[] {
  const { draft } = ctx;
  const line = (at: Path, why: string) => {
    const names = namesTo(ctx, at, path.length);
    const behind = draft.underView(at) ? ', behind the open JSON view' : '';
    return `${names && `${names}: `}${why}${behind}`;
  };
  const { pending, edits } = unfinished(ctx, path);
  return [
    ...pending.map((at) => line(at, pendingWhy(ctx, at))),
    ...edits.map((at) => {
      const parsed = parseView(at, draft.view(at)?.text ?? '');
      return line(
        at,
        'error' in parsed ? parsed.error : 'JSON with edits, not applied'
      );
    }),
  ];
}

/**
 * How much is wrong below `path`: what is unfinished, and what the graphic
 * will find wrong. For what is folded, and to open a row that has something.
 */
export const problemsUnder = (ctx: FormContext, path: Path): number =>
  reasonsUnder(ctx, path).length + ctx.problemsUnder(path);

/** "2 problems", or nothing. */
export const showCount = (el: HTMLElement, count: number): void =>
  showText(el, count > 0 ? countText(count) : undefined);

/**
 * Marks a control whose text is not a value, and a control or a group whose
 * value has problems.
 */
export function markInvalid(
  ctx: FormContext,
  path: Path,
  el: HTMLElement
): void {
  ctx.onRefresh(path, () => {
    const isWrong =
      ctx.draft.pending(path) !== undefined || ctx.problemsAt(path).length > 0;
    if (isWrong) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  });
}

function pendingWhy({ draft, schema }: FormContext, at: Path): string {
  const prop = schemaAt(schema, at) ?? {};
  const now = draft.get(at);
  const isNumber = kindOf(prop).kind === 'number';
  if ((now && misfit(prop, now.value)) || !(isNumber || draft.isPasted(at))) {
    return 'not valid JSON';
  }
  const text = draft.pending(at) ?? '';
  const parsed = draft.isPasted(at)
    ? parseText(prop, text)
    : parseNumber(text, prop.type === 'integer');
  // A number to the number's control, typed in the JSON editor: ".5".
  return parsed && 'error' in parsed ? parsed.error : 'not valid JSON';
}

/**
 * Puts a value in place of the field at `path`, or of the whole data, from a
 * menu. Not over text that is not a value yet: that is left for the user to
 * mend.
 */
function replace(
  ctx: FormContext,
  path: Path,
  value: unknown,
  what: string,
  part: string
): void {
  const key = path.at(-1);
  const name =
    key === undefined
      ? controlName(ctx, path)
      : nameOf(key, schemaAt(ctx.schema, path));
  const reasons =
    key === undefined && !isRecord(value)
      ? [NOT_DATA]
      : reasonsUnder(ctx, path);
  if (reasons.length > 0) {
    ctx.say(`${what} was not put in ${name}: ${reasons.join(', ')}`);
    return;
  }
  // No value to put in: a picture for a list that is not set.
  if (value === undefined) return;
  ctx.undoable(`${what} put in ${name}`, () => {
    ctx.draft.set(path, value);
    changed(ctx, path, part);
  });
}

/**
 * Changes the field at `path` as a whole. It can be undone where that takes
 * more than one value away.
 */
function change(
  ctx: FormContext,
  path: Path,
  message: string,
  act: () => void
): void {
  const now = ctx.draft.get(path)?.value;
  if (typeof now === 'object' && now !== null) ctx.undoable(message, act);
  else act();
}

/**
 * Placeholder pictures for a field that is a GDD image-path or holds some, at
 * any depth: picking a size puts the picture's URL in every image-path of the
 * field. The URL is absolute, so a graphic that checks for an http URL takes
 * it; the dev server draws the picture.
 */
function placeholderMenu(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema
): HTMLElement {
  const isList = kindOf(prop).kind === 'list';
  const menu = html`<select class="placeholder" data-part="placeholder">
    ${menuOption('', isList ? 'Fill all pictures…' : 'Placeholder picture…')}
    ${PLACEHOLDER_SIZES.map(({ width, height, label }) =>
      menuOption(`${width}x${height}`, `${width}×${height} (${label})`)
    )}
  </select>` as HTMLSelectElement;
  menu.addEventListener('change', () => {
    const size = menu.value;
    menu.value = '';
    if (!size) return;
    const [width, height] = size.split('x').map(Number) as [number, number];
    const url = new URL(placeholderPath(width, height), location.origin).href;
    const now = ctx.draft.get(path)?.value;
    const value = fillImagePaths(asWalk(prop), now, url);
    replace(ctx, path, value, 'The picture', 'placeholder');
  });
  return named(ctx, path, menu, (field) =>
    isList
      ? `Fill all pictures of ${field}`
      : `Placeholder picture for ${field}`
  );
}

/** An object's first texts and numbers, to tell it by while it is closed. */
export function textsOf(prop: PropertySchema, value: unknown): string {
  const object = asObject(value);
  return ordered(prop)
    .filter(([key, sub]) => !sub.hidden && Object.hasOwn(object, key))
    .map(([key]) => object[key])
    .filter((v) => (typeof v === 'string' && v !== '') || typeof v === 'number')
    .slice(0, 3)
    .map((v) => cutText(String(v), 24))
    .join(' · ');
}

/**
 * The examples as menu items: a text as it is, where the field holds text;
 * else as JSON on one line (a string with its quotes, so "5" and 5 differ).
 * A list by its number of rows, with its first row where two have as many.
 */
function exampleLabels(prop: PropertySchema, examples: unknown[]): string[] {
  const { kind } = kindOf(prop);
  const items = itemsOf(prop) ?? {};
  const counts = examples.map((e) => (Array.isArray(e) ? e.length : -1));
  return examples.map((example, i) => {
    if (kind === 'list' && Array.isArray(example)) {
      const isAlone = counts.indexOf(example.length, i + 1) < 0;
      const isFirst = counts.indexOf(example.length) === i;
      const first =
        example.length === 0 || (isAlone && isFirst)
          ? ''
          : textsOf(items, example[0]) || cut(example[0], 24);
      return `Example ${i + 1}: ${rowsText(example.length)}${first && ` · ${first}`}`;
    }
    return ['text', 'color', 'select'].includes(kind)
      ? cut(example)
      : cutText(JSON.stringify(example) ?? '');
  });
}

/**
 * The examples of the whole data: "Example 1: " and its first texts and
 * numbers, or its JSON when it has none. When the form's first field is called
 * `title`, that is the example's name, unless another example has the same.
 */
function dataExampleLabels(schema: ObjectSchema, examples: unknown[]) {
  const hasTitle = ordered(schema)[0]?.[0] === 'title';
  const titles = examples.map((e) => (hasTitle ? asObject(e).title : ''));
  return examples.map((example, i) => {
    const title = titles[i];
    const isAlone = titles.filter((t) => t === title).length === 1;
    return typeof title === 'string' && title.trim() !== '' && isAlone
      ? cutText(title)
      : `Example ${i + 1}: ${textsOf(schema, example) || cut(example, 48)}`;
  });
}

/** The menu of the examples in the data's own schema; none without any. */
export function dataExampleMenu(ctx: FormContext): HTMLElement | undefined {
  const { schema } = ctx;
  const examples = Array.isArray(schema.examples) ? schema.examples : [];
  if (examples.length === 0) return undefined;
  const labels = dataExampleLabels(schema, examples);
  return exampleMenu(ctx, [], examples, labels);
}

/** The field's examples (JSON Schema's `examples`), to put in it. */
function exampleMenu(
  ctx: FormContext,
  path: Path,
  examples: unknown[],
  labels: string[]
): HTMLElement {
  const menu = html`<select class="example" data-part="example">
    ${menuOption('', 'Example…')}
    ${labels.map((label, i) => menuOption(String(i), label))}
  </select>` as HTMLSelectElement;
  menu.addEventListener('change', () => {
    const picked = menu.value;
    menu.value = '';
    if (picked === '') return;
    const value = examples[Number(picked)];
    replace(ctx, path, value, 'The example', 'example');
  });
  return named(ctx, path, menu, (field) => `Example for ${field}`);
}

export const setsToDefault = (prop: PropertySchema): boolean =>
  !allowsNull(prop as JsonSchema);

/** What a field can be set to that its control cannot say. */
function moreMenu(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema
): HTMLElement {
  const { kind } = kindOf(prop);
  const menu = html`<select
    class="more"
    data-part="more"
  ></select>` as HTMLSelectElement;
  let shown: string | undefined;
  ctx.onRefresh(path, () => {
    const now = ctx.draft.get(path);
    const items: [value: string, label: string][] = [];
    if (!now && kind === 'text') items.push(['""', 'Set empty']);
    if (!now && kind === 'boolean') items.push(['false', 'Set false']);
    if (!now && ['list', 'multi'].includes(kind)) {
      items.push(['[]', 'Set empty']);
    }
    if (isDataField(ctx, path) && now?.value !== null) {
      items.push([
        'null',
        setsToDefault(prop)
          ? 'Send null (back to default, or cleared)'
          : 'Send null',
      ]);
    }
    const next = JSON.stringify(items);
    if (next === shown) return;
    shown = next;
    menu.hidden = items.length === 0;
    menu.replaceChildren(
      menuOption('', 'More…'),
      ...items.map(([value, label]) => menuOption(value, label))
    );
  });
  menu.addEventListener('change', () => {
    const picked = menu.value;
    menu.value = '';
    if (!picked) return;
    change(ctx, path, `${controlName(ctx, path)} set to null`, () => {
      ctx.draft.set(path, JSON.parse(picked));
      changed(ctx, path);
    });
  });
  return named(ctx, path, menu, (field) => `More for ${field}`);
}

export interface FieldParts {
  /** The name as the row shows it: "Row 3" follows the row's place. */
  title: HTMLElement;
  canUnset: boolean;
  /** Behind the name: the type, "hidden", "required", "not set", "not sent". */
  tags: HTMLElement;
  /** The menu of other values, and ⊘. */
  tools: HTMLElement;
  /** Below the control: menus, the description, what is wrong. */
  below: HTMLElement;
  /** In `below`: what the graphic will find wrong. */
  problem: HTMLElement;
  /** For the control's aria-describedby. */
  describedBy: string;
}

/** What every row has around its control. */
export function fieldParts(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): FieldParts {
  const { draft } = ctx;
  const { kind } = kindOf(prop);
  const top = String(path[0]);
  const isTop = path.length === 1;
  const isRow = typeof path.at(-1) === 'number';
  const isInTable = rowOfCell(ctx, path) !== undefined;
  const title = html`<span></span>`;
  const canUnset = isDataField(ctx, path) || !required;

  // Said only: nothing is filled in, and the graphic checks it.
  const requiredTag =
    isDataField(ctx, path) &&
    required &&
    html`<span id=${ctx.id()} class="tag">required</span>`;
  const unsetTag = html`<span id=${ctx.id()} class="tag" hidden></span>`;
  const mark = html`<span id=${ctx.id()} class="tag mark" hidden></span>`;
  const leftOut = html`<p id=${ctx.id()} class="hint" hidden></p>`;
  const error = html`<p id=${ctx.id()} class="error" hidden></p>`;
  const problem = html`<p id=${ctx.id()} class="error problem" hidden></p>`;
  // The list has its rows' description, once.
  const description =
    prop.description &&
    !isRow &&
    html`<p id=${ctx.id()} class="hint">${prop.description}</p>`;
  const unset =
    canUnset &&
    named(
      ctx,
      path,
      smallButton('⊘', '', 'unset', () => {
        change(ctx, path, `${controlName(ctx, path)} unset`, () => {
          draft.unset(path);
          changed(ctx, path);
        });
      }),
      (field) => `Unset ${field}`
    );

  ctx.onRefresh(path, () => {
    title.textContent = isInTable
      ? controlName(ctx, path)
      : nameOf(path.at(-1) ?? '', prop);
    const now = draft.get(path);
    const state = ctx.state();
    if (unset) unset.disabled = !now && draft.pending(path) === undefined;

    // A text or number shows its default in the empty control.
    const fallback =
      !now && !['text', 'color', 'number', 'object'].includes(kind)
        ? filledDefault(ctx, path)
        : undefined;
    const tag =
      fallback === undefined
        ? 'not set'
        : `not set, default: ${kind === 'list' && Array.isArray(fallback) ? rowsText(fallback.length) : cut(fallback)}`;
    showText(unsetTag, now ? undefined : tag);

    if (isTop) {
      showText(mark, now && state ? ctx.markOf(top, now.value) : undefined);
      showText(
        leftOut,
        !now && ctx.kind === 'data' && state && wasSent(state, top)
          ? 'Left out: the graphic keeps its value. Send null to clear it.'
          : undefined
      );
    }

    const own = draft.pending(path) !== undefined || draft.view(path);
    const reasons = isTop || own ? reasonsUnder(ctx, path) : [];
    showText(
      error,
      reasons.length > 0
        ? `${own ? '' : 'Held back: '}${reasons.join(', ')}`
        : undefined
    );
    showText(problem, problemsText(ctx, path));
  });

  const examples = Array.isArray(prop.examples) ? prop.examples : [];
  return {
    title,
    canUnset,
    tags: html`<span class="tags">
      ${isTop && prop.gddType && html`<span class="hint">${prop.gddType}</span>`}
      ${prop.hidden && html`<span class="tag">hidden</span>`}${requiredTag}
      ${unsetTag}${mark}
    </span>`,
    tools: html`<span class="tools">
      ${moreMenu(ctx, path, prop)}${unset}
    </span>`,
    below: html`<div class="below">
      ${hasImagePath(asWalk(prop)) && placeholderMenu(ctx, path, prop)}
      ${
        examples.length > 0 &&
        exampleMenu(ctx, path, examples, exampleLabels(prop, examples))
      }
      ${description}${leftOut}${error}${problem}
    </div>`,
    problem,
    describedBy: [
      requiredTag,
      unsetTag,
      mark,
      description,
      leftOut,
      error,
      problem,
    ]
      .flatMap((el) => (el ? [el.id] : []))
      .join(' '),
  };
}

/**
 * A row with one control, its name as the control's label. In a table a cell:
 * the column has the name for the eye, and what else a field has is shown
 * while the menu of the table's row is open.
 */
export function fieldRow(
  ctx: FormContext,
  path: Path,
  parts: FieldParts,
  id: string,
  control: HTMLElement
): HTMLElement {
  const row = rowOfCell(ctx, path);
  if (row !== undefined) {
    parts.tags.classList.add('unseen');
    const extra = parts.below.querySelectorAll('select, .hint');
    return html`<td class="field" data-key=${path.slice(row).join('/')}>
      <label for=${id} class="unseen">${parts.title}</label>${parts.tags}
      ${control} ${parts.below}
      <div class="cell-tools">${[...extra]}${parts.tools}</div>
    </td>`;
  }
  return html`<div class="field" data-key=${String(path.at(-1))}>
    <div class="head">
      <label for=${id}>${parts.title}</label>${parts.tags}${parts.tools}
    </div>
    ${control} ${parts.below}
  </div>`;
}

/** A row with controls of its own in it, as a group with its name. */
export function groupRow(
  ctx: FormContext,
  path: Path,
  parts: FieldParts,
  body: HTMLElement
): HTMLElement {
  parts.title.id = ctx.id();
  parts.title.classList.add('name');
  // Focused to go to what is wrong with the object or the list itself.
  const row = html`<fieldset
    class="field object"
    tabindex="-1"
    data-part="group"
    data-key=${String(path.at(-1))}
    aria-labelledby=${parts.title.id}
    aria-describedby=${parts.describedBy}
  >
    <legend class="head">${parts.title}${parts.tags}${parts.tools}</legend>
    ${parts.below} ${body}
  </fieldset>`;
  markInvalid(ctx, path, row);
  return row;
}

/** The line on the keys of an object that its schema does not declare. */
export function moreKeys(
  ctx: FormContext,
  path: Path,
  schema: ObjectSchema
): HTMLElement | undefined {
  const more = Object.keys(asObject(ctx.draft.get(path)?.value)).filter(
    (key) => !Object.hasOwn(schema.properties ?? {}, key)
  );
  if (more.length === 0) return undefined;
  // The graphic ignores them at the top level; vendor fields silently.
  const unknown =
    ctx.kind === 'data' && path.length === 0
      ? more.filter((key) => !key.startsWith('v_'))
      : [];
  // In a table it is not under the object's name.
  const isInTable = rowOfCell(ctx, path) !== undefined;
  const of =
    isInTable && ` in ${nameOf(path.at(-1)!, schemaAt(ctx.schema, path))}`;
  const line = html`<p class="hint more-keys">
    ${more.length} more ${more.length === 1 ? 'key' : 'keys'}${of}:
    ${more.join(', ')}
    ${unknown.length > 0 && html`<span class="tag">unknown, ignored: ${unknown.join(', ')}</span>`}
  </p>`;
  if (path.length === 0) {
    // Focused to go to a problem with one of them: they have no row.
    line.tabIndex = -1;
    line.dataset.part = 'more-keys';
  }
  return line;
}
