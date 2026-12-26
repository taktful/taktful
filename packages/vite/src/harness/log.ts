import { html } from '@taktful/core';
import { messageOf, succeeded, type CallOutcome } from './call.ts';
import { COPIED, copyText } from './clipboard.ts';
import { smallButton } from './form/field.ts';
import { cutText } from './form/marks.ts';
import { getAt, isRecord, jsonText, parseJson } from './form/model.ts';

/** The most entries the log has: the oldest goes for a new one. */
const MOST = 50;

/** The text of a summary: more than its one line has room for. */
const LINE = 400;

export interface ValueText {
  text: string;
  /** Not for a value with a cycle or a BigInt in it: the text is String()'s. */
  isJson: boolean;
}

export function valueText(value: unknown): ValueText {
  try {
    return { text: JSON.stringify(value) ?? '', isJson: true };
  } catch {
    // From an element not built on taktful.
    return { text: String(value), isJson: false };
  }
}

const asJson = (value: unknown): string => valueText(value).text;

/** What was thrown: anything, though most often an Error. */
export const thrownText = (thrown: unknown) =>
  typeof thrown === 'object' && thrown !== null && !(thrown instanceof Error)
    ? asJson(thrown)
    : String(thrown);

interface Told {
  /** In a word or two, unless it is a success with nothing to tell. */
  mark?: string;
  text: string;
}

/** How a call went, for its line in the log. */
function told(outcome: CallOutcome): Told {
  if (!outcome.done) {
    if (outcome.kind === 'missing')
      return { mark: 'not implemented', text: '' };
    if (outcome.kind === 'not-mounted')
      return { mark: 'not mounted', text: '' };
    return { mark: 'threw', text: thrownText(outcome.error) };
  }
  const message = messageOf(outcome);
  const text = message ?? asJson(outcome.result);
  if (succeeded(outcome)) return { mark: message && 'message', text };
  const { statusCode } = outcome.result as { statusCode: unknown };
  return { mark: `status ${String(statusCode)}`, text };
}

/** How a call that failed without a message went, in one text. */
export function outcomeText(outcome: CallOutcome): string {
  if (outcome.done) return asJson(outcome.result);
  const { mark, text } = told(outcome);
  return [mark, text].filter(Boolean).join(' ');
}

export interface LoggedCall {
  /** The id of the graphic it was for. */
  graphic: string;
  /** Whether that graphic was left before it answered. */
  left?: boolean;
  method: string;
  /** Its params, from before the call: a graphic may change what it is given. */
  params: ValueText;
  outcome: CallOutcome;
  ms: number;
}

export interface CallLog {
  element: HTMLElement;
  call(call: LoggedCall): void;
  /**
   * Logs an error nothing caught, of the graphic or of the harness itself:
   * the page can't tell which. One that comes again, with the same text from
   * the same place (`from`), is counted in its entry, moved to the top, so a
   * graphic that throws in every frame doesn't push the calls out of the log.
   * The browser has each in the console, with its stack.
   */
  pageError(text: string, from: string): void;
  /** The graphic shown is another, or the panel's controls work again. */
  refresh(): void;
}

/**
 * The calls to the graphics, newest first, each a line that opens. One log for
 * all graphics.
 */
export function callLog(options: {
  /** The id of the graphic whose data form is shown. */
  shown(): string | undefined;
  /** Puts the data of an update or a load in that form. */
  loadData(data: Record<string, unknown>): void;
}): CallLog {
  const element = html`<ol class="log"></ol>`;
  const pageErrors = new WeakMap<Element, { key: string; times: number }>();
  /** For each entry that has been opened. */
  const refreshers = new WeakMap<Element, () => void>();

  function add(entry: HTMLElement) {
    element.prepend(entry);
    while (element.children.length > MOST) element.lastElementChild?.remove();
  }

  /** What an entry shows when it is opened, and how to refresh it. */
  function details({ graphic, method, params, outcome }: LoggedCall) {
    const given = params.isJson ? parseJson(params.text) : undefined;
    const text = jsonText({ method, params: given?.value });
    const said = html`<span class="hint" role="status"></span>`;
    const copy = smallButton('Copy', `Copy ${method} as JSON`, 'copy', () => {
      void copyText(text).then((how) => {
        said.textContent =
          how === COPIED && !params.isJson
            ? 'Copied without the params: they have no JSON'
            : how;
      });
    });
    const data = getAt(given?.value, ['data'])?.value;
    const isData = ['updateAction', 'load'].includes(method) && isRecord(data);
    const why = html`<span class="hint" hidden></span>`;
    const load = isData
      ? smallButton(
          'Load into the form',
          `Load the data of ${method} into the form`,
          'load',
          () => options.loadData(data)
        )
      : undefined;
    const refresh = () => {
      copy.disabled = false;
      if (!load) return;
      const shown = options.shown();
      load.disabled = shown !== graphic;
      why.textContent =
        shown === undefined ? 'A graphic is loading' : `Data of ${graphic}`;
      why.hidden = shown === graphic;
    };
    refresh();
    const answer = outcome.done
      ? jsonOrText(asJson(outcome.result))
      : thrownText(outcome.error);
    const body = html`<div class="opened">
      <div class="row">${copy}${load}${why}${said}</div>
      <pre class="given">${text}</pre>
      <p class="hint">${outcome.done ? 'Answer' : 'Error'}</p>
      <pre class="answer">${answer || 'Nothing'}</pre>
    </div>`;
    return { body, refresh };
  }

  return {
    element,
    call(call) {
      const { graphic, left, method, params, outcome, ms } = call;
      const { mark, text } = told(outcome);
      const failed = !succeeded(outcome);
      const name = left ? `${graphic}: ${method}` : method;
      const opens = html`<details>
        <summary>
          <code>${cutText(`${name}(${params.text})`, LINE)}</code>
          <span class="ms">${Math.round(ms)} ms</span>
          <span class="answered">
            ${mark && html`<span class=${`tag outcome ${failed ? 'wrong' : 'warning'}`}>${mark}</span>`}
            <span class="result">${cutText(text, LINE)}</span>
          </span>
        </summary>
      </details>` as HTMLDetailsElement;
      const entry = html`<li class=${failed ? 'failed' : ''}>${opens}</li>`;
      // Not before: there may be much of it, for each call.
      opens.addEventListener(
        'toggle',
        () => {
          const { body, refresh } = details(call);
          opens.append(body);
          refreshers.set(entry, refresh);
        },
        { once: true }
      );
      add(entry);
      if (!outcome.done && outcome.kind === 'threw') {
        console.error(outcome.error);
      }
    },
    pageError(text, from) {
      const key = JSON.stringify([text, from]);
      const last = [...element.children].find(
        (el) => pageErrors.get(el)?.key === key
      );
      const entry = (last ??
        html`<li class="failed page-error">
          <code>page error</code>
          <span class="ms"></span>
          <span class="result">${text}</span>
        </li>`) as HTMLElement;
      const times = (pageErrors.get(entry)?.times ?? 0) + 1;
      pageErrors.set(entry, { key, times });
      if (times > 1) entry.querySelector('.ms')!.textContent = `${times} times`;
      if (entry !== element.firstElementChild) add(entry);
    },
    refresh() {
      for (const entry of element.children) refreshers.get(entry)?.();
    },
  };
}

function jsonOrText(text: string): string {
  const parsed = parseJson(text);
  return parsed ? jsonText(parsed.value) : text;
}
