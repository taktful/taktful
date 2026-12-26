import { html } from '@taktful/core';
import { changed, filledDefault, type FormContext } from './context.ts';
import {
  fieldParts,
  fieldRow,
  markInvalid,
  named,
  type FieldParts,
} from './field.ts';
import { cut } from './marks.ts';
import type { Path } from './model.ts';
import {
  hasAlpha,
  kindOf,
  labelOf,
  parseNumber,
  type PropertySchema,
} from './schema.ts';

interface LeafOptions {
  ctx: FormContext;
  path: Path;
  prop: PropertySchema;
  parts: FieldParts;
  /** The control's id, for its label. */
  id: string;
}

/** The row of a text, number, colour, choice or true/false. */
export function leafField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  const parts = fieldParts(ctx, path, prop, required);
  const id = ctx.id();
  const options = { ctx, path, prop, parts, id };
  const { kind } = kindOf(prop);
  const control =
    kind === 'select'
      ? selectControl(options)
      : kind === 'boolean'
        ? ctx.draft.pending(path) === undefined
          ? booleanControl(options)
          : // A box can't show a text.
            selectControl({
              ...options,
              prop: { ...prop, enum: [true, false] },
            })
        : kind === 'number'
          ? numberControl(options)
          : kind === 'color'
            ? colorControl(options)
            : textControl(options);
  return fieldRow(ctx, path, parts, id, control);
}

/** "not set", or the default the graphic fills in, in an empty control. */
function showUnset(
  { ctx, path }: LeafOptions,
  control: HTMLInputElement | HTMLTextAreaElement
) {
  ctx.onRefresh(path, () => {
    const fallback = ctx.draft.has(path) ? undefined : filledDefault(ctx, path);
    control.placeholder = ctx.draft.has(path)
      ? ''
      : fallback === undefined || fallback === ''
        ? 'not set'
        : `default: ${cut(fallback)}`;
  });
}

function textControl(options: LeafOptions): HTMLElement {
  const { ctx, path, prop, parts, id } = options;
  const { maxLength } = prop;
  const counter =
    maxLength !== undefined &&
    html`<span id=${ctx.id()} class="counter"></span>`;
  const describedBy = `${parts.describedBy}${counter ? ` ${counter.id}` : ''}`;
  const control = (
    prop.gddType?.startsWith('multi-line')
      ? html`<textarea
          id=${id}
          rows="3"
          data-part="control"
          aria-describedby=${describedBy}
        ></textarea>`
      : html`<input
          id=${id}
          type="text"
          data-part="control"
          aria-describedby=${describedBy}
        />`
  ) as HTMLInputElement | HTMLTextAreaElement;
  control.value = String(ctx.draft.get(path)?.value ?? '');
  control.addEventListener('input', () => {
    ctx.draft.set(path, control.value);
    ctx.edited(path, 'typing');
  });
  showUnset(options, control);
  markInvalid(ctx, path, control);
  if (!counter) return control;
  ctx.onRefresh(path, () => {
    // Characters as the graphic counts them, not UTF-16 units.
    const { length } = [...control.value];
    counter.textContent = `${length} / ${maxLength}`;
    counter.classList.toggle('over', length > (maxLength ?? 0));
  });
  return html`<div class="counted">${control}${counter}</div>`;
}

/**
 * A number as text: a number input gives no value for "-" or "1e", so they
 * could not be kept over a reload.
 */
function numberControl(options: LeafOptions): HTMLElement {
  const { ctx, path, prop, parts, id } = options;
  const { draft } = ctx;
  const control = html`<input
    id=${id}
    type="text"
    inputmode="decimal"
    autocomplete="off"
    data-part="control"
    aria-describedby=${parts.describedBy}
  />` as HTMLInputElement;
  const now = draft.get(path);
  control.value = draft.pending(path) ?? (now ? String(now.value) : '');
  control.addEventListener('input', () => {
    // A row can't be unset: the list would have a hole.
    if (control.value.trim() === '' && typeof path.at(-1) !== 'number') {
      draft.unset(path);
    } else {
      const parsed = parseNumber(control.value, prop.type === 'integer');
      if ('error' in parsed) draft.setPending(path, control.value);
      else draft.set(path, parsed.value);
    }
    ctx.edited(path, 'typing');
  });
  showUnset(options, control);
  markInvalid(ctx, path, control);
  return control;
}

function colorControl(options: LeafOptions): HTMLElement {
  const { ctx, path, prop, parts, id } = options;
  const alpha = hasAlpha(prop);
  const text = html`<input
    id=${id}
    type="text"
    spellcheck="false"
    data-part="control"
    aria-describedby=${parts.describedBy}
  />` as HTMLInputElement;
  const picker = named(
    ctx,
    path,
    html`<input type="color" data-part="picker" />` as HTMLInputElement,
    (field) => `Pick ${field}`
  );
  const showPicked = () => {
    if (/^#[0-9a-f]{6}/i.test(text.value)) {
      picker.value = text.value.slice(0, 7);
    }
  };
  const edited = () => {
    ctx.draft.set(path, text.value);
    ctx.edited(path, 'typing');
  };
  text.value = String(ctx.draft.get(path)?.value ?? '');
  showPicked();
  picker.addEventListener('input', () => {
    // The alpha stays as it is written.
    text.value = picker.value + (alpha ? text.value.slice(7, 9) || 'ff' : '');
    edited();
  });
  text.addEventListener('input', () => {
    showPicked();
    edited();
  });
  showUnset(options, text);
  markInvalid(ctx, path, text);
  return html`<div class="color">${picker}${text}</div>`;
}

function booleanControl({ ctx, path, parts, id }: LeafOptions): HTMLElement {
  const box = html`<input
    id=${id}
    type="checkbox"
    data-part="control"
    aria-describedby=${parts.describedBy}
  />` as HTMLInputElement;
  const now = ctx.draft.get(path);
  box.checked = now?.value === true;
  // Neither: the "not set" beside the name describes it.
  box.indeterminate = !now;
  box.addEventListener('change', () => {
    ctx.draft.set(path, box.checked);
    ctx.edited(path, 'structure');
  });
  markInvalid(ctx, path, box);
  return box;
}

const NOT_SET = '— not set —';

/**
 * The options have their index as value: an enum may have '' or a "1". Text
 * that is none of them, from a paste, is an option until another is picked.
 */
function selectControl({
  ctx,
  path,
  prop,
  parts,
  id,
}: LeafOptions): HTMLElement {
  const { draft } = ctx;
  const options = prop.enum ?? [];
  const now = draft.get(path);
  const index = now ? options.indexOf(now.value) : -1;
  const pending = draft.pending(path);
  const select = html`<select
    id=${id}
    data-part="control"
    aria-describedby=${parts.describedBy}
  >
    ${
      (parts.canUnset || !now) &&
      html`<option value="unset" disabled=${!parts.canUnset}>
        ${NOT_SET}
      </option>`
    }
    ${options.map(
      (value, i) =>
        html`<option value=${String(i)}>${labelOf(prop, value)}</option>`
    )}
    ${
      now &&
      index < 0 &&
      html`<option value="other">${`${cut(now.value)} (not allowed)`}</option>`
    }
    ${
      pending !== undefined &&
      html`<option value="pending">${`${cut(pending)} (not allowed)`}</option>`
    }
  </select>` as HTMLSelectElement;
  select.value =
    pending !== undefined
      ? 'pending'
      : now
        ? index < 0
          ? 'other'
          : String(index)
        : 'unset';
  select.addEventListener('change', () => {
    if (select.value === 'pending') return;
    if (select.value === 'unset') draft.unset(path);
    else if (select.value === 'other') draft.set(path, now?.value);
    else draft.set(path, options[Number(select.value)]);
    // The control without the text.
    if (pending !== undefined) changed(ctx, path, 'control');
    else ctx.edited(path, 'structure');
  });
  markInvalid(ctx, path, select);
  return select;
}
