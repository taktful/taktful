import { html } from '@taktful/core';

/** What the picker shows of a graphic, known without importing it. */
export interface Listed {
  id: string;
  name: string;
  /** As the project names it: src/news/score. */
  folder: string;
}

/**
 * The graphics that have every word of `query` in their id, name or folder,
 * whatever the case, in the order given.
 */
export function filterGraphics<T extends Listed>(
  graphics: readonly T[],
  query: string
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return graphics.filter(({ id, name, folder }) => {
    const text = [id, name, folder].join('\n').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Whether a key pressed in `target` is typed into it. */
const isTyping = (target: EventTarget | undefined) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches(
      'textarea, select, input:not([type="checkbox"], [type="range"], [type="color"])'
    ));

/**
 * The menu of the graphics, a combobox: a field with the id of the graphic
 * shown, which filters the list below it while typed in. `/` opens it from
 * anywhere on the page but a field.
 */
export function graphicPicker(
  graphics: readonly Listed[],
  {
    current,
    problems,
    onPick,
  }: {
    /** The id of the graphic shown. */
    current: () => string;
    /** How many problems a graphic has. */
    problems: (id: string) => number;
    onPick: (id: string) => void;
  }
) {
  const input = html`<input
    id="graphic-picker"
    type="text"
    role="combobox"
    aria-autocomplete="list"
    aria-controls="graphic-list"
    aria-expanded="false"
    aria-keyshortcuts="/"
    autocomplete="off"
    spellcheck="false"
  />` as HTMLInputElement;
  const list = html`<ul
    id="graphic-list"
    role="listbox"
    aria-label="Graphics"
  ></ul>`;
  const count = html`<p class="hint" role="status"></p>`;
  const popup = html`<div class="popup" hidden>${list}${count}</div>`;
  const element = html`<div class="picker">
    <label for="graphic-picker">Graphic</label>
    <kbd aria-hidden="true">/</kbd>
    ${input} ${popup}
  </div>`;

  let query = '';
  let found: Listed[] = [];
  /** The one Enter picks, by its place in `found`; -1 for none. */
  let active = -1;
  const isOpen = () => !popup.hidden;

  function setActive(index: number) {
    active = index;
    for (const [i, option] of [...list.children].entries()) {
      option.setAttribute('aria-selected', String(i === active));
    }
    const option = list.children[active];
    if (!option) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    input.setAttribute('aria-activedescendant', option.id);
    // Not scrollIntoView(), which scrolls the panel too, the field away.
    const box = list.getBoundingClientRect();
    const { top, bottom } = option.getBoundingClientRect();
    if (top < box.top) list.scrollTop -= box.top - top;
    else if (bottom > box.bottom) list.scrollTop += bottom - box.bottom;
  }

  function showList() {
    found = filterGraphics(graphics, query);
    list.replaceChildren(
      ...found.map(({ id, name, folder }, i) => {
        const wrong = problems(id);
        const option = html`<li
          id=${`graphic-option-${i}`}
          role="option"
          data-id=${id}
        >
          <strong>${id}</strong>
          ${
            wrong > 0 &&
            html`<span class="tag wrong">
              ${wrong} ${wrong === 1 ? 'problem' : 'problems'}
            </span>`
          }
          <span class="about">${name} · ${folder}</span>
        </li>`;
        if (id === current()) option.setAttribute('aria-current', 'true');
        option.addEventListener('click', () => pick(id));
        return option;
      })
    );
    count.textContent =
      found.length === 0
        ? 'No graphic matches'
        : `${found.length} of ${graphics.length}`;
  }

  /** Opens the list, if it is not, on what `text` finds. */
  function show(text: string) {
    const opens = !isOpen();
    query = text;
    popup.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    showList();
    // Below the canvas in a narrow window, the list can end under its edge.
    if (opens && popup.getBoundingClientRect().bottom > innerHeight) {
      element.scrollIntoView({ block: 'start' });
    }
  }

  /** Shows all of them, at the one shown, for what is typed to filter. */
  function open() {
    show('');
    input.select();
    setActive(found.findIndex(({ id }) => id === current()));
  }

  function close() {
    popup.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    input.value = current();
  }

  function pick(id: string) {
    onPick(id);
    close();
    // So what is typed next takes its place.
    input.select();
  }

  input.addEventListener('input', () => {
    show(input.value);
    // An id typed in full, before those that only hold it.
    const exact = found.findIndex(({ id }) => id === query.trim());
    setActive(exact >= 0 ? exact : found.length > 0 ? 0 : -1);
  });
  input.addEventListener('click', () => {
    if (!isOpen()) open();
  });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      if (!isOpen()) open();
      else if (found.length > 0) {
        const from = active < 0 && step < 0 ? 0 : active;
        setActive((from + step + found.length) % found.length);
      }
    } else if (event.key === '/' && !isOpen()) {
      open();
    } else if (event.key === 'Enter' && isOpen()) {
      const chosen = found[active];
      if (chosen) pick(chosen.id);
    } else if (event.key === 'Escape' && isOpen()) {
      close();
      input.select();
    } else {
      return;
    }
    event.preventDefault();
  });
  // The field keeps the focus, also while the list is scrolled.
  popup.addEventListener('mousedown', (event) => event.preventDefault());

  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Into the graphic's shadow root too, when it is open.
    if (!input.isConnected || isTyping(event.composedPath()[0])) return;
    event.preventDefault();
    input.focus();
    open();
  });

  close();
  return {
    element,
    /** Shows the names and problems as they are now. */
    refresh() {
      if (!isOpen()) return;
      const at = found[active]?.id;
      showList();
      setActive(found.findIndex(({ id }) => id === at));
    },
  };
}
