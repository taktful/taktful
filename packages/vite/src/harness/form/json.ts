import { html } from '@taktful/core';
import { changed, type FormContext } from './context.ts';
import {
  fieldParts,
  fieldRow,
  problemsText,
  showText,
  smallButton,
} from './field.ts';
import { markInvalid } from './leaf.ts';
import { jsonText, parseJson, parseView, type Path } from './model.ts';
import { kindOf, misfit, nameOf, type PropertySchema } from './schema.ts';

/** Puts `text` on the clipboard, and says whether it did. */
async function copy(ctx: FormContext, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ctx.say('Copied');
  } catch {
    ctx.say('Not copied: the browser gives this page no clipboard');
  }
}

/**
 * The row of a property with no better control than JSON, or whose value or
 * unfinished text does not fit the one it has: text that parses goes straight
 * in the draft.
 */
export function jsonField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean,
  why: string
): HTMLElement {
  const { draft } = ctx;
  const parts = fieldParts(ctx, path, prop, required);
  const id = ctx.id();
  const whyId = ctx.id();
  const control = html`<textarea
    id=${id}
    class="json"
    rows="6"
    spellcheck="false"
    placeholder="Not set: left out of the data"
    data-part="control"
    aria-describedby=${`${whyId} ${parts.describedBy}`}
  ></textarea>` as HTMLTextAreaElement;
  const now = draft.get(path);
  control.value = draft.pending(path) ?? (now ? jsonText(now.value) : '');
  control.addEventListener('input', () => {
    const parsed = parseJson(control.value);
    if (parsed) draft.set(path, parsed.value);
    else if (control.value.trim() === '') draft.unset(path);
    else draft.setPending(path, control.value);
    ctx.edited(path, 'typing');
  });
  markInvalid(ctx, path, control);

  // Not while typing: the text would go from under the user.
  const back =
    kindOf(prop).kind !== 'json' &&
    smallButton(
      'Show the field',
      `Show the field ${parts.name}`,
      'form',
      () => {
        ctx.rebuild(path, 'control');
        ctx.edited(path, 'view');
      }
    );
  if (back) {
    ctx.onRefresh(path, () => {
      const value = draft.get(path);
      back.disabled =
        draft.pending(path) !== undefined ||
        (value !== undefined && misfit(prop, value.value) !== undefined);
    });
  }
  return fieldRow(
    path,
    parts,
    id,
    html`<div class="as-json">
      <p id=${whyId} class="hint">${why}: edited as JSON. ${back}</p>
      ${control}
    </div>`
  );
}

/**
 * The JSON of an object, or of the whole data (an empty path), in place of
 * its fields. Its edits go in the draft at Apply, and at a manual Update.
 */
export function viewEditor(
  ctx: FormContext,
  path: Path,
  name: string,
  id: string,
  describedBy: string
): HTMLElement {
  const { draft } = ctx;
  const text = html`<textarea
    id=${id}
    class="json"
    rows="12"
    spellcheck="false"
    data-part="view"
    aria-label=${`JSON of ${name}`}
    aria-describedby=${describedBy}
  ></textarea>` as HTMLTextAreaElement;
  text.value = draft.view(path)?.text ?? '';
  text.addEventListener('input', () => {
    draft.editView(path, text.value);
    ctx.edited(path, 'typing');
  });
  const apply = smallButton(
    'Apply',
    `Apply the JSON of ${name}`,
    'apply',
    () => {
      if (!draft.applyView(path)) return;
      draft.closeView(path);
      changed(ctx, path, 'json');
    }
  );
  const cancel = smallButton(
    'Cancel',
    `Cancel the JSON of ${name}`,
    'cancel',
    () => {
      draft.closeView(path);
      ctx.rebuild(path, 'json');
      ctx.edited(path, 'view');
    }
  );
  ctx.onRefresh(path, () => {
    const wrong = 'error' in parseView(path, text.value);
    apply.disabled = wrong;
    const isWrong = wrong || ctx.problemsAt(path).length > 0;
    if (isWrong) text.setAttribute('aria-invalid', 'true');
    else text.removeAttribute('aria-invalid');
  });
  return html`<div class="view">
    ${text}
    <div class="tools">
      ${apply}${cancel}${smallButton('Copy', `Copy the JSON of ${name}`, 'copy', () => void copy(ctx, text.value))}
    </div>
  </div>`;
}

/** Opens the JSON view of an object, or of the whole data. */
export function openView(ctx: FormContext, path: Path): void {
  ctx.draft.openView(path);
  ctx.rebuild(path, 'view');
  ctx.edited(path, 'view');
}

/** The row of an object whose JSON view is open. */
export function viewField(
  ctx: FormContext,
  path: Path,
  prop: PropertySchema,
  required: boolean
): HTMLElement {
  // Only the name and what is wrong: the view is the one editor while open.
  const parts = fieldParts(ctx, path, prop, required);
  const id = ctx.id();
  const name = nameOf(path.at(-1) ?? '', prop);
  const row = fieldRow(
    path,
    parts,
    id,
    viewEditor(ctx, path, name, id, parts.describedBy)
  );
  parts.tools.remove();
  for (const menu of parts.below.querySelectorAll('select')) menu.remove();
  return row;
}

/** The JSON view of the whole data. */
export function rootView(ctx: FormContext): HTMLElement {
  const { draft } = ctx;
  const error = html`<p id=${ctx.id()} class="error" hidden></p>`;
  const problem = html`<p id=${ctx.id()} class="error problem" hidden></p>`;
  ctx.onRefresh([], () => {
    const parsed = parseView([], draft.view([])?.text ?? '');
    showText(error, 'error' in parsed ? parsed.error : undefined);
    showText(problem, problemsText(ctx, []));
  });
  return html`<div>
    ${viewEditor(ctx, [], 'the data', ctx.id(), `${error.id} ${problem.id}`)}${error}${problem}
  </div>`;
}
