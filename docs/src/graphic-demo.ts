import type {
  PlayActionResult,
  ReturnPayload,
  ScheduledAction,
} from '@taktful/core';
import {
  mountGraphic,
  type Mounted as MountedGraphic,
} from '@taktful/vite/renderer';

/**
 * A demo whose default export is an OGraf element class: the harness mounts
 * it on a 16:9 screen as a renderer would, and its controls call the
 * element's actions.
 */
export interface GraphicDemoModule {
  default: CustomElementConstructor;
  /** The load's data. */
  data?: unknown;
  /** Data objects; each press of Update sends the next one. */
  updates?: unknown[];
  /** One button each: `{ label: [customActionId, payload] }`. */
  actions?: Record<string, [string, unknown]>;
  /**
   * With a schedule the graphic loads for non-real time: the harness hands
   * it to `setActionsSchedule()`, and the bar is a scrubber that calls
   * `goToTime()`.
   */
  schedule?: ScheduledAction[];
  /** The scrubber's end in ms; by default the last timestamp + 1000. */
  until?: number;
  /**
   * For a demo that teaches a refusal: the answers it expects, by control
   * label (`'message'` for a 200 with a `statusMessage`, such as problems
   * with the data), and `schedule: 'v_problems'` for a schedule meant to
   * leave an action out. Every other answer must be 200 without a
   * `statusMessage`, and the schedule must resolve to `undefined`.
   */
  expects?: Record<string, number | 'message' | 'v_problems'>;
}

export function isGraphicModule(mod: {
  default: unknown;
}): mod is GraphicDemoModule {
  const d = mod.default;
  return typeof d === 'function' && d.prototype instanceof HTMLElement;
}

/** What the harness hands graphic mode: the demo's parts, already built. */
export interface GraphicParts {
  host: HTMLElement;
  stage: HTMLElement;
  bar: HTMLElement;
  logBox: HTMLElement;
}

/** The resolution graphics are mounted at, as the dev harness does. */
const RESOLUTION = { width: 1920, height: 1080 };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// As in tempo's thrownMessage, the getter and string conversion can both throw.
function messageOf(e: unknown): string {
  try {
    return String((e as Error)?.message ?? e);
  } catch {
    return `a thrown ${typeof e} whose message cannot be read`;
  }
}

type Graphic = MountedGraphic['element'];

function graphicMethod<K extends keyof Graphic>(
  element: Graphic,
  name: K
): NonNullable<Graphic[K]> {
  const method = element[name];
  if (typeof method !== 'function')
    throw new TypeError(`${name} is not a function`);
  return method.bind(element);
}

// Invoke the method now, but send a synchronous throw or a missing promise
// through the same error and pending handlers as a rejection.
async function invoke<T>(run: () => Promise<T>) {
  const answer = run();
  if (typeof answer?.then !== 'function')
    throw new TypeError('did not return a promise');
  return answer;
}

// A bad getter or string conversion should cost the log only that field.
// Keep a numeric code for the status check and plain text for the row.
function readStatus(payload: ReturnPayload | undefined) {
  let status: number | string | null = null;
  let codeText: string;
  let code: unknown;
  try {
    code = payload?.statusCode ?? 200;
    codeText = String(code);
    status = typeof code === 'number' ? code : codeText;
  } catch {
    codeText =
      code === undefined
        ? 'statusCode cannot be read'
        : 'statusCode cannot be shown';
  }
  let message: string | undefined;
  let messageNote = '';
  let value: unknown;
  try {
    value = payload?.statusMessage;
    if (value !== undefined) message = String(value);
  } catch {
    messageNote =
      value === undefined
        ? ', statusMessage cannot be read'
        : ', statusMessage cannot be shown';
  }
  return { status, codeText, message, messageNote };
}

/**
 * Mounts the graphic and builds its controls. `data-state` is set once the
 * load has answered: `live` in real time, `idle` for a scrubber once the
 * schedule is set, or `error` with the error box and no controls.
 */
export function mountGraphicDemo(
  mod: GraphicDemoModule,
  { host, stage, bar, logBox }: GraphicParts
): { dispose(): void } {
  const expects = mod.expects ?? {};
  host.dataset.expects = JSON.stringify(expects);
  host.dataset.pending = '0';
  stage.classList.add('graphic');
  const screen = el('div', 'screen');
  stage.append(screen);

  let disposed = false;
  // Counts mounts, so an answer from a graphic that Rebuild replaced is
  // dropped instead of logged into the next one's log.
  let round = 0;
  let current: MountedGraphic | null = null;
  let updates = 0;
  let observer: IntersectionObserver | null = null;
  let autoplayed = false;

  const pending = (d: number) =>
    (host.dataset.pending = String(Number(host.dataset.pending) + d));

  /**
   * One answer in the log. A 200 with a `statusMessage` is shown with it,
   * and is an error unless the demo expects `'message'` for the label. A
   * message that can't be read or shown as text (`messageNote`) makes it an
   * error either way.
   */
  const log = (
    label: string,
    status: number | string | null,
    text: string,
    message: string | undefined,
    messageNote = '',
    extra: Record<string, string> = {}
  ) => {
    const want = expects[label];
    const expected = typeof want === 'number' ? want : 200;
    const asExpected =
      status === expected &&
      (status !== 200 ||
        (!messageNote && (message === undefined) === (want !== 'message')));
    text += messageNote;
    const li = el(
      'li',
      asExpected ? undefined : 'err',
      message === undefined ? text : `${text} (${message})`
    );
    li.dataset.action = label;
    if (status !== null) li.dataset.status = String(status);
    if (message !== undefined) li.dataset.message = message;
    Object.assign(li.dataset, extra);
    logBox.append(li);
    logBox.classList.add('has');
    while (logBox.children.length > 30) logBox.firstElementChild?.remove();
    logBox.scrollTop = logBox.scrollHeight;
  };

  /** A call's answer, logged as `<method>: <statusCode>` and what it holds. */
  const call = (
    label: string,
    method: string,
    run: (element: MountedGraphic['element']) => Promise<unknown>,
    extra?: Record<string, string>
  ) => {
    const mounted = current;
    if (!mounted) return;
    const mine = round;
    pending(1);
    invoke(() => run(mounted.element))
      .then(
        (answer) => {
          if (mine !== round) return;
          const payload = answer as
            (ReturnPayload & Partial<PlayActionResult>) | undefined;
          const { status, codeText, message, messageNote } =
            readStatus(payload);
          let text = `${method}: ${codeText}`;
          try {
            if (payload && 'currentStep' in payload)
              text += `, currentStep ${payload.currentStep}`;
          } catch {
            text += ', currentStep cannot be read';
          }
          try {
            const result = payload?.result;
            if (result !== undefined)
              text += `, result ${JSON.stringify(result)}`;
          } catch {
            text += ', result cannot be shown as JSON';
          }
          log(label, status, text, message, messageNote, extra);
        },
        (e) =>
          mine === round &&
          log(label, null, `${method}: ${messageOf(e)}`, undefined)
      )
      .finally(() => mine === round && pending(-1));
  };

  const controls = () => {
    bar.replaceChildren();
    const button = (label: string, onClick: () => void, cls = 'btn') => {
      const b = el('button', cls, label);
      b.addEventListener('click', onClick);
      bar.append(b);
    };
    button('Play', () =>
      call('Play', 'playAction', (g) => graphicMethod(g, 'playAction')({}))
    );
    const data = mod.updates;
    if (data?.length)
      button('Update', () => {
        const next = data[updates++ % data.length];
        call('Update', 'updateAction', (g) =>
          graphicMethod(g, 'updateAction')({ data: next })
        );
      });
    button('Stop', () =>
      call('Stop', 'stopAction', (g) => graphicMethod(g, 'stopAction')({}))
    );
    for (const [label, [id, payload]] of Object.entries(mod.actions ?? {}))
      button(label, () =>
        call(label, `customAction ${id}`, (g) =>
          graphicMethod(g, 'customAction')({ id, payload })
        )
      );
    const again = el('button', 'btn ghost', 'Rebuild');
    again.title = 'Mount the graphic again from scratch';
    again.addEventListener('click', rebuild);
    bar.append(again);
  };

  /**
   * data-autoplay on the host: Play once, the first time the demo is in view
   * after its load has answered, so a landing page doesn't open on an empty
   * screen. Once per page visit; Rebuild doesn't play again.
   */
  const autoplay = () => {
    if (autoplayed || observer || !('autoplay' in host.dataset)) return;
    observer = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting) || autoplayed) return;
      autoplayed = true;
      observer?.disconnect();
      call('Play', 'playAction', (g) => graphicMethod(g, 'playAction')({}), {
        autoplay: '',
      });
    });
    observer.observe(host);
  };

  const unmount = (m: MountedGraphic | null) => {
    // dispose() answers after the layer is gone; nothing waits for it.
    m?.unmount().catch(() => {});
  };

  const mount = () => {
    const mine = ++round;
    pending(1);
    const failed = (text: string) => {
      if (mine !== round) return;
      host.dataset.state = 'error';
      bar.replaceChildren();
      stage.replaceChildren(el('div', 'demo-error', text));
    };
    mountGraphic(mod.default, {
      container: screen,
      renderType: mod.schedule ? 'non-realtime' : 'realtime',
      resolution: RESOLUTION,
      data: mod.data,
    })
      .then(
        (mounted) => {
          if (disposed || mine !== round) {
            unmount(mounted);
            return;
          }
          current = mounted;
          const { status, codeText, message, messageNote } = readStatus(
            mounted.loadResult as ReturnPayload | undefined
          );
          const text = `load: ${codeText}`;
          log('load', status, text, message, messageNote);
          if (status !== 200) {
            failed(`${text}${messageNote} ${message ?? ''}`.trim());
            return;
          }
          if (mod.schedule) {
            void scheduled(mounted, mod.schedule, failed);
            return;
          }
          host.dataset.state = 'live';
          if (!bar.childElementCount) controls();
          autoplay();
        },
        (e) => failed(`load: ${messageOf(e)}`)
      )
      .finally(() => mine === round && pending(-1));
  };

  /**
   * Non-real time: the schedule, then a scrubber. goToTime() runs one call
   * at a time, and the latest time asked wins.
   */
  const scheduled = async (
    mounted: MountedGraphic,
    schedule: ScheduledAction[],
    failed: (text: string) => void
  ) => {
    pending(1);
    try {
      const { element } = mounted;
      const setActionsSchedule = graphicMethod(element, 'setActionsSchedule');
      const goToTime = graphicMethod(element, 'goToTime');
      const answer = await invoke(() => setActionsSchedule({ schedule }));
      if (disposed) return;
      // Logged as it came back: `undefined`, `v_problems …`, or
      // anything else as JSON, which is an error.
      const want = expects.schedule === 'v_problems';
      const li = el('li');
      let problems: unknown;
      let readProblems = false;
      try {
        problems = (answer as { v_problems?: unknown } | undefined)?.v_problems;
        readProblems = true;
        if (problems !== undefined)
          li.dataset.problems = JSON.stringify(problems);
        li.textContent =
          answer === undefined
            ? 'setActionsSchedule: undefined'
            : problems !== undefined &&
                Object.keys(answer as object).length === 1
              ? `setActionsSchedule: v_problems ${li.dataset.problems}`
              : `setActionsSchedule: ${JSON.stringify(answer)}`;
      } catch {
        li.textContent = readProblems
          ? 'setActionsSchedule: cannot be shown as JSON'
          : 'setActionsSchedule: v_problems cannot be read';
      }
      if (want ? problems === undefined : answer !== undefined)
        li.classList.add('err');
      li.dataset.action = 'setActionsSchedule';
      logBox.append(li);
      logBox.classList.add('has');
      scrubber(goToTime, schedule);
      host.dataset.state = 'idle';
    } catch (e) {
      if (disposed) return;
      const text = `setActionsSchedule: ${messageOf(e)}`;
      log('setActionsSchedule', null, text, undefined);
      failed(text);
    } finally {
      if (!disposed) pending(-1);
    }
  };

  const scrubber = (
    goToTime: NonNullable<MountedGraphic['element']['goToTime']>,
    schedule: ScheduledAction[]
  ) => {
    const end =
      mod.until ?? Math.max(0, ...schedule.map((a) => a.timestamp)) + 1000;
    const range = el('input', 'scrub');
    range.type = 'range';
    const section = host.closest('section')?.querySelector('h2')
      ?.firstChild?.textContent;
    range.setAttribute(
      'aria-label',
      section ? `Graphic time: ${section}` : 'Graphic time'
    );
    range.min = '0';
    range.max = String(end);
    range.step = 'any';
    range.value = '0';
    const clock = el('span', 'timecode');
    bar.replaceChildren(range, clock);

    let wanted: number | null = null;
    let busy = false;
    const go = async () => {
      if (busy) return;
      busy = true;
      pending(1);
      while (wanted !== null && !disposed) {
        const t = wanted;
        wanted = null;
        clock.textContent = `${Math.round(t)} / ${end} ms`;
        range.style.setProperty('--at', String(t / end));
        try {
          const answer = await invoke(() => goToTime({ timestamp: t }));
          const { status, codeText, message, messageNote } = readStatus(answer);
          if (
            (status !== 200 || message !== undefined || messageNote) &&
            !disposed
          )
            log(
              'goToTime',
              status,
              `goToTime(${Math.round(t)}): ${codeText}`,
              message,
              messageNote
            );
        } catch (e) {
          if (!disposed)
            log(
              'goToTime',
              null,
              `goToTime(${Math.round(t)}): ${messageOf(e)}`,
              undefined
            );
        }
      }
      busy = false;
      if (!disposed) pending(-1);
    };
    const seek = (t: number) => {
      wanted = t;
      void go();
    };
    range.addEventListener('input', () => seek(Number(range.value)));
    seek(0);
  };

  function rebuild() {
    unmount(current);
    current = null;
    host.dataset.pending = '0';
    logBox.replaceChildren();
    logBox.classList.remove('has');
    mount();
  }

  mount();
  return {
    dispose() {
      disposed = true;
      round++;
      observer?.disconnect();
      unmount(current);
      current = null;
    },
  };
}
