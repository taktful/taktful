// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterGraphics, graphicPicker } from '../../src/harness/picker.ts';

const graphics = [
  { id: 'banner', name: 'Promo banner', folder: 'src/promo/banner' },
  { id: 'score', name: 'Score', folder: 'src/football/score' },
  { id: 'score-bug', name: 'Clock', folder: 'src/football/bug' },
  { id: 'table', name: 'League Table', folder: 'src/table' },
];

describe('filterGraphics', () => {
  const ids = (query: string) =>
    filterGraphics(graphics, query).map(({ id }) => id);

  it('finds in the id, the name and the folder, whatever the case', () => {
    expect(ids('SCORE-')).toEqual(['score-bug']);
    expect(ids('clock')).toEqual(['score-bug']);
    expect(ids('Football')).toEqual(['score', 'score-bug']);
    expect(ids('football/score')).toEqual(['score']);
    expect(ids('nothing')).toEqual([]);
  });

  it('asks for every word, in any order and any of the three', () => {
    expect(ids('clock  football')).toEqual(['score-bug']);
    expect(ids('league score')).toEqual([]);
    // Not from the end of one into the next.
    expect(ids('bannerpromo')).toEqual([]);
  });

  it('finds all, in the order given, without a word', () => {
    expect(ids('')).toEqual(graphics.map(({ id }) => id));
    expect(ids('  ')).toEqual(graphics.map(({ id }) => id));
  });
});

describe('graphicPicker', () => {
  let current: string;
  let problems: Record<string, number>;
  let picker: ReturnType<typeof graphicPicker>;
  const onPick = vi.fn((id: string) => {
    current = id;
  });
  const $ = <T extends HTMLElement>(selector: string) =>
    document.querySelector<T>(selector)!;
  const input = () => $<HTMLInputElement>('[role="combobox"]');
  const isOpen = () => {
    const open = !$('.popup').hidden;
    expect(input().getAttribute('aria-expanded')).toBe(String(open));
    return open;
  };
  const listed = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (el) => el.dataset.id
    );
  /** The one Enter picks, as a screen reader is told. */
  const active = () => {
    const id = input().getAttribute('aria-activedescendant');
    const el = id === null ? null : document.getElementById(id);
    expect($('[aria-selected="true"]')).toBe(el);
    return el?.dataset.id;
  };
  const type = (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event('input', { bubbles: true }));
  };
  /** Whether the key was left to the browser. */
  const press = (
    key: string,
    on: Element = input(),
    init: KeyboardEventInit = {}
  ) =>
    on.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        composed: true,
        ...init,
      })
    );

  beforeEach(() => {
    current = 'score';
    problems = {};
    onPick.mockClear();
    picker = graphicPicker(graphics, {
      current: () => current,
      problems: (id) => problems[id] ?? 0,
      onPick,
    });
    document.body.replaceChildren(picker.element);
  });
  afterEach(() => document.body.replaceChildren());

  it('shows the graphic shown, and opens on all of them at that one', () => {
    expect(input().value).toBe('score');
    input().focus();
    expect(isOpen()).toBe(false);
    input().click();
    expect(isOpen()).toBe(true);
    expect(listed()).toEqual(['banner', 'score', 'score-bug', 'table']);
    expect(active()).toBe('score');
    expect($('[aria-current]').dataset.id).toBe('score');
    expect($('[role="status"]').textContent).toBe('4 of 4');
    expect($('[data-id="banner"] .about').textContent).toBe(
      'Promo banner · src/promo/banner'
    );
  });

  it('filters on what is typed, at an id typed in full or else the first', () => {
    type('football');
    expect(listed()).toEqual(['score', 'score-bug']);
    expect(active()).toBe('score');
    expect($('[role="status"]').textContent).toBe('2 of 4');
    type('table');
    expect(active()).toBe('table');
    type('nothing');
    expect(active()).toBeUndefined();
    expect($('[role="status"]').textContent).toBe('No graphic matches');
    press('Enter');
    expect(onPick).not.toHaveBeenCalled();
    expect(isOpen()).toBe(true);
  });

  it('picks with the arrow keys and Enter, round the ends', () => {
    press('ArrowDown');
    expect(active()).toBe('score');
    press('ArrowUp');
    press('ArrowUp');
    expect(active()).toBe('table');
    press('ArrowDown');
    expect(active()).toBe('banner');
    expect(press('Enter')).toBe(false);
    expect(onPick.mock.calls).toEqual([['banner']]);
    expect(isOpen()).toBe(false);
    expect(input().value).toBe('banner');
  });

  it('picks with a click, and keeps the focus', () => {
    input().focus();
    input().click();
    const option = $('[data-id="table"]');
    const down = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    });
    expect(option.dispatchEvent(down)).toBe(false);
    option.click();
    expect(onPick.mock.calls).toEqual([['table']]);
    expect(isOpen()).toBe(false);
  });

  it('closes on Escape and when left, with the graphic shown again', () => {
    for (const close of [
      () => press('Escape'),
      () => input().dispatchEvent(new Event('blur')),
    ]) {
      type('tab');
      close();
      expect(isOpen()).toBe(false);
      expect(input().value).toBe('score');
    }
    expect(onPick).not.toHaveBeenCalled();
  });

  it('leaves Enter to the text being composed', () => {
    type('table');
    expect(press('Enter', input(), { isComposing: true })).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('counts the problems, and again as they change while it is open', () => {
    problems = { banner: 1, table: 3 };
    type('b');
    const counts = () =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('.tag')].map((el) => [
          el.closest('li')!.dataset.id,
          el.textContent.trim().replace(/\s+/g, ' '),
        ])
      );
    expect(counts()).toEqual({ banner: '1 problem', table: '3 problems' });
    press('ArrowDown');
    expect(active()).toBe('score');
    problems = { table: 2 };
    picker.refresh();
    expect(counts()).toEqual({ table: '2 problems' });
    // What is typed and the place in the list stay.
    expect(input().value).toBe('b');
    expect(active()).toBe('score');
  });

  describe('"/"', () => {
    const add = (el: HTMLElement) => {
      document.body.append(el);
      return el;
    };
    const make = (tag: string, props: object = {}) =>
      add(Object.assign(document.createElement(tag), props));

    it('opens it from the page, a button or a checkbox', () => {
      for (const el of [
        document.body,
        make('button'),
        make('input', { type: 'checkbox' }),
      ]) {
        // Shift with it on some keyboards.
        expect(press('/', el, { shiftKey: true })).toBe(false);
        expect(isOpen()).toBe(true);
        expect(document.activeElement).toBe(input());
        input().blur();
        expect(isOpen()).toBe(false);
      }
    });

    it('is text in a field, in a shadow root too', () => {
      const inShadow = document.createElement('input');
      make('div').attachShadow({ mode: 'open' }).append(inShadow);
      for (const el of [
        make('input', { type: 'text' }),
        make('input', { type: 'number' }),
        make('textarea'),
        make('select'),
        inShadow,
      ]) {
        expect(press('/', el)).toBe(true);
        expect(isOpen()).toBe(false);
      }
    });

    it('opens it from its own field, and is text there once it is open', () => {
      input().focus();
      expect(press('/')).toBe(false);
      expect(isOpen()).toBe(true);
      type('football');
      expect(press('/')).toBe(true);
      expect(listed()).toEqual(['score', 'score-bug']);
    });

    it('is left alone with Ctrl, when something else took it, and once the picker is gone', () => {
      expect(press('/', document.body, { ctrlKey: true })).toBe(true);
      const button = make('button');
      button.addEventListener('keydown', (event) => event.preventDefault());
      press('/', button);
      expect(isOpen()).toBe(false);
      picker.element.remove();
      expect(press('/', document.body)).toBe(true);
    });
  });
});
