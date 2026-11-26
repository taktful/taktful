import type { PlayActionResult, ReturnPayload } from '@taktful/core';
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
   * For a demo that teaches a refusal: the answers it expects, by control
   * label. Every other answer must be 200.
   */
  expects?: Record<string, number>;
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

const messageOf = (e: unknown) => String((e as Error)?.message ?? e);

/**
 * Mounts the graphic and builds its controls. `data-state` is set once the
 * load has answered: `live`, or `error` with the error box and no controls.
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

  const log = (
    label: string,
    text: string,
    status: number | null,
    extra: Record<string, string> = {}
  ) => {
    const expected = expects[label] ?? 200;
    const li = el('li', status === expected ? undefined : 'err', text);
    li.dataset.action = label;
    if (status !== null) li.dataset.status = String(status);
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
    run(mounted.element)
      .then(
        (answer) => {
          if (mine !== round) return;
          const payload = answer as
            (ReturnPayload & Partial<PlayActionResult>) | undefined;
          const status = payload?.statusCode ?? 200;
          let text = `${method}: ${status}`;
          if (payload && 'currentStep' in payload)
            text += `, currentStep ${payload.currentStep}`;
          if (payload?.result !== undefined)
            text += `, result ${JSON.stringify(payload.result)}`;
          if (status !== 200 && payload?.statusMessage)
            text += ` (${payload.statusMessage})`;
          log(label, text, status, extra);
        },
        (e) => mine === round && log(label, `${method}: ${messageOf(e)}`, null)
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
    button('Play', () => call('Play', 'playAction', (g) => g.playAction({})));
    const data = mod.updates;
    if (data?.length)
      button('Update', () => {
        const next = data[updates++ % data.length];
        call('Update', 'updateAction', (g) => g.updateAction({ data: next }));
      });
    button('Stop', () => call('Stop', 'stopAction', (g) => g.stopAction({})));
    for (const [label, [id, payload]] of Object.entries(mod.actions ?? {}))
      button(label, () =>
        call(label, `customAction ${id}`, (g) =>
          g.customAction({ id, payload })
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
      call('Play', 'playAction', (g) => g.playAction({}), { autoplay: '' });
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
      renderType: 'realtime',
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
          const payload = mounted.loadResult as ReturnPayload | undefined;
          const status = payload?.statusCode ?? 200;
          log('load', `load: ${status}`, status);
          if (status !== 200) {
            failed(`load: ${status} ${payload?.statusMessage ?? ''}`.trim());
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
