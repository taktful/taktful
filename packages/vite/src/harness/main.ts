import { html } from '@taktful/core';
import { createDefault } from '@taktful/core/check';
import { toManifest, type GraphicDescriptor } from '@taktful/schema';
import graphics from 'virtual:taktful/graphics';
import {
  PROBLEMS_EVENT,
  PROBLEMS_PATH,
  type ProblemsEvent,
  type ProblemsSnapshot,
} from '../dev-paths.ts';
import {
  mountGraphic,
  type Mounted,
  type RenderType,
  type ShadowMode,
} from '../renderer.ts';
import { outputName } from '../output-name.ts';
import { callElement, succeeded, type CallOutcome } from './call.ts';
import { Results } from './checked.ts';
import {
  asRecord,
  buildForm,
  freshRecord,
  withheldText,
  type ChangeKind,
  type DataForm,
  type ObjectSchema,
} from './form.ts';
import { jsonEqual } from './form/model.ts';
import { notListedBox } from './not-listed.ts';
import { panelHandle } from './panel-width.ts';
import { graphicPicker } from './picker.ts';
import {
  entryText,
  scheduleSchema,
  storedSchedule,
  unwrapSchedule,
  wrapSchedule,
} from './schedule.ts';
import { Sends } from './sent.ts';
import {
  isFormInMemoryOnly,
  layoutsOf,
  store,
  storeForm,
  stored,
} from './store.ts';
import './harness.css';

/**
 * The page `vite dev` serves at `/`: a renderer for the graphics of the
 * project with controls for every OGraf call. Settings live in the URL so a
 * reload, which Vite does on every edit, comes back to the same place; the
 * data, the form's edits and whether the graphic was on air live in
 * sessionStorage (store.ts).
 * After a reload Vite makes for an edit, or a change of renderer settings,
 * the graphic is put back on air with `skipAnimation`; opened any other way
 * (a page load or reload of one's own, picked in the menu, Reload) it loads
 * off air, so a Play takes it as on a fresh page. Put back on air, a Play
 * goes to the next step, which past the last one takes it out, as OGraf has
 * it (issue 1, item 113).
 */

const resolutions = ['1920x1080', '1280x720', '3840x2160'] as const;
const backgrounds = ['checker', 'grey', 'black', 'white'] as const;

const url = new URL(location.href);
const setting = <T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T
): T => {
  const value = url.searchParams.get(key) as T | null;
  return value && allowed.includes(value) ? value : fallback;
};

type Entry = (typeof graphics)[number];
const entryOf = (id: string) => graphics.find((g) => g.id === id);

const asked = url.searchParams.get('graphic');
/**
 * The graphic the URL asks for, when the project has others but not it: the
 * first is shown instead. The URL keeps asking for it until another is picked,
 * so once it is mended (a manifest that broke, say) a reload comes back to it.
 */
let missing = asked && graphics.length > 0 && !entryOf(asked) ? asked : null;

const settings = {
  graphic: (missing ? null : asked) || graphics[0]?.id || '',
  renderType: setting<RenderType>(
    'render',
    ['realtime', 'non-realtime'],
    'realtime'
  ),
  shadow: setting<ShadowMode>('shadow', ['none', 'open', 'closed'], 'none'),
  resolution: setting('resolution', resolutions, '1920x1080'),
  background: setting('background', backgrounds, 'checker'),
  guide: url.searchParams.get('guide') !== '0',
  skipAnimation: url.searchParams.get('skip') === '1',
  /** Update on change, in real time. */
  auto: url.searchParams.get('auto') === '1',
};

function saveSettings() {
  const params = new URLSearchParams({
    graphic: missing ?? settings.graphic,
    render: settings.renderType,
    shadow: settings.shadow,
    resolution: settings.resolution,
    background: settings.background,
    guide: settings.guide ? '1' : '0',
    skip: settings.skipAnimation ? '1' : '0',
    auto: settings.auto ? '1' : '0',
  });
  history.replaceState(null, '', `?${params}`);
}

/**
 * Set just before Vite reloads the page for an edit, and taken at start: only
 * that reload puts the graphic back on air.
 */
const EDIT_RELOAD_KEY = 'taktful:edit-reload';
function takeEditReload(): boolean {
  try {
    const set = sessionStorage.getItem(EDIT_RELOAD_KEY) !== null;
    sessionStorage.removeItem(EDIT_RELOAD_KEY);
    return set;
  } catch {
    return false;
  }
}
const editReload = takeEditReload();
import.meta.hot?.on('vite:beforeFullReload', ({ path }: { path?: string }) => {
  // Vite reloads for an HTML file only when it is this page, at the root.
  if (path?.endsWith('.html') && path !== '/index.html') return;
  try {
    sessionStorage.setItem(EDIT_RELOAD_KEY, '1');
  } catch {
    // Storage blocked: the graphic loads off air.
  }
});

// ------------------------------------------------------------------ layout

const canvas = html`<div class="canvas"></div>`;
const guide = html`<div class="guide">
  <div class="action-safe"><span>action safe 3.5%</span></div>
  <div class="graphics-safe"><span>graphics safe 5%</span></div>
</div>`;
const screen = html`<div class="screen">${canvas}${guide}</div>`;
const viewport = html`<main class="viewport">${screen}</main>`;
/** What the panel shows of the graphic picked, below the picker. */
const controls = html`<div></div>`;
const panel = html`<aside class="panel" id="panel">${controls}</aside>`;
const log = html`<ol class="log"></ol>`;
document.body.append(
  html`<div class="harness">${viewport}${panelHandle(panel)}${panel}</div>`
);
/** The width between the panel's paddings. */
const panelInner = () => panel.clientWidth - 32;

function fitScreen() {
  const [w, h] = settings.resolution.split('x').map(Number) as [number, number];
  for (const el of [canvas, guide, screen]) {
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
  }
  const pad = 32;
  const scale = Math.min(
    (viewport.clientWidth - pad) / w,
    (viewport.clientHeight - pad) / h
  );
  screen.style.transform = `translate(-50%, -50%) scale(${scale})`;
  screen.dataset.background = settings.background;
  guide.hidden = !settings.guide;
}
new ResizeObserver(fitScreen).observe(viewport);

// ---------------------------------------------------------------- problems

/**
 * What the dev server found in each graphic, at start and after each edit.
 * Shown above the controls of the graphic.
 */
const results = new Results();
/** What the build would refuse. */
const refusedBox = html`<section class="problems" hidden></section>`;
const warningsBox = html`<section class="warnings" hidden></section>`;
const problemsBox = html`<div>${refusedBox}${warningsBox}</div>`;

function fillBox(box: HTMLElement, title: string, messages: string[]) {
  box.hidden = messages.length === 0;
  box.replaceChildren(
    html`<h2>${title}</h2>`,
    html`<ul>
      ${messages.map((message) => html`<li>${message}</li>`)}
    </ul>`
  );
}

/** Problems, warnings or a name have changed. */
function showProblems() {
  picker.refresh();
  const { problems, warnings } = results.of(settings.graphic);
  fillBox(refusedBox, 'Would not build', problems);
  fillBox(warningsBox, 'Warnings', warnings);
}

void fetch(PROBLEMS_PATH)
  .then((response) => response.json() as Promise<ProblemsSnapshot>)
  .then((all) => {
    results.snapshot(all);
    showProblems();
  })
  .catch(() => {
    // Served by the plugin's dev server only.
  });
import.meta.hot?.on(PROBLEMS_EVENT, (event: ProblemsEvent) => {
  if (!results.event(event)) return;
  const entry = entryOf(event.id);
  if (entry) entry.name = event.name;
  showProblems();
});

// --------------------------------------------------------------- the graphic

interface Loaded extends Mounted {
  id: string;
  descriptor: GraphicDescriptor;
}

/** The graphic in the canvas, once its `load()` has resolved. */
let mounted: Loaded | undefined;
/** Whether it takes calls: loaded, back where it was, and not being replaced. */
let ready = false;
/** The graphic calls go to: the one check every way to call it goes through. */
const readyGraphic = () => (ready ? mounted : undefined);

/** The data form, with the graphic it is for. */
interface Form {
  entry: Entry;
  schema: ObjectSchema;
  data: DataForm;
  /** What the graphic mounted holds. */
  sends: Sends;
  /** The values last sent; before that those the form was built with. */
  seen: Record<string, unknown>;
  /**
   * Update on change waits: the graphic would refuse all it would send. The
   * answer to an update may let it go on.
   */
  paused: boolean;
  /** Reset to the defaults and not edited since: a page reload drops it. */
  reset: boolean;
}
let form: Form | undefined;

/**
 * Counts the times the graphic has begun to be replaced: a graphic picked, a
 * renderer setting changed, a reload. What is asynchronous keeps the number
 * it started with, and stops when the number has moved on.
 */
let generation = 0;
function begin(): number {
  ready = false;
  enableActions();
  stopPlayback();
  clearTimeout(sendTimer);
  if (form) form.paused = false;
  // A seek the graphic before never answers does not hold up this one's.
  seeking = Promise.resolve();
  return ++generation;
}

/**
 * The controls that call the graphic (play, stop, update, custom actions, the
 * slider) are enabled only while it is ready, so a click before the mount or
 * during a reload waits instead of being dropped.
 */
function enableActions() {
  for (const el of panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
    '[data-needs-graphic]'
  )) {
    el.disabled = !ready;
  }
}

function asJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    // A cycle or a BigInt, from an element not built on taktful.
    return String(value);
  }
}

function outcomeText(outcome: CallOutcome): string {
  if (outcome.done) return asJson(outcome.result);
  if (outcome.kind === 'missing') return 'not implemented';
  if (outcome.kind === 'not-mounted') return 'not mounted';
  return `threw ${String(outcome.error)}`;
}

function addToLog(entry: HTMLElement) {
  log.prepend(entry);
  while (log.children.length > 50) log.lastElementChild?.remove();
}

/** The log's page errors: what tells each from another, and how often it came. */
const pageErrors = new WeakMap<Element, { key: string; times: number }>();

/**
 * Logs an error nothing caught, of the graphic or of the harness itself: the
 * page can't tell which. One that comes again, with the same text from the
 * same place (`from`), is counted in its entry, moved to the top, so a graphic
 * that throws in every frame doesn't push the calls out of the log. The
 * browser has each in the console, with its stack.
 */
function logPageError(text: string, from: string) {
  const key = JSON.stringify([text, from]);
  const last = [...log.children].find((el) => pageErrors.get(el)?.key === key);
  const entry = (last ??
    html`<li class="failed">
      <code>page error</code>
      <span class="result">${text}</span>
      <span class="ms"></span>
    </li>`) as HTMLElement;
  const times = (pageErrors.get(entry)?.times ?? 0) + 1;
  pageErrors.set(entry, { key, times });
  if (times > 1) entry.querySelector('.ms')!.textContent = `${times} times`;
  if (entry !== log.firstElementChild) addToLog(entry);
}
/** What was thrown: anything, though most often an Error. */
const thrownText = (thrown: unknown) =>
  typeof thrown === 'object' && thrown !== null && !(thrown instanceof Error)
    ? asJson(thrown)
    : String(thrown);
const stackOf = (thrown: unknown) => {
  const stack = (thrown as { stack?: unknown } | null | undefined)?.stack;
  return typeof stack === 'string' ? stack : '';
};
/** An `error` event with no error in it, sent by an element and bubbling. */
const eventText = ({ target }: Event) => {
  if (!(target instanceof Element)) return 'an error event';
  const src = target.getAttribute('src');
  const attribute = src === null ? '' : ` src="${src}"`;
  return `an error event from <${target.localName}${attribute}>`;
};
// Here, before any graphic's module is imported.
addEventListener('error', (event) => {
  // Not all of it on a plain Event.
  const { error, message, filename, lineno, colno }: Partial<ErrorEvent> =
    event;
  logPageError(
    // A script of another origin gives the message only.
    error == null ? message || eventText(event) : thrownText(error),
    stackOf(error) || [filename, lineno, colno].join(':')
  );
});
addEventListener('unhandledrejection', ({ reason }) =>
  logPageError(thrownText(reason), stackOf(reason))
);

function logCall(
  method: string,
  params: unknown,
  outcome: CallOutcome,
  ms: number
) {
  addToLog(
    html`<li class=${succeeded(outcome) ? '' : 'failed'}>
      <code>${method}(${asJson(params)})</code>
      <span class="result">${outcomeText(outcome)}</span>
      <span class="ms">${Math.round(ms)} ms</span>
    </li>`
  );
  if (!outcome.done && outcome.kind === 'threw') console.error(outcome.error);
}

const notMounted = (message = 'No graphic is mounted'): CallOutcome => ({
  done: false,
  kind: 'not-mounted',
  error: new Error(message),
});

/** Calls `target` and logs it, ready or not: mount() calls it before it is. */
async function invoke(
  target: Loaded,
  method: string,
  params?: unknown
): Promise<CallOutcome> {
  const start = performance.now();
  const outcome = await callElement(target.element, method, params);
  // The log is one for all graphics: an answer from one that has been left
  // says whose it is.
  const name = target === mounted ? method : `${target.id}: ${method}`;
  logCall(name, params, outcome, performance.now() - start);
  return outcome;
}

/** Calls the graphic when it is ready. Never rejects. */
async function call(method: string, params?: unknown): Promise<CallOutcome> {
  const target = readyGraphic();
  if (target) return invoke(target, method, params);
  const outcome = notMounted();
  logCall(method, params, outcome, 0);
  return outcome;
}

async function play(params: Record<string, unknown> = {}) {
  const target = readyGraphic();
  const outcome = await call('playAction', {
    ...params,
    skipAnimation: settings.skipAnimation || undefined,
  });
  // Left or mounted again while it played: what is on air now is not this.
  if (!target || target !== mounted) return;
  if (!outcome.done || !succeeded(outcome)) return;
  const result = outcome.result as { currentStep?: number } | null | undefined;
  if (result && target.descriptor.stepCount !== 0) {
    store(target.id, {
      onAir: result.currentStep !== undefined,
      step: result.currentStep,
    });
  }
}

async function stop() {
  const target = readyGraphic();
  const outcome = await call('stopAction', {
    skipAnimation: settings.skipAnimation || undefined,
  });
  if (target && target === mounted && succeeded(outcome)) {
    store(target.id, { onAir: false, step: undefined });
  }
}

// ------------------------------------------------------------------ the data

const defaultsOf = (schema: ObjectSchema) =>
  createDefault(schema as never) as Record<string, unknown>;

/** What a form shows without a record of its own. */
const baseline = (id: string, schema: ObjectSchema) => ({
  ...defaultsOf(schema),
  ...stored(id).data,
});

const DEBOUNCE_MS = 200;
let sendTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Keeps the form for the next time it is built, while it is not the baseline:
 * then an edit of the manifest's defaults shows.
 */
function saveForm() {
  clearTimeout(saveTimer);
  if (!form) return;
  const { entry, schema, data, reset } = form;
  const record = data.record();
  const { value, pending, views, open, closed } = record;
  const isBaseline =
    [pending, views, open, closed].every(
      (beside) => Object.keys(beside).length === 0
    ) && jsonEqual(value, baseline(entry.id, schema));
  storeForm(entry.id, isBaseline ? undefined : record, { forReload: !reset });
}
addEventListener('pagehide', saveForm);

/**
 * The graphic whose form was edited with Update on change while it took no
 * calls: once it does, it is sent the data as it is then.
 */
let waiting: string | undefined;

function formChanged(kind: ChangeKind) {
  if (!form) return;
  if (kind !== 'view') form.reset = false;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveForm, DEBOUNCE_MS);
  sendOnChange(kind);
}

/** Update on change: text once the typing rests, anything else at once. */
function sendOnChange(kind: ChangeKind) {
  if (!settings.auto || settings.renderType !== 'realtime') return;
  clearTimeout(sendTimer);
  if (!form) return;
  form.paused = false;
  if (!ready) {
    if (hasNews(form)) waiting = form.entry.id;
  } else if (kind === 'structure') {
    sendNews();
  } else {
    sendTimer = setTimeout(sendNews, DEBOUNCE_MS);
  }
}

/**
 * Not for an open view, a field unset, or text that is not a value yet or has
 * problems. Nor what the graphic would refuse all of: that waits for the next
 * answer or edit.
 */
function sendNews() {
  if (!form) return;
  const isNew = hasNews(form);
  const now = form.data.readAuto();
  form.paused = isNew && 'paused' in now && now.paused;
  if (isNew && !form.paused) void update({ manual: false });
  // It says whether this waits.
  else form.data.refresh();
}

function hasNews({ data, seen }: Form): boolean {
  const now = data.readAuto();
  return (
    'send' in now &&
    Object.entries(now.send).some(
      ([key, value]) =>
        !Object.hasOwn(seen, key) || !jsonEqual(seen[key], value)
    )
  );
}

function setAuto(on: boolean) {
  changeSetting('auto', on, false);
  // What it says of the fields with problems differs.
  form?.data.refresh();
  if (on) return;
  clearTimeout(sendTimer);
  if (form) form.paused = false;
  waiting = undefined;
}

/** Shows the defaults; the graphic keeps what it has until they are sent. */
function resetForm() {
  if (!form) return;
  form.data.write(freshRecord(defaultsOf(form.schema)));
  form.data.say();
  form.reset = true;
  saveForm();
  sendOnChange('structure');
}

/** Shows how a call for a form went, under it. */
function sayOutcome(data: DataForm, outcome: CallOutcome) {
  const failed = !succeeded(outcome);
  const message = outcome.done
    ? (outcome.result as { statusMessage?: unknown } | undefined | null)
        ?.statusMessage
    : undefined;
  data.say(
    typeof message === 'string' && message !== ''
      ? message
      : failed
        ? outcomeText(outcome)
        : '',
    failed
  );
}

/** Counts the updates: only the last one's outcome is shown. */
let updates = 0;

/**
 * Sends the form's data, less the fields with something unfinished: in
 * non-real time by mounting the graphic with it. The button also sends what
 * has problems: the graphic has the last word.
 */
async function update({ manual = true } = {}): Promise<void> {
  const at = form;
  if (!at) return;
  clearTimeout(sendTimer);
  at.paused = false;
  const number = ++updates;
  const data = manual
    ? at.data.read({ apply: true })
    : { withheld: [], ...at.data.readAuto() };
  saveForm();
  if ('error' in data) {
    at.data.say(`Nothing sent: ${data.error}`, true);
    return;
  }
  if (Object.keys(data.send).length === 0) {
    // With nothing set, the button still sends: the graphic answers it.
    const why = withheldText(data.withheld);
    if (why) at.data.say(`Nothing sent: ${why}`, true);
    if (why || !manual) return;
  }
  if (settings.renderType === 'non-realtime') {
    await mount(at.entry, { send: data.send });
    return;
  }
  const turn = generation;
  const sent = readyGraphic() && at.sends.send(data.send);
  if (sent) at.seen = { ...at.seen, ...data.send };
  at.data.refresh();
  const outcome = await call('updateAction', {
    // A copy: a graphic may change what it is given.
    data: structuredClone(data.send),
    skipAnimation: settings.skipAnimation || undefined,
  });
  // The graphic it was for is gone, or loaded again.
  if (turn !== generation) return;
  if (sent) at.sends.settle(sent, succeeded(outcome));
  dataTaken(at);
  if (number === updates) sayOutcome(at.data, outcome);
  if (at.paused) sendNews();
}

/** Stores what the graphic took, and marks the fields again. */
function dataTaken(at: Form) {
  const data = at.sends.toStore;
  if (data) store(at.entry.id, { data });
  saveForm();
  at.data.refresh();
}

/** Ctrl or Cmd and Enter in a form is its button. */
function onSubmitKey(element: HTMLElement, submit: () => unknown) {
  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (!event.repeat) void submit();
  });
}

/**
 * Mounts a graphic, with the data stored for it, and `send` over that.
 * `restore`: put it back on air if it was (a reload for an edit, a change of
 * renderer settings); otherwise it loads off air, and is stored so. Gives the
 * outcome of its `load()`; `not-mounted` when it began to be replaced before
 * it was ready.
 */
async function mount(
  entry: Entry,
  {
    restore = false,
    send,
  }: { restore?: boolean; send?: Record<string, unknown> } = {}
): Promise<CallOutcome> {
  const turn = begin();
  const at = form;
  // What was refused of the data stored is not in what updates add to.
  const base = (send && at?.sends.state.data) ?? stored(entry.id).data ?? {};
  const setSends = (sends: Sends) => {
    if (at) at.sends = sends;
    at?.data.refresh();
  };
  if (at) setSends(Sends.none(at.schema, base));
  const { id } = entry;
  const { renderType } = settings;
  const realtime = renderType === 'realtime';
  if (realtime && !restore && stored(id).onAir) {
    store(id, { onAir: false, step: undefined });
  }
  const replaced = () => notMounted(`${id} was replaced before it was ready`);

  const leaving = mounted;
  mounted = undefined;
  try {
    await leaving?.unmount();
  } catch (error) {
    // Out of the page all the same.
    console.error(error);
  }
  // Before the canvas is cleared: it is a newer mount's by now.
  if (turn !== generation) return replaced();
  canvas.replaceChildren();

  // None stored, none sent: the graphic's defaults.
  const data = send ? { ...base, ...send } : stored(id).data;
  let start = performance.now();
  let loaded: Loaded;
  try {
    const [graphicClass, descriptor] = await Promise.all([
      entry.main(),
      entry.descriptor(),
    ]);
    if (turn !== generation) return replaced();
    const [width, height] = settings.resolution.split('x').map(Number) as [
      number,
      number,
    ];
    start = performance.now();
    const graphic = await mountGraphic(graphicClass, {
      container: canvas,
      shadowMode: settings.shadow,
      renderType,
      resolution: { width, height },
      // A copy: a graphic may change what it is given.
      data: structuredClone(data),
    });
    loaded = { ...graphic, id, descriptor };
  } catch (error) {
    if (turn !== generation) return replaced();
    const outcome: CallOutcome = { done: false, kind: 'threw', error };
    logCall('load', { renderType, data }, outcome, performance.now() - start);
    if (at) {
      setSends(Sends.none(at.schema, base, { failed: true }));
      sayOutcome(at.data, outcome);
    }
    return outcome;
  }
  if (turn !== generation) {
    void loaded.unmount().catch((error: unknown) => console.error(error));
    return replaced();
  }

  mounted = loaded;
  const outcome: CallOutcome = { done: true, result: loaded.loadResult };
  logCall('load', { renderType, data }, outcome, performance.now() - start);
  if (at) {
    at.sends = !succeeded(outcome)
      ? Sends.none(at.schema, base, { failed: true })
      : send
        ? Sends.loadedWith(at.schema, base, send)
        : Sends.loaded(at.schema, base);
    dataTaken(at);
    sayOutcome(at.data, outcome);
  }
  if (succeeded(outcome)) {
    const { onAir, step } = stored(id);
    if (!realtime) {
      await applySchedule(loaded);
    } else if (restore && onAir && loaded.descriptor.stepCount !== 0) {
      const params = { goto: step ?? 0, skipAnimation: true };
      await invoke(loaded, 'playAction', params);
    }
  }
  if (turn !== generation) return replaced();
  // Ready once it is back where it was, so a click does not race the
  // restoring play.
  ready = true;
  enableActions();
  if (waiting === id) {
    waiting = undefined;
    if (realtime && form) {
      // A form built since then began with the edit in it.
      form.seen = {};
      sendNews();
    }
  }
  return outcome;
}

// ------------------------------------------------------------ non-real-time

/** The schedule of the graphic the panel is for; none in real time. */
let scheduleForm: DataForm | undefined;
/** Whether the form says why the schedule was not set. */
let scheduleRefused = false;
const slider = html`<input
  type="range"
  min="0"
  step="1"
  disabled
  data-needs-graphic
/>` as HTMLInputElement;
const timeReadout = html`<output>0 ms</output>`;

function defaultSchedule(desc: GraphicDescriptor) {
  const play = { type: 'playAction', params: {} };
  const stop = { type: 'stopAction', params: {} };
  return desc.stepCount === 0
    ? [{ timestamp: 500, action: play }]
    : [
        { timestamp: 500, action: play },
        { timestamp: 5000, action: stop },
      ];
}

function buildScheduleForm({ id }: Entry, desc: GraphicDescriptor) {
  const schedule = storedSchedule(stored(id).schedule) ?? defaultSchedule(desc);
  const built = buildForm(
    scheduleSchema(desc.customActions.map((action) => action.id)),
    freshRecord(wrapSchedule(schedule)),
    () => {
      // Why it was not set may no longer hold.
      if (scheduleRefused) built.say();
      scheduleRefused = false;
    },
    {
      kind: 'schedule',
      rowText: entryText,
      actions: html`<div class="row">
        ${button('Apply', () => applySchedule(), { className: 'primary', graphic: true })}
      </div>`,
    }
  );
  onSubmitKey(built.element, () => applySchedule());
  return built;
}

/**
 * Sends the schedule written, when it is one: otherwise says what is wrong.
 * `target`: mount()'s, which is not ready until its schedule is set.
 */
async function applySchedule(target = readyGraphic()) {
  const at = scheduleForm;
  if (!target || !at) return;
  const turn = generation;
  const data = at.read({ apply: true });
  const why = 'error' in data ? data.error : withheldText(data.withheld);
  const found =
    'error' in data || why ? { error: why } : unwrapSchedule(data.send);
  if ('error' in found) {
    at.say(`Not set: ${found.error}`, true);
    scheduleRefused = true;
    return;
  }
  scheduleRefused = false;
  const schedule = structuredClone(found.schedule);
  store(target.id, { schedule: JSON.stringify(schedule) });
  const last = schedule.reduce((max, s) => Math.max(max, s.timestamp), 0);
  slider.max = String(last + 10_000);
  const outcome = await invoke(target, 'setActionsSchedule', { schedule });
  // Not while another is on its way: `target` is mounted until it arrives.
  if (turn !== generation) return;
  sayOutcome(at, outcome);
  await seek(Number(slider.value), target);
}

let seeking: Promise<void> = Promise.resolve();
/**
 * One seek at a time, each to the graphic that was ready when it was asked
 * for. `target`: applySchedule()'s, which mount() may not have made ready yet.
 */
function seek(ms: number, target = readyGraphic()): Promise<void> {
  if (!target) return Promise.resolve();
  timeReadout.textContent = `${Math.round(ms)} ms`;
  const turn = generation;
  seeking = seeking.then(async () => {
    if (turn !== generation) return;
    const params = { timestamp: ms };
    const start = performance.now();
    const outcome = await callElement(target.element, 'goToTime', params);
    if (turn !== generation || succeeded(outcome)) return;
    // Only a failure is logged: there is a seek for every frame played.
    logCall('goToTime', params, outcome, performance.now() - start);
    stopPlayback();
  });
  return seeking;
}

/** The playback running, one object for each time it is started. */
let playback: { button: HTMLButtonElement } | undefined;
function stopPlayback() {
  if (playback) playback.button.textContent = 'Play';
  playback = undefined;
}

function togglePlay(button: HTMLButtonElement) {
  if (playback) return stopPlayback();
  if (!readyGraphic()) return;
  const run = (playback = { button });
  button.textContent = 'Pause';
  let last = performance.now();
  const tick = async (now: number) => {
    if (playback !== run) return;
    let ms = Number(slider.value) + (now - last);
    last = now;
    if (ms > Number(slider.max)) ms = 0;
    slider.value = String(ms);
    await seek(ms);
    if (playback === run) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ------------------------------------------------------------------- panel

function select<T extends string>(
  label: string,
  options: readonly T[],
  value: T,
  onChange: (value: T) => void
) {
  const el = html`<select>
    ${options.map((o) => html`<option value=${o} selected=${o === value}>${o}</option>`)}
  </select>` as HTMLSelectElement;
  el.addEventListener('change', () => onChange(el.value as T));
  return html`<label class="inline">${label} ${el}</label>`;
}

function checkbox(
  label: string,
  value: boolean,
  onChange: (value: boolean) => void
) {
  const el = html`<input type="checkbox" />` as HTMLInputElement;
  el.checked = value;
  el.addEventListener('change', () => onChange(el.checked));
  return html`<label class="inline">${el} ${label}</label>`;
}

function button(
  label: string,
  onClick: () => unknown,
  { className = '', graphic = false } = {}
) {
  const el = html`<button type="button" class=${className}>
    ${label}
  </button>` as HTMLButtonElement;
  if (graphic) {
    // Calls the graphic: disabled until it is ready (enableActions()).
    el.dataset.needsGraphic = '';
    el.disabled = !ready;
  }
  el.addEventListener('click', () => void onClick());
  return el;
}

function changeSetting<K extends keyof typeof settings>(
  key: K,
  value: (typeof settings)[K],
  remount = true
) {
  settings[key] = value;
  saveSettings();
  fitScreen();
  if (remount) void render({ restore: true });
}

/** Shown until another graphic is picked. */
const missingNote = html`<p class="note" role="status" hidden></p>`;

/**
 * The menu of the graphics the dev server lists. Not in what render()
 * replaces, so it keeps the focus and what is typed in it.
 */
const picker = graphicPicker(graphics, {
  current: () => settings.graphic,
  problems: (id) => results.of(id).problems.length,
  onPick(id) {
    if (id === settings.graphic && !missing) return;
    settings.graphic = id;
    waiting = undefined;
    missing = null;
    missingNote.hidden = true;
    saveSettings();
    void render();
  },
});
if (graphics.length > 1) panel.prepend(picker.element);

/** The panel for the graphic picked, and the graphic mounted (see mount()). */
async function render({ restore = false } = {}): Promise<void> {
  // As it is now, for this graphic's next form.
  saveForm();
  const turn = begin();
  // The panel is still the one before until the manifest is imported, which
  // can take long: only its picker works.
  form = undefined;
  scheduleForm = undefined;
  for (const el of controls.querySelectorAll<HTMLButtonElement>(
    ':is(button, input, select, textarea)'
  )) {
    el.disabled = true;
  }
  const entry = entryOf(settings.graphic);
  if (!entry) {
    controls.replaceChildren(
      html`<p>
        No graphics. A graphic is a folder with a manifest.ts and a graphic.ts,
        under src/ or listed in taktful({ graphics }).
      </p>`,
      notListedBox
    );
    return;
  }
  showProblems();
  try {
    const desc = await entry.descriptor();
    if (turn !== generation) return;
    // Newer than the list's after an edit.
    if (desc.name) entry.name = desc.name;
    if (settings.renderType !== 'realtime' && !desc.supportsNonRealTime) {
      settings.renderType = 'realtime';
      saveSettings();
    }
    // Throws for a part missing or a schema the form can't be built from.
    showGraphic(entry, desc);
  } catch (error) {
    if (turn !== generation) return;
    form = undefined;
    scheduleForm = undefined;
    // The problems say why, once the dev server has checked.
    controls.replaceChildren(
      missingNote,
      problemsBox,
      html`<p>Cannot read the manifest of ${entry.id}: ${String(error)}</p>`,
      notListedBox
    );
    console.error(error);
    return;
  }
  fitScreen();
  await mount(entry, { restore });
}

/** The panel of a graphic: its form, and the controls that call it. */
function showGraphic(entry: Entry, desc: GraphicDescriptor) {
  const manifest = toManifest(desc, { main: `${outputName(desc.id)}.mjs` });
  const realtime = settings.renderType === 'realtime';
  const schema = desc.schema as unknown as ObjectSchema;
  const record =
    asRecord(stored(entry.id).record) ??
    freshRecord(baseline(entry.id, schema));
  const sends = Sends.none(schema, stored(entry.id).data ?? {});
  const dataForm = buildForm(schema, record, formChanged, {
    kind: 'data',
    state: () => form?.sends.state,
    how: () =>
      settings.renderType !== 'realtime'
        ? 'load'
        : settings.auto
          ? 'auto'
          : 'update',
    paused: () => form?.paused ?? false,
    start: baseline(entry.id, schema),
    width: panelInner,
    layouts: layoutsOf(entry.id),
    actions: html`<div class="row">
      ${
        realtime
          ? button('Update', () => update(), {
              className: 'primary',
              graphic: true,
            })
          : // Mounts the graphic again: works without one.
            button('Reload with data', () => update(), {
              className: 'primary',
            })
      }
      ${realtime && checkbox('Update on change', settings.auto, setAuto)}
      ${button('Reset to defaults', resetForm)}
    </div>`,
  });
  onSubmitKey(dataForm.element, () => update());
  form = {
    entry,
    schema,
    data: dataForm,
    sends,
    seen: record.value,
    paused: false,
    reset: isFormInMemoryOnly(entry.id),
  };
  scheduleRefused = false;
  scheduleForm = realtime ? undefined : buildScheduleForm(entry, desc);

  const stepInput = html`<input
    type="number"
    min="0"
    value="0"
    class="step"
  />` as HTMLInputElement;
  const multiStep = desc.stepCount > 1 || desc.stepCount === -1;
  const playButton = button('Play', () => togglePlay(playButton), {
    graphic: true,
  });
  // Side by side without whitespace: their margin spaces them.
  const badges = [
    `stepCount ${desc.stepCount}`,
    desc.supportsRealTime && 'real-time',
    desc.supportsNonRealTime && 'non-real-time',
  ].filter((badge) => typeof badge === 'string');

  controls.replaceChildren(
    html`<header>
      ${graphics.length === 1 && html`<strong>${desc.id}</strong>`}
      <h1>${desc.name}</h1>
      ${desc.description && html`<p>${desc.description}</p>`}
      <p class="badges">
        ${badges.map((badge) => html`<span>${badge}</span>`)}
      </p>
    </header>`,
    missingNote,
    problemsBox,
    notListedBox,
    html`<section>
      <h2>Renderer</h2>
      <div class="row">
        ${select(
          'Render',
          desc.supportsNonRealTime && desc.supportsRealTime
            ? (['realtime', 'non-realtime'] as const)
            : desc.supportsNonRealTime
              ? (['non-realtime'] as const)
              : (['realtime'] as const),
          settings.renderType,
          (v) => changeSetting('renderType', v)
        )}
        ${select(
          'Shadow root',
          ['none', 'open', 'closed'] as const,
          settings.shadow,
          (v) => changeSetting('shadow', v)
        )}
      </div>
      <div class="row">
        ${select('Resolution', resolutions, settings.resolution, (v) =>
          changeSetting('resolution', v)
        )}
        ${select('Background', backgrounds, settings.background, (v) =>
          changeSetting('background', v, false)
        )}
      </div>
      <div class="row">
        ${checkbox('Safe areas', settings.guide, (v) => changeSetting('guide', v, false))}
        ${button('Reload', () => mount(entry))}
      </div>
    </section>`,
    realtime
      ? html`<section>
          <h2>Actions</h2>
          <div class="row">
            ${button('Play', () => play(), { className: 'primary', graphic: true })}
            ${button('Stop', stop, { graphic: true })}
            ${
              multiStep &&
              html`<span class="inline">
                ${button('Go to', () => play({ goto: stepInput.valueAsNumber }), { graphic: true })}
                ${stepInput}
              </span>`
            }
          </div>
          <div class="row">
            ${checkbox('skipAnimation', settings.skipAnimation, (v) =>
              changeSetting('skipAnimation', v, false)
            )}
          </div>
          ${
            desc.customActions.length > 0 &&
            html`<div class="custom-actions">
              ${desc.customActions.map(customActionControl)}
            </div>`
          }
        </section>`
      : html`<section>
          <h2>Schedule</h2>
          <div class="row">${playButton} ${timeReadout}</div>
          ${slider} ${scheduleForm?.element}
        </section>`,
    html`<section>
      <h2>Data</h2>
      ${dataForm.element}
    </section>`,
    html`<section>
      <h2>Calls</h2>
      ${log}
    </section>`,
    html`<details>
      <summary>Manifest</summary>
      <pre>${JSON.stringify(manifest, null, 2)}</pre>
    </details>`
  );
}

/**
 * A button per custom action. An action with a payload schema gets a form
 * for the payload, generated like the data form.
 */
function customActionControl(
  action: GraphicDescriptor['customActions'][number]
) {
  const schema = action.schema as unknown as ObjectSchema | null;
  const payloadForm =
    schema &&
    buildForm(schema, freshRecord(defaultsOf(schema)), () => {}, {
      kind: 'payload',
      // Without the border and the padding of the action's box.
      width: () => panelInner() - 18,
      layouts: layoutsOf(`${settings.graphic}/${action.id}`),
    });
  let calls = 0;
  const run = async () => {
    const number = ++calls;
    let payload: Record<string, unknown> | null = null;
    if (payloadForm) {
      const data = payloadForm.read({ apply: true });
      const why = 'error' in data ? data.error : withheldText(data.withheld);
      if ('error' in data || why !== '') {
        // The graphic would run it with a default in place of the field.
        payloadForm.say(`${action.name} not sent: ${why}`, true);
        return;
      }
      payload = structuredClone(data.send);
    }
    const turn = generation;
    const outcome = await call('customAction', {
      id: action.id,
      payload,
      skipAnimation: settings.skipAnimation || undefined,
    });
    if (payloadForm && turn === generation && number === calls) {
      sayOutcome(payloadForm, outcome);
    }
  };
  if (payloadForm) onSubmitKey(payloadForm.element, run);
  return html`<div class="custom-action">
    ${button(action.name, run, { graphic: true })}
    ${action.description && html`<p class="hint">${action.description}</p>`}
    ${payloadForm?.element}
  </div>`;
}

slider.addEventListener('input', () => void seek(Number(slider.value)));

saveSettings();
if (missing) {
  missingNote.textContent = `No graphic "${missing}" in this project. Showing ${settings.graphic}.`;
  missingNote.hidden = false;
}
// Not put back on air when it is not the graphic that was asked for.
void render({ restore: editReload && !missing });
