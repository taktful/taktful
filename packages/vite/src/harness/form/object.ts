import { html } from '@taktful/core';
import { createDefault, type JsonSchema } from '@taktful/core/check';
import { changed, isDataField, type FormContext } from './context.ts';
import { fieldParts, fieldRow, setsToDefault, smallButton } from './field.ts';
import { jsonField, openView, viewField } from './json.ts';
import { leafField, markInvalid } from './leaf.ts';
import { asObject, cutText } from './marks.ts';
import type { Path } from './model.ts';
import { countText } from './problems.ts';
import {
  kindOf,
  misfit,
  nameOf,
  ordered,
  type ObjectSchema,
  type PropertySchema,
} from './schema.ts';

/** The row of the property at `path`, by its schema and its value. */
export function field(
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
  // value it parsed as fits the field. A number's control keeps its own.
  if (kind === 'json' || wrong || (isPending && kind !== 'number')) {
    return jsonField(ctx, path, prop, required, wrong ?? why);
  }
  return kind === 'object'
    ? objectField(ctx, path, prop, required)
    : leafField(ctx, path, prop, required);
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
  const { draft } = ctx;
  const parts = fieldParts(ctx, path, prop, required);
  const nameId = ctx.id();
  const isSet = draft.has(path);
  if (isSet) {
    parts.tools.prepend(
      smallButton('JSON', `JSON of ${parts.name}`, 'json', () =>
        openView(ctx, path)
      )
    );
  }
  // Focused to go to what is wrong with the object itself.
  const row = html`<fieldset
    class="field object"
    tabindex="-1"
    data-part="object"
    data-key=${String(path.at(-1))}
    aria-labelledby=${nameId}
    aria-describedby=${parts.describedBy}
  >
    <legend class="head">
      <span id=${nameId} class="name">${parts.name}</span
      >${parts.tags}${parts.tools}
    </legend>
    ${parts.below}
    ${
      isSet
        ? objectBody(ctx, path, prop)
        : html`<p class="line">
            not set ${setButton(ctx, path, prop, ctx.id(), parts.describedBy)}
          </p>`
    }
  </fieldset>`;
  markInvalid(ctx, path, row);
  return row;
}

/** An object's fields; from the second level down in a `<details>`. */
function objectBody(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema
): HTMLElement {
  const { draft } = ctx;
  const fields = objectFields(ctx, path, prop);
  if (path.length < 2) return html`<div class="fields">${fields}</div>`;
  const summary = html`<summary data-part="control"></summary>`;
  ctx.onRefresh(path, () => {
    const texts = summaryOf(prop, draft.get(path)?.value);
    const count = draft.isOpen(path) ? 0 : ctx.problemsUnder(path);
    const tag =
      count > 0 && html`<span class="tag wrong">${countText(count)}</span>`;
    summary.replaceChildren(texts, ...(tag ? [' ', tag] : []));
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

/** An object's first texts and numbers, to tell it by while it is closed. */
function summaryOf(prop: PropertySchema, value: unknown): string {
  const object = asObject(value);
  const texts = ordered(prop)
    .filter(([key, sub]) => !sub.hidden && Object.hasOwn(object, key))
    .map(([key]) => object[key])
    .filter((v) => (typeof v === 'string' && v !== '') || typeof v === 'number')
    .slice(0, 3)
    .map((v) => cutText(String(v), 24));
  return texts.join(' · ') || 'Fields';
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
  const more = Object.keys(asObject(ctx.draft.get(path)?.value)).filter(
    (key) => !Object.hasOwn(schema.properties ?? {}, key)
  );
  if (more.length === 0) return rows;
  // The graphic ignores them at the top level; vendor fields silently.
  const unknown =
    ctx.kind === 'data' && path.length === 0
      ? more.filter((key) => !key.startsWith('v_'))
      : [];
  const line = html`<p class="hint more-keys">
    ${more.length} more ${more.length === 1 ? 'key' : 'keys'}:
    ${more.join(', ')}
    ${unknown.length > 0 && html`<span class="tag">unknown, ignored: ${unknown.join(', ')}</span>`}
  </p>`;
  if (path.length === 0) {
    // Focused to go to a problem with one of them: they have no row.
    line.tabIndex = -1;
    line.dataset.part = 'more-keys';
  }
  return [...rows, line];
}
