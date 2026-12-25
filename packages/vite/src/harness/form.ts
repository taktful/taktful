import { GraphicData, html } from '@taktful/core';
import type { ChangeKind, FormContext } from './form/context.ts';
import { reasonsUnder, showText, unfinished } from './form/field.ts';
import { openView, rootView } from './form/json.ts';
import { markOf, type SentState } from './form/marks.ts';
import {
  Draft,
  isEdited,
  parseView,
  pathKey,
  type FormRecord,
  type Path,
} from './form/model.ts';
import { field, objectFields } from './form/object.ts';
import type { ObjectSchema, PropertySchema } from './form/schema.ts';

export type { ChangeKind } from './form/context.ts';
export type { Sent, SentState } from './form/marks.ts';
export { asRecord, freshRecord, type FormRecord } from './form/model.ts';
export type { ObjectSchema } from './form/schema.ts';

/** What to send. An `error` means nothing: the JSON of the whole is unfinished. */
export type FormData =
  | {
      send: Record<string, unknown>;
      /** Top-level fields with something unfinished, left out of `send`. */
      withheld: { key: string; why: string }[];
    }
  | { error: string };

export interface DataForm {
  element: HTMLElement;
  /** `apply`: first applies the JSON views with edits that parse. */
  read(options: { apply: boolean }): FormData;
  record(): FormRecord;
  /** Shows another record, without calling `onChange`. */
  write(record: FormRecord): void;
  /** Marks the fields again: what `state` gives has changed. */
  refresh(): void;
  /** Shows a message in the form's status line; none clears it. */
  say(message?: string, failed?: boolean): void;
}

/** What a payload that is not sent, or an update without all fields, lacks. */
export const withheldText = (withheld: { key: string; why: string }[]) =>
  withheld.map(({ key, why }) => `${key} (${why})`).join(', ');

let ids = 0;

/** A form for the data of a graphic, or the payload of a custom action. */
export function buildForm(
  schema: ObjectSchema,
  record: FormRecord,
  onChange: (kind: ChangeKind) => void,
  options: { kind: 'data' | 'payload'; state?: () => SentState | undefined }
): DataForm {
  const { kind } = options;
  const draft = new Draft(record);
  const merger = new GraphicData(schema as never);
  const state = () => options.state?.();

  interface Row {
    path: Path;
    prop: PropertySchema;
    required: boolean;
    element: HTMLElement;
  }
  const rows = new Map<string, Row>();
  let refreshers: { path: Path; refresh: () => void }[] = [];
  const isUnder = (at: Path, path: Path) => path.every((k, i) => at[i] === k);

  const ctx: FormContext = {
    draft,
    schema,
    kind,
    state,
    markOf(key, value) {
      const now = state();
      return now && markOf(now, merger, key, value);
    },
    id: () => `field-${++ids}`,
    field(path, prop, required) {
      const element = field(ctx, path, prop, required);
      rows.set(pathKey(path), { path, prop, required, element });
      return element;
    },
    onRefresh(path, refresh) {
      refreshers.push({ path, refresh });
      refresh();
    },
    rebuild(path, part) {
      const focus = focused();
      refreshers = refreshers.filter((r) => !isUnder(r.path, path));
      const row = rows.get(pathKey(path));
      for (const [key, r] of rows) if (isUnder(r.path, path)) rows.delete(key);
      if (path.length === 0) {
        buildBody();
      } else if (row) {
        row.element.replaceWith(ctx.field(path, row.prop, row.required));
      }
      if (focus && isUnder(focus.path, path)) {
        restoreFocus(part ? path : focus.path, part ?? focus.part);
      }
    },
    edited(path, change) {
      refreshPath(path);
      onChange(change);
    },
    say,
  };

  /** The row and the part of it that has the focus. */
  function focused(): { path: Path; part?: string } | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !element.contains(active)) {
      return undefined;
    }
    const at = active.closest('.field');
    const row = [...rows.values()].find((r) => r.element === at);
    return { path: row?.path ?? [], part: active.dataset.part };
  }

  function restoreFocus(path: Path, part?: string) {
    const root = rows.get(pathKey(path))?.element ?? element;
    const parts = [
      ...root.querySelectorAll<HTMLElement & { disabled?: boolean }>(
        '[data-part]'
      ),
    ].filter((el) => !el.disabled && !el.hidden);
    const named = (name?: string) =>
      parts.find((el) => el.dataset.part === name);
    (named(part) ?? named('control') ?? parts[0])?.focus();
  }

  const body = html`<div class="fields"></div>`;
  const held = html`<p class="error held-back" hidden></p>`;
  const note = html`<p class="hint" hidden></p>`;
  const status = html`<p class="status" role="status"></p>`;

  const showForm = viewButton('Form', () => {
    if (isEdited(draft.view([]))) {
      say('The JSON has edits: Apply or Cancel them first');
      return;
    }
    draft.closeView([]);
    ctx.rebuild([]);
    ctx.edited([], 'view');
  });
  const showJson = viewButton('JSON', () => {
    if (!draft.view([])) openView(ctx, []);
  });
  function viewButton(label: string, onClick: () => void) {
    const el = html`<button
      type="button"
      class="small"
      data-part=${label === 'JSON' ? 'json' : 'form'}
    >
      ${label}
    </button>` as HTMLButtonElement;
    el.addEventListener('click', onClick);
    return el;
  }

  function buildBody() {
    const view = draft.view([]);
    showForm.setAttribute('aria-pressed', String(!view));
    showJson.setAttribute('aria-pressed', String(Boolean(view)));
    body.replaceChildren(
      ...(view ? [rootView(ctx)] : objectFields(ctx, [], schema))
    );
  }

  function say(message = '', failed = false) {
    status.textContent = message;
    status.classList.toggle('error', failed);
  }

  function data(): FormData {
    const view = draft.view([]);
    if (view && isEdited(view)) {
      const parsed = parseView([], view.text);
      return {
        error:
          'error' in parsed
            ? parsed.error
            : 'the JSON of the data has edits, not applied',
      };
    }
    const { pending, edits } = unfinished(ctx, []);
    const keys = new Set(
      [...pending, ...edits]
        .filter((at) => at.length > 0)
        .map((at) => String(at[0]))
    );
    return {
      send: Object.fromEntries(
        Object.entries(draft.value).filter(([key]) => !keys.has(key))
      ),
      withheld: [...keys].map((key) => ({
        key,
        why: reasonsUnder(ctx, [key]).join(', '),
      })),
    };
  }

  /** `path`'s top-level field; all of them for an empty path. */
  function refreshPath(path: Path) {
    for (const r of refreshers) {
      if (path.length === 0 || r.path.length === 0 || r.path[0] === path[0]) {
        r.refresh();
      }
    }
    const now = data();
    showText(
      held,
      'error' in now
        ? `Nothing is sent: ${now.error}`
        : now.withheld.length > 0
          ? `Held back: ${withheldText(now.withheld)}`
          : undefined
    );
    showText(note, state()?.note);
  }

  const element = html`<div class="form">
    ${
      kind === 'data' &&
      html`<div class="views" role="group" aria-label="Show the data as">
        ${showForm}${showJson}
      </div>`
    }
    ${body} ${held} ${note} ${status}
  </div>`;
  buildBody();
  refreshPath([]);

  return {
    element,
    read({ apply }) {
      if (apply) {
        const { edits } = unfinished(ctx, []);
        for (const at of edits) {
          // One applied above it took it away.
          if (isEdited(draft.view(at)) && !draft.underView(at)) {
            draft.applyView(at);
          }
        }
        refreshPath([]);
      }
      return data();
    },
    record: () => draft.record(),
    write(next) {
      draft.write(next);
      ctx.rebuild([]);
      refreshPath([]);
    },
    refresh: () => refreshPath([]),
    say,
  };
}
