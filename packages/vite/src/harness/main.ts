import { html } from '@taktful/core';
import { createDefault } from '@taktful/core/check';
import { toManifest, type GraphicDescriptor } from '@taktful/schema';
import graphics from 'virtual:taktful/graphics';
import {
  PROBLEMS_EVENT,
  PROBLEMS_PATH,
  type ProblemsEvent,
} from '../dev-paths.ts';
import {
  mountGraphic,
  type Mounted,
  type RenderType,
  type ShadowMode,
} from '../renderer.ts';
import { outputName } from '../output-name.ts';
import { buildForm, type DataForm, type ObjectSchema } from './form.ts';
import './harness.css';

/**
 * The page `vite dev` serves at `/`: a renderer for the graphics of the
 * project with controls for every OGraf call. Settings live in the URL so a
 * reload, which Vite does on every edit, comes back to the same place; the
 * data and whether the graphic was on air live in sessionStorage. After a
 * reload Vite makes for an edit, or a change of renderer settings, the
 * graphic is put back on air with `skipAnimation`; opened any other way (a
 * page load or reload of one's own, picked in the menu, Reload) it loads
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

const settings = {
  graphic: url.searchParams.get('graphic') ?? graphics[0]?.id ?? '',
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
};

function saveSettings() {
  const params = new URLSearchParams({
    graphic: settings.graphic,
    render: settings.renderType,
    shadow: settings.shadow,
    resolution: settings.resolution,
    background: settings.background,
    guide: settings.guide ? '1' : '0',
    skip: settings.skipAnimation ? '1' : '0',
  });
  history.replaceState(null, '', `?${params}`);
}

interface Stored {
  data?: Record<string, unknown>;
  onAir?: boolean;
  step?: number;
  schedule?: string;
}

const storageKey = () => `taktful:${settings.graphic}`;
function stored(): Stored {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey()) ?? '{}') as Stored;
  } catch {
    return {};
  }
}
function store(patch: Stored) {
  try {
    sessionStorage.setItem(
      storageKey(),
      JSON.stringify({ ...stored(), ...patch })
    );
  } catch {
    // Private mode or storage blocked: the harness works without it.
  }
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
const panel = html`<aside class="panel"></aside>`;
const log = html`<ol class="log"></ol>`;
document.body.append(html`<div class="harness">${viewport}${panel}</div>`);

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
 * What the build would refuse in each graphic, checked by the dev server at
 * start and after each edit. Shown above the controls of the graphic.
 */
let problems: Record<string, string[]> = {};
const problemsBox = html`<section class="problems" hidden></section>`;

function showProblems() {
  const list = problems[settings.graphic] ?? [];
  problemsBox.hidden = list.length === 0;
  problemsBox.replaceChildren(
    html`<h2>Would not build</h2>`,
    html`<ul>
      ${list.map((problem) => html`<li>${problem}</li>`)}
    </ul>`
  );
}

void fetch(PROBLEMS_PATH)
  .then((response) => response.json() as Promise<typeof problems>)
  .then((all) => {
    problems = all;
    showProblems();
  })
  .catch(() => {
    // Served by the plugin's dev server only.
  });
import.meta.hot?.on(PROBLEMS_EVENT, ({ id, problems: list }: ProblemsEvent) => {
  problems[id] = list;
  showProblems();
});

// --------------------------------------------------------------- the graphic

let mounted: Mounted | undefined;
let descriptor: GraphicDescriptor | undefined;
let form: DataForm | undefined;

/**
 * The buttons that call the graphic (play, stop, update, custom actions)
 * are enabled only while it is mounted, so a click before the mount or
 * during a reload waits instead of being dropped.
 */
function enableActions() {
  for (const el of panel.querySelectorAll<HTMLButtonElement>(
    'button[data-needs-graphic]'
  )) {
    el.disabled = !mounted;
  }
}

function logCall(method: string, params: unknown, result: unknown, ms: number) {
  const status = (result as { statusCode?: number } | undefined)?.statusCode;
  const failed = status !== undefined && status >= 300;
  log.prepend(
    html`<li class=${failed ? 'failed' : ''}>
      <code
        >${method}(${params === undefined ? '' : JSON.stringify(params)})</code
      >
      <span class="result">${JSON.stringify(result)}</span>
      <span class="ms">${Math.round(ms)} ms</span>
    </li>`
  );
  while (log.children.length > 50) log.lastElementChild?.remove();
}

async function call(method: string, params?: unknown): Promise<unknown> {
  // A backstop: the buttons that get here are disabled while nothing is
  // mounted.
  if (!mounted) return;
  const element = mounted.element as unknown as Record<
    string,
    (p: unknown) => Promise<unknown>
  >;
  const fn = element[method];
  if (typeof fn !== 'function') {
    logCall(method, params, 'not implemented', 0);
    return;
  }
  const start = performance.now();
  try {
    const result = await fn.call(mounted.element, params);
    logCall(method, params, result, performance.now() - start);
    return result;
  } catch (error) {
    logCall(
      method,
      params,
      `threw ${String(error)}`,
      performance.now() - start
    );
    console.error(error);
  }
}

async function play(params: Record<string, unknown> = {}) {
  const result = (await call('playAction', {
    ...params,
    skipAnimation: settings.skipAnimation || undefined,
  })) as { statusCode?: number; currentStep?: number } | undefined;
  if (result?.statusCode === 200 && descriptor?.stepCount !== 0) {
    store({
      onAir: result.currentStep !== undefined,
      step: result.currentStep,
    });
  }
}

async function stop() {
  await call('stopAction', {
    skipAnimation: settings.skipAnimation || undefined,
  });
  store({ onAir: false, step: undefined });
}

async function update() {
  if (!form) return;
  const data = form.read();
  store({ data });
  if (settings.renderType === 'non-realtime') {
    await mount();
    return;
  }
  await call('updateAction', {
    data,
    skipAnimation: settings.skipAnimation || undefined,
  });
}

/**
 * Mounts the graphic, with the data stored. `restore`: put it back on air if
 * it was (a reload for an edit, a change of renderer settings); otherwise it
 * loads off air, and is stored so.
 */
async function mount({ restore = false } = {}) {
  const leaving = mounted;
  mounted = undefined;
  enableActions();
  await leaving?.unmount();
  canvas.replaceChildren();
  const entry = graphics.find((g) => g.id === settings.graphic);
  if (!entry) return;
  const [graphicClass, desc] = await Promise.all([
    entry.main(),
    entry.descriptor(),
  ]);
  descriptor = desc;
  const [width, height] = settings.resolution.split('x').map(Number) as [
    number,
    number,
  ];
  const data = stored().data;
  const start = performance.now();
  mounted = await mountGraphic(graphicClass, {
    container: canvas,
    shadowMode: settings.shadow,
    renderType: settings.renderType,
    resolution: { width, height },
    data,
  });
  logCall(
    'load',
    { renderType: settings.renderType, data },
    mounted.loadResult,
    performance.now() - start
  );

  try {
    if (settings.renderType === 'non-realtime') {
      await applySchedule();
    } else {
      const { onAir, step } = stored();
      if (!restore) {
        if (onAir) store({ onAir: false, step: undefined });
      } else if (onAir && descriptor.stepCount !== 0) {
        await call('playAction', { goto: step ?? 0, skipAnimation: true });
      }
    }
  } finally {
    // Enabled once the graphic is back where it was, so a click does not
    // race the restoring play.
    enableActions();
  }
}

// ------------------------------------------------------------ non-real-time

const scheduleText = html`<textarea
  class="json"
  rows="8"
  spellcheck="false"
></textarea>` as HTMLTextAreaElement;
const slider = html`<input
  type="range"
  min="0"
  step="1"
/>` as HTMLInputElement;
const timeReadout = html`<output>0 ms</output>`;
let playing = false;

function defaultSchedule(desc: GraphicDescriptor) {
  const play = { type: 'playAction', params: {} };
  const stop = { type: 'stopAction', params: {} };
  const schedule =
    desc.stepCount === 0
      ? [{ timestamp: 500, action: play }]
      : [
          { timestamp: 500, action: play },
          { timestamp: 5000, action: stop },
        ];
  return JSON.stringify(schedule, null, 2);
}

async function applySchedule() {
  let schedule: { timestamp: number }[];
  try {
    schedule = JSON.parse(scheduleText.value) as { timestamp: number }[];
  } catch {
    logCall('setActionsSchedule', undefined, 'schedule is not valid JSON', 0);
    return;
  }
  store({ schedule: scheduleText.value });
  const last = Math.max(0, ...schedule.map((s) => s.timestamp));
  slider.max = String(last + 10_000);
  await call('setActionsSchedule', { schedule });
  await seek(Number(slider.value));
}

let seeking: Promise<unknown> = Promise.resolve();
function seek(ms: number) {
  timeReadout.textContent = `${Math.round(ms)} ms`;
  seeking = seeking.then(() => mounted?.element.goToTime?.({ timestamp: ms }));
  return seeking;
}

function togglePlay(button: HTMLButtonElement) {
  playing = !playing;
  button.textContent = playing ? 'Pause' : 'Play';
  let last = performance.now();
  const tick = async (now: number) => {
    if (!playing) return;
    let ms = Number(slider.value) + (now - last);
    last = now;
    if (ms > Number(slider.max)) ms = 0;
    slider.value = String(ms);
    await seek(ms);
    requestAnimationFrame(tick);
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
    // Calls the graphic: disabled until it is mounted (enableActions()).
    el.dataset.needsGraphic = '';
    el.disabled = !mounted;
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

/** The panel for the graphic picked, and the graphic mounted (see mount()). */
async function render({ restore = false } = {}) {
  const entry = graphics.find((g) => g.id === settings.graphic);
  if (!entry) {
    panel.replaceChildren(
      html`<p>No graphics. List their directories in taktful({ graphics }).</p>`
    );
    return;
  }
  showProblems();
  let desc: GraphicDescriptor;
  try {
    desc = await entry.descriptor();
  } catch (error) {
    // The problems say why, once the dev server has checked.
    panel.replaceChildren(
      problemsBox,
      html`<p>Cannot import the manifest of ${entry.id}: ${String(error)}</p>`
    );
    throw error;
  }
  const manifest = toManifest(desc, { main: `${outputName(desc.id)}.mjs` });
  const realtime = settings.renderType === 'realtime';
  if (!realtime && !desc.supportsNonRealTime) {
    settings.renderType = 'realtime';
    saveSettings();
    return render({ restore });
  }

  form = buildForm(
    desc.schema as unknown as ObjectSchema,
    {
      ...(createDefault(desc.schema as never) as Record<string, unknown>),
      ...stored().data,
    },
    () => {
      if (autoUpdate) void update();
    }
  );
  scheduleText.value = stored().schedule ?? defaultSchedule(desc);

  const stepInput = html`<input
    type="number"
    min="0"
    value="0"
    class="step"
  />` as HTMLInputElement;
  const multiStep = desc.stepCount > 1 || desc.stepCount === -1;
  const playButton = button('Play', () => togglePlay(playButton));
  // Side by side without whitespace: their margin spaces them.
  const badges = [
    `stepCount ${desc.stepCount}`,
    desc.supportsRealTime && 'real-time',
    desc.supportsNonRealTime && 'non-real-time',
  ].filter((badge) => typeof badge === 'string');

  panel.replaceChildren(
    html`<header>
      ${
        graphics.length > 1
          ? select(
              'Graphic',
              graphics.map((g) => g.id),
              settings.graphic,
              (id) => {
                settings.graphic = id;
                saveSettings();
                void render();
              }
            )
          : html`<strong>${desc.id}</strong>`
      }
      <h1>${desc.name}</h1>
      ${desc.description && html`<p>${desc.description}</p>`}
      <p class="badges">
        ${badges.map((badge) => html`<span>${badge}</span>`)}
      </p>
    </header>`,
    problemsBox,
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
        ${button('Reload', () => mount())}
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
          ${scheduleText}
          <div class="row">
            ${button('Apply', applySchedule, { graphic: true })} ${playButton}
            ${timeReadout}
          </div>
          ${slider}
        </section>`,
    html`<section>
      <h2>Data</h2>
      ${form.element}
      <div class="row">
        ${
          realtime
            ? button('Update', update, { className: 'primary', graphic: true })
            : // Mounts the graphic again: works without one.
              button('Reload with data', update, { className: 'primary' })
        }
        ${realtime && checkbox('Update on change', autoUpdate, (v) => (autoUpdate = v))}
      </div>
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
  fitScreen();
  await mount({ restore });
}

let autoUpdate = false;

/**
 * A button per custom action. An action with a payload schema gets a form
 * for the payload, generated like the data form.
 */
function customActionControl(
  action: GraphicDescriptor['customActions'][number]
) {
  const payloadForm = action.schema
    ? buildForm(
        action.schema as unknown as ObjectSchema,
        createDefault(action.schema as never) as Record<string, unknown>,
        () => {},
        `action-${action.id}`
      )
    : undefined;
  return html`<div class="custom-action">
    ${button(
      action.name,
      () =>
        call('customAction', {
          id: action.id,
          payload: payloadForm ? payloadForm.read() : null,
          skipAnimation: settings.skipAnimation || undefined,
        }),
      { graphic: true }
    )}
    ${action.description && html`<p class="hint">${action.description}</p>`}
    ${payloadForm?.element}
  </div>`;
}

slider.addEventListener('input', () => void seek(Number(slider.value)));

saveSettings();
void render({ restore: editReload });
