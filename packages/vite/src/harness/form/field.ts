import { html } from '@taktful/core';
import { allowsNull, type JsonSchema } from '@taktful/core/check';
import { PLACEHOLDER_SIZES, placeholderPath } from '../../dev-paths.ts';
import { fillImagePaths, hasImagePath } from '../image-paths.ts';
import {
  changed,
  filledDefault,
  isDataField,
  type FormContext,
} from './context.ts';
import { cut, cutText, wasSent } from './marks.ts';
import { parseView, type Path } from './model.ts';
import { countText, problemText } from './problems.ts';
import {
  asWalk,
  kindOf,
  misfit,
  nameOf,
  parseNumber,
  schemaAt,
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
      kindOf(prop).kind === 'object' &&
      draft.pending(at) === undefined &&
      !(now && misfit(prop, now.value))
    );
  };
  return (
    schemaAt(schema, path) !== undefined &&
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
    const names = at
      .slice(path.length)
      .map((key, i) =>
        nameOf(key, schemaAt(ctx.schema, at.slice(0, path.length + i + 1)))
      );
    const behind = draft.underView(at) ? ', behind the open JSON view' : '';
    return `${names.length > 0 ? `${names.join(' · ')}: ` : ''}${why}${behind}`;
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

function pendingWhy({ draft, schema }: FormContext, at: Path): string {
  const prop = schemaAt(schema, at) ?? {};
  const now = draft.get(at);
  if (kindOf(prop).kind !== 'number' || (now && misfit(prop, now.value))) {
    return 'not valid JSON';
  }
  const parsed = parseNumber(draft.pending(at) ?? '', prop.type === 'integer');
  // A number to the number's control, typed in the JSON editor: ".5".
  return 'error' in parsed ? parsed.error : 'not valid JSON';
}

/**
 * Puts a value in place of the field at `path`, from a menu. Not over text
 * that is not a value yet: that is left for the user to mend.
 */
function replace(
  ctx: FormContext,
  path: Path,
  value: unknown,
  what: string,
  part: string
): void {
  const reasons = reasonsUnder(ctx, path);
  if (reasons.length > 0) {
    const name = nameOf(path.at(-1) ?? '', schemaAt(ctx.schema, path));
    ctx.say(`${what} not put in ${name}: ${reasons.join(', ')}`);
    return;
  }
  // No value to put in: a picture for a list that is not set.
  if (value === undefined) return;
  ctx.draft.set(path, value);
  changed(ctx, path, part);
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
  prop: PropertySchema,
  name: string
): HTMLElement {
  const menu = html`<select
    class="placeholder"
    data-part="placeholder"
    aria-label=${`Placeholder picture for ${name}`}
  >
    <option value="">Placeholder picture…</option>
    ${PLACEHOLDER_SIZES.map(
      ({ width, height, label }) =>
        html`<option value=${`${width}x${height}`}>
          ${width}×${height} (${label})
        </option>`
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
    replace(ctx, path, value, 'The picture was', 'placeholder');
  });
  return menu;
}

/**
 * An example as a menu item: a text as it is, where the field holds text;
 * else as JSON on one line (a string with its quotes, so "5" and 5 differ).
 */
function exampleLabel(prop: PropertySchema, example: unknown): string {
  const asText = ['text', 'color', 'select'].includes(kindOf(prop).kind);
  return asText ? cut(example) : cutText(JSON.stringify(example) ?? '');
}

/** The field's examples (JSON Schema's `examples`), to put in it. */
function exampleMenu(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  name: string,
  examples: unknown[]
): HTMLElement {
  const menu = html`<select
    class="example"
    data-part="example"
    aria-label=${`Example for ${name}`}
  >
    <option value="">Example…</option>
    ${examples.map(
      (example, i) =>
        html`<option value=${String(i)}>${exampleLabel(prop, example)}</option>`
    )}
  </select>` as HTMLSelectElement;
  menu.addEventListener('change', () => {
    const picked = menu.value;
    menu.value = '';
    if (picked === '') return;
    const value = examples[Number(picked)];
    replace(ctx, path, value, 'The example was', 'example');
  });
  return menu;
}

export const setsToDefault = (prop: PropertySchema): boolean =>
  !allowsNull(prop as JsonSchema);

/** What a field can be set to that its control cannot say. */
function moreMenu(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  name: string
): HTMLElement {
  const { kind } = kindOf(prop);
  const menu = html`<select
    class="more"
    data-part="more"
    aria-label=${`More for ${name}`}
  ></select>` as HTMLSelectElement;
  let shown: string | undefined;
  ctx.onRefresh(path, () => {
    const now = ctx.draft.get(path);
    const items: [value: string, label: string][] = [];
    if (!now && kind === 'text') items.push(['""', 'Set empty']);
    if (!now && kind === 'boolean') items.push(['false', 'Set false']);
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
      html`<option value="">More…</option>`,
      ...items.map(
        ([value, label]) => html`<option value=${value}>${label}</option>`
      )
    );
  });
  menu.addEventListener('change', () => {
    const picked = menu.value;
    menu.value = '';
    if (!picked) return;
    ctx.draft.set(path, JSON.parse(picked));
    changed(ctx, path);
  });
  return menu;
}

export interface FieldParts {
  name: string;
  canUnset: boolean;
  /** Behind the name: the type, "hidden", "required", "not set", "not sent". */
  tags: HTMLElement;
  /** The menu of other values, and ⊘. */
  tools: HTMLElement;
  /** Below the control: menus, the description, what is wrong. */
  below: HTMLElement;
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
  const name = nameOf(path.at(-1) ?? '', prop);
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
  const description =
    prop.description &&
    html`<p id=${ctx.id()} class="hint">${prop.description}</p>`;
  const unset =
    canUnset &&
    smallButton('⊘', `Unset ${name}`, 'unset', () => {
      draft.unset(path);
      changed(ctx, path);
    });

  ctx.onRefresh(path, () => {
    const now = draft.get(path);
    const state = ctx.state();
    if (unset) unset.disabled = !now && draft.pending(path) === undefined;

    // A text or number shows its default in the empty control.
    const fallback =
      !now && !['text', 'color', 'number', 'object'].includes(kind)
        ? filledDefault(ctx, path)
        : undefined;
    const tag =
      fallback === undefined ? 'not set' : `not set, default: ${cut(fallback)}`;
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
    name,
    canUnset,
    tags: html`<span class="tags">
      ${isTop && prop.gddType && html`<span class="hint">${prop.gddType}</span>`}
      ${prop.hidden && html`<span class="tag">hidden</span>`}${requiredTag}
      ${unsetTag}${mark}
    </span>`,
    tools: html`<span class="tools">
      ${moreMenu(ctx, path, prop, name)}${unset}
    </span>`,
    below: html`<div class="below">
      ${hasImagePath(asWalk(prop)) && placeholderMenu(ctx, path, prop, name)}
      ${examples.length > 0 && exampleMenu(ctx, path, prop, name, examples)}
      ${description}${leftOut}${error}${problem}
    </div>`,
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

/** A row with one control, its name as the control's label. */
export function fieldRow(
  path: Path,
  parts: FieldParts,
  id: string,
  control: HTMLElement
): HTMLElement {
  return html`<div class="field" data-key=${String(path.at(-1))}>
    <div class="head">
      <label for=${id}>${parts.name}</label>${parts.tags}${parts.tools}
    </div>
    ${control} ${parts.below}
  </div>`;
}
