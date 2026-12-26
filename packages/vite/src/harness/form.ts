import { GraphicData, html } from '@taktful/core';
import {
  changed,
  rowOfCell,
  type ChangeKind,
  type FormContext,
  type FormKind,
  type Layout,
} from './form/context.ts';
import {
  controlName,
  dataExampleMenu,
  reasonsUnder,
  showText,
  smallButton,
  textsOf,
  unfinished,
} from './form/field.ts';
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
import {
  countText,
  problemsOf,
  wholeOf,
  type Problem,
} from './form/problems.ts';
import { openCard } from './form/rows.ts';
import {
  kindOf,
  nameOf,
  schemaAt,
  type ObjectSchema,
  type PropertySchema,
} from './form/schema.ts';
import {
  columnCount,
  fitsTable,
  isInClosedMenu,
  setMenu,
} from './form/table.ts';

export type { ChangeKind, Layout } from './form/context.ts';
export type { Sent, SentState } from './form/marks.ts';
export { asRecord, freshRecord, type FormRecord } from './form/model.ts';
export type { ObjectSchema } from './form/schema.ts';

/** What to send. An `error` means nothing: the JSON of the whole is unfinished. */
export type FormData =
  | {
      send: Record<string, unknown>;
      /** Top-level fields with something unfinished, left out of `send`. */
      withheld: { name: string; why: string }[];
    }
  | { error: string };

/**
 * How the form's data goes to the graphic: in an update at the button, also
 * in updates as it changes, or in a load (non-real time).
 */
export type Sending = 'update' | 'auto' | 'load';

export interface DataForm {
  element: HTMLElement;
  /** `apply`: first applies the JSON views with edits that parse. */
  read(options: { apply: boolean }): FormData;
  /**
   * What Update on change may send now: read() without the fields that have
   * problems. `paused` while the graphic would refuse all of that.
   */
  readAuto():
    { send: Record<string, unknown>; paused: boolean } | { error: string };
  record(): FormRecord;
  /** Shows another record, without calling `onChange`. */
  write(record: FormRecord): void;
  /**
   * Puts `value` in place of all the data, as an example of it does: an edit,
   * which can be undone. `what` names it. Not over something unfinished: then
   * the status line says so, and what.
   */
  load(value: Record<string, unknown>, what: string): void;
  /** Marks the fields again: what `state` gives has changed. */
  refresh(): void;
  /** Shows a message in the form's status line; none clears it. */
  say(message?: string, failed?: boolean): void;
}

/** The lists the user has chosen how to show, by layoutKey(). */
export interface Layouts {
  get(list: string): Layout | undefined;
  set(list: string, layout: Layout): void;
}

/** One for the lists in the same place of each row they are in. */
const layoutKey = (list: Path): string =>
  pathKey(list.map((key) => (typeof key === 'number' ? 0 : key)));

/** What a payload that is not sent, or an update without all fields, lacks. */
export const withheldText = (withheld: { name: string; why: string }[]) =>
  withheld.map(({ name, why }) => `${name} (${why})`).join(', ');

let ids = 0;

/** A form for one of FormKind. */
export function buildForm(
  schema: ObjectSchema,
  record: FormRecord,
  onChange: (kind: ChangeKind) => void,
  options: {
    kind: FormKind;
    /** For a closed card; without it the row's first texts and numbers. */
    rowText?: (value: unknown) => string;
    /** Read several times for each field in a refresh, so it is to be cheap. */
    state?: () => SentState | undefined;
    how?: () => Sending;
    /** Whether Update on change waits, as all it would send would be refused. */
    paused?: () => boolean;
    /** The values without the edits that `record` may have. */
    start?: Record<string, unknown>;
    /** The buttons for the form, shown at its foot. */
    actions?: HTMLElement;
    /** The width the form will have, for when it is not on the page yet. */
    width?: () => number;
    layouts?: Layouts;
  }
): DataForm {
  const { kind } = options;
  const draft = new Draft(record);
  const merger = new GraphicData(schema as never);
  const state = () => options.state?.();
  const how = () => options.how?.() ?? 'update';

  interface Row {
    path: Path;
    prop: PropertySchema;
    required: boolean;
    element: HTMLElement;
  }
  let rows: Row[] = [];
  let refreshers: { path: Path; refresh: () => void }[] = [];
  const isUnder = (at: Path, path: Path) => path.every((k, i) => at[i] === k);
  const rowAt = (path: Path) =>
    rows.find((r) => r.path.length === path.length && isUnder(r.path, path));
  /** The form as it was before the last change that can be undone. */
  let before: { record: FormRecord; focus?: Focus } | undefined;

  const layouts: Layouts = options.layouts ?? new Map();
  /** Whether a list is shown as a table, by layoutKey(). */
  const tables = new Map<string, boolean>();
  // With no height: a list that is shown in another way does not resize it.
  const ruler = html`<div></div>`;
  const width = () => ruler.clientWidth || (options.width?.() ?? 0);
  const byWidth = (list: Path): Layout => {
    const prop = schemaAt(schema, list) ?? {};
    return fitsTable(prop, list, width()) ? 'table' : 'cards';
  };

  let start = options.start ?? record.value;
  let checked: { value: unknown; problems: Problem[] } | undefined;
  /** By the row that shows them. */
  let problems = new Map<string, { row: Path; problems: Problem[] }>();
  const allProblems = () => [...problems.values()].flatMap((p) => p.problems);

  function findProblems() {
    const { value } = draft;
    if (checked?.value !== value) {
      const wasEdited = (path: Path) => draft.wasEdited(path);
      checked = {
        value,
        problems: problemsOf(schema, value, { kind, start, wasEdited }),
      };
    }
    // What the draft has there is not what is written.
    const { pending, edits } = unfinished(ctx, []);
    const stale = [...pending, ...edits];
    problems = new Map();
    for (const problem of checked.problems) {
      const { path } = problem;
      if (stale.some((at) => isUnder(path, at))) continue;
      let row = path;
      while (row.length > 0 && !rowAt(row)) row = row.slice(0, -1);
      const at = problems.get(pathKey(row));
      if (at) at.problems.push(problem);
      else problems.set(pathKey(row), { row, problems: [problem] });
    }
  }

  const ctx: FormContext = {
    draft,
    schema,
    kind,
    rowText: (prop, value) => options.rowText?.(value) ?? textsOf(prop, value),
    state,
    markOf(key, value) {
      const now = state();
      return now && markOf(now, merger, key, value);
    },
    id: () => `field-${++ids}`,
    field(path, prop, required) {
      const own = [...path];
      const element = field(ctx, own, prop, required);
      rows.push({ path: own, prop, required, element });
      return element;
    },
    element: (path) => rowAt(path)?.element,
    isTable(list) {
      const key = layoutKey(list);
      let isTable = tables.get(key);
      if (isTable === undefined) {
        const canBe = columnCount(schemaAt(schema, list) ?? {}) > 0;
        const layout = layouts.get(key) ?? byWidth(list);
        isTable = canBe && layout === 'table';
        tables.set(key, isTable);
      }
      return isTable;
    },
    showAs(list, layout) {
      // Also what it is shown as already: then it stays so at any width.
      layouts.set(layoutKey(list), layout);
      relayout();
    },
    onRefresh(path, refresh) {
      refreshers.push({ path, refresh });
      refresh();
    },
    rebuild(field, part) {
      const focus = focused();
      // An object in a table's row has its cells there, or one for its JSON.
      const row = rowOfCell(ctx, field);
      const isObject = kindOf(schemaAt(schema, field) ?? {}).kind === 'object';
      const path = row !== undefined && isObject ? field.slice(0, row) : field;
      build(path);
      if (focus && isUnder(focus.path, path)) {
        restoreFocus(part ? field : focus.path, part ?? focus.part);
      }
    },
    renumber(path, to) {
      const depth = path.length;
      const next = ({ path: at }: { path: Path }) => {
        const index = at[depth];
        return typeof index === 'number' && isUnder(at, path)
          ? to(index)
          : index;
      };
      const isLeft = (r: { path: Path }) =>
        r.path.length <= depth || next(r) !== undefined;
      rows = rows.filter(isLeft);
      refreshers = refreshers.filter(isLeft);
      // What was built for a row reads its path from the one array.
      const paths = new Set([...rows, ...refreshers].map((r) => r.path));
      const moves = [...paths]
        .filter((at) => at.length > depth)
        .map((at) => [at, next({ path: at })] as const);
      for (const [at, index] of moves) {
        (at as (string | number)[])[depth] = index!;
      }
    },
    focus: restoreFocus,
    undoable(message, act) {
      const now = { record: draft.record(), focus: focused() };
      say();
      act();
      before = now;
      undoLine.replaceChildren(
        `${message}. `,
        smallButton('Undo', 'Undo', 'undo', undo)
      );
    },
    edited(path, change) {
      if (change !== 'view') {
        endUndo();
        // Also when the value is the same again: it is the user's now.
        checked = undefined;
      }
      refreshPath(path);
      onChange(change);
    },
    problemsAt: (path) => problems.get(pathKey(path))?.problems ?? [],
    problemsUnder: (path) =>
      [...problems.values()]
        .filter(({ row }) => row.length > path.length && isUnder(row, path))
        .reduce((count, p) => count + p.problems.length, 0),
    say,
  };

  /** Builds the row at `path` again. */
  function build(path: Path) {
    refreshers = refreshers.filter((r) => !isUnder(r.path, path));
    const row = rowAt(path);
    rows = rows.filter((r) => !isUnder(r.path, path));
    // Those of the draft before; edited() finds the new ones.
    problems = new Map();
    if (path.length === 0) {
      buildBody();
    } else if (row) {
      row.element.replaceWith(ctx.field(path, row.prop, row.required));
    }
  }

  /** Builds the lists again that are to be a table now, or cards. */
  function relayout() {
    const shown = new Map(tables);
    tables.clear();
    const isOther = (list: Path) => {
      const was = shown.get(layoutKey(list));
      return was !== undefined && was !== ctx.isTable(list);
    };
    const lists = rows
      .filter(({ path, prop }) => kindOf(prop).kind === 'list' && isOther(path))
      .map(({ path }) => path);
    if (lists.length === 0) return;
    const focus = focused();
    for (const path of lists) build(path);
    refreshPath([]);
    if (!focus || !lists.some((list) => isUnder(focus.path, list))) return;
    reveal(rowAt(focus.path)?.element);
    restoreFocus(focus.path, focus.part);
  }

  /** Opens all that is folded around a row. */
  function reveal(row?: HTMLElement) {
    for (let at = row; at && at !== element; at = at.parentElement!) {
      if (at instanceof HTMLDetailsElement) at.open = true;
      else if (at.matches('.card')) openCard(at);
    }
  }

  interface Focus {
    path: Path;
    part?: string;
  }

  /** The row and the part of it that has the focus; none at the form's foot. */
  function focused(): Focus | undefined {
    const active = document.activeElement;
    if (
      !(active instanceof HTMLElement) ||
      !element.contains(active) ||
      foot.contains(active)
    ) {
      return undefined;
    }
    const at = active.closest('.field');
    const row = rows.find((r) => r.element === at);
    return { path: [...(row?.path ?? [])], part: active.dataset.part };
  }

  function restoreFocus(path: Path, part?: string) {
    // An object in a table's row may have no more than its cells.
    const inside = path.length > 0 && rows.find((r) => isUnder(r.path, path));
    const root = (rowAt(path) || inside || { element }).element;
    if (part !== undefined && root.dataset.part === part) {
      root.focus();
      return;
    }
    const enabled = [
      ...root.querySelectorAll<HTMLElement & { disabled?: boolean }>(
        '[data-part]'
      ),
    ].filter((el) => !el.disabled);
    const isOwn = (el: HTMLElement) => el.closest('.field') === root;
    const inMenu = enabled.find(
      (el) =>
        el.dataset.part === part &&
        isOwn(el) &&
        !el.hidden &&
        isInClosedMenu(el)
    );
    if (inMenu) setMenu(inMenu.closest('.table-row')!, true);
    const parts = enabled.filter(
      (el) => !el.closest('[hidden]') && !isInClosedMenu(el)
    );
    const own = parts.filter(isOwn);
    const named = (name?: string) =>
      [...own, ...parts].find((el) => el.dataset.part === name);
    (named(part) ?? named('control') ?? parts[0])?.focus();
  }

  /** Puts the form back as it was before the last change. */
  function undo() {
    if (!before) return;
    const { record: last, focus } = before;
    endUndo();
    draft.write(last);
    checked = undefined;
    ctx.rebuild([]);
    refreshPath([]);
    restoreFocus(focus?.path ?? [], focus?.part);
    say('Undone');
    onChange('structure');
  }

  function endUndo() {
    before = undefined;
    undoLine.replaceChildren();
  }

  const body = html`<div class="fields"></div>`;
  const held = html`<p class="error held-back" hidden></p>`;
  const count = html`<button type="button" class="small"></button>`;
  count.addEventListener('click', showFirstProblem);
  const effect = html`<span></span>`;
  const counted = html`<p class="error counted-problems" hidden>
    ${count} ${effect}
  </p>`;
  const whole = html`<p class="error whole" hidden></p>`;
  const note = html`<p class="hint" hidden></p>`;
  // Two parts: an update's answer does not take the offer to undo away.
  const undoLine = html`<span></span>`;
  const message = html`<span></span>`;
  const status = html`<p class="status" role="status"></p>`;
  status.append(undoLine, message);
  const foot = html`<div class=${options.actions ? 'foot sticky' : 'foot'}>
    ${held}${counted}${whole}${note}${status}${options.actions}
  </div>`;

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
  const examples = kind === 'data' ? dataExampleMenu(ctx) : undefined;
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
    // As a field's menus: the JSON is the one editor while it is open.
    if (examples) examples.hidden = Boolean(view);
    body.replaceChildren(
      ...(view ? [rootView(ctx)] : objectFields(ctx, [], schema))
    );
  }

  function say(text = '', failed = false) {
    message.textContent = text;
    message.classList.toggle('error', failed);
  }

  /** A top-level field as the form names it. */
  const fieldName = (key: string) => nameOf(key, schemaAt(schema, [key]));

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
        name: fieldName(key),
        why: reasonsUnder(ctx, [key]).join(', '),
      })),
    };
  }

  /** Applies the JSON views with edits that parse, the outer ones of them. */
  function applyViews() {
    const paths = unfinished(ctx, []).edits.filter(
      (at) =>
        !draft.underView(at) &&
        !('error' in parseView(at, draft.view(at)?.text ?? ''))
    );
    if (paths.length === 0) return;
    const names = paths.map((at) => controlName(ctx, at)).join(', ');
    ctx.undoable(`The JSON of ${names} applied`, () => {
      for (const at of paths) draft.applyView(at);
    });
  }

  /** Goes to the first problem, as the page has them. */
  function showFirstProblem() {
    const first = [...element.querySelectorAll('.field')].flatMap((el) => {
      const row = rows.find((r) => r.element === el);
      return row && problems.has(pathKey(row.path)) ? [row] : [];
    })[0];
    if (!first) {
      // A key the schema does not declare.
      restoreFocus([], draft.view([]) ? 'view' : 'more-keys');
      return;
    }
    reveal(first.element);
    // An object's own are the group's, not those of its first field.
    restoreFocus(
      first.path,
      draft.view(first.path)
        ? 'view'
        : (first.element.dataset.part ?? 'control')
    );
  }

  function readAuto(): ReturnType<DataForm['readAuto']> {
    const now = data();
    if ('error' in now) return now;
    const wrong = new Set(allProblems().map(({ path }) => String(path[0])));
    const send = Object.fromEntries(
      Object.entries(now.send).filter(([key]) => !wrong.has(key))
    );
    return { send, paused: predicted(send).refused };
  }

  /** Whether the graphic will refuse all of `send`. */
  const predicted = (send: Record<string, unknown>) =>
    wholeOf(schema, send, {
      kind,
      mode: how() === 'load' ? 'non-realtime' : 'realtime',
      held: state()?.held,
      data: state()?.data,
    });

  function effectOf(problems: Problem[]): string | undefined {
    if (kind === 'payload') return 'The graphic will refuse it';
    // It may take one that is not as OGraf has it; Apply checks the shape.
    if (kind === 'schedule') return undefined;
    const keys = [...new Set(problems.map(({ path }) => String(path[0])))];
    const names = (of: string[]) => of.map(fieldName).join(', ');
    if (how() === 'auto') {
      return `Held back from Update on change: ${names(keys)}`;
    }
    // Of a key it does not know it has none, and its tag says so.
    const known = keys.filter((key) =>
      Object.hasOwn(schema.properties ?? {}, key)
    );
    if (known.length === 0) return undefined;
    return how() === 'load'
      ? `The graphic will load without ${names(known)}`
      : `The graphic will keep its last good ${names(known)}`;
  }

  function wholeText(now: FormData): string | undefined {
    if ('error' in now) return undefined;
    const isSent =
      kind === 'payload'
        ? now.withheld.length === 0
        : Object.keys(now.send).length > 0;
    const { refused, message } = predicted(now.send);
    if (!isSent || !refused) return undefined;
    if (kind === 'payload') return `The graphic will refuse it: ${message}`;
    const sending = how();
    return {
      update: `The graphic will refuse all of it: ${message}`,
      auto: `Update on change is paused: the graphic would refuse all of it: ${message}`,
      load: `The graphic will refuse all of it and load its defaults: ${message}`,
    }[sending === 'auto' && !options.paused?.() ? 'update' : sending];
  }

  /** `path`'s top-level field; all of them for an empty path. */
  function refreshPath(path: Path) {
    findProblems();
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
    const found = allProblems();
    counted.hidden = found.length === 0;
    count.textContent = countText(found.length);
    effect.textContent = effectOf(found) ?? '';
    showText(whole, wholeText(now));
    showText(note, state()?.note);
  }

  const element = html`<div class="form">
    ${
      kind === 'data' &&
      html`<div class="views">
        <div class="line" role="group" aria-label="Show the data as">
          ${showForm}${showJson}
        </div>
        ${examples}
      </div>`
    }
    ${ruler}${body} ${foot}
  </div>`;
  buildBody();
  refreshPath([]);
  let wasOnPage = false;
  const observer = new ResizeObserver(() => {
    if (element.isConnected) {
      wasOnPage = true;
      if (width() > 0) relayout();
    } else if (wasOnPage) {
      // Another form has taken its place.
      observer.disconnect();
    }
  });
  observer.observe(ruler);

  return {
    element,
    read({ apply }) {
      if (apply) {
        applyViews();
        refreshPath([]);
      }
      return data();
    },
    readAuto,
    record: () => draft.record(),
    load(value, what) {
      const reasons = reasonsUnder(ctx, []);
      if (reasons.length > 0) {
        say(`${what} was not put in the form: ${reasons.join(', ')}`, true);
      } else {
        ctx.undoable(`${what} put in the form`, () => {
          const isJson = draft.view([]) !== undefined;
          draft.set([], value);
          // Its JSON where the form shows JSON.
          if (isJson) draft.openView([]);
          changed(ctx, []);
        });
      }
      // What asked for it may be far from the form.
      status.scrollIntoView({ block: 'nearest' });
    },
    write(next) {
      endUndo();
      draft.write(next);
      start = next.value;
      checked = undefined;
      ctx.rebuild([]);
      refreshPath([]);
    },
    refresh: () => refreshPath([]),
    say,
  };
}
