import { utimesSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  PROBLEMS_EVENT,
  type ProblemsEvent,
  type ProblemsSnapshot,
} from '../src/dev-paths.ts';

// The dev harness at the root of `vite dev` on the fixture project (the
// `harness` project in playwright.config.ts).
const open = async (page: Page, query = '') => {
  await page.goto(`/${query}`);
  await expect(page.locator('.panel h1')).toBeVisible();
};
/** The newest call in the log, as its method and its result. */
const lastCall = (page: Page) => page.locator('.log li').first();
const expectCall = async (page: Page, method: string, ...parts: string[]) => {
  const call = lastCall(page);
  await expect(call.locator('code')).toContainText(`${method}(`);
  for (const part of parts) {
    await expect.poll(() => inFull(call)).toContain(part);
  }
  // Not a failure (a status of 300 or more), a throw or a missing method;
  // setActionsSchedule() resolves to nothing, as the spec has it.
  await expect(call).not.toHaveClass(/failed/);
};
/** A call and its answer, each as JSON on one line: opens it, if it isn't. */
const inFull = async (call: Locator) => {
  await call
    .locator('details')
    .evaluate((details: HTMLDetailsElement) => (details.open = true));
  const parts = await call.locator('pre').allTextContents();
  return parts
    .map((text) =>
      text === 'Nothing' ? '' : JSON.stringify(JSON.parse(text) as unknown)
    )
    .join(' ');
};
/**
 * An edit of the graphic shown, as far as the dev server can tell: the time
 * of its module changes. Of another, the page might not reload.
 */
async function edit(page: Page, graphic: string) {
  const module = new URL(
    `./fixture/src/${graphic}/graphic.ts`,
    import.meta.url
  );
  const reloaded = page.waitForEvent('load');
  const now = new Date();
  utimesSync(fileURLToPath(module), now, now);
  await reloaded;
}
const picker = (page: Page) =>
  page
    .locator('.panel')
    .getByRole('combobox', { name: 'Graphic', exact: true });
/** The graphics the picker lists. */
const options = (page: Page) => page.locator('.picker').getByRole('option');
async function pick(page: Page, id: string) {
  await picker(page).fill(id);
  await picker(page).press('Enter');
}
const button = (page: Page, name: string) =>
  page.locator('.panel').getByRole('button', { name, exact: true });
/** The dev server's answer: the problems and the warnings, by graphic. */
const checked = (
  problems: Record<string, string[]>,
  warnings: Record<string, string[]> = {}
): ProblemsSnapshot => ({
  // Newer than what the dev server sends meanwhile.
  revision: 1e6,
  graphics: Object.fromEntries(
    [...Object.keys(problems), ...Object.keys(warnings)].map((id) => [
      id,
      { problems: problems[id] ?? [], warnings: warnings[id] ?? [] },
    ])
  ),
});
const skipAnimation = (page: Page) =>
  page.locator('.panel').getByLabel('skipAnimation').check();

test('lists the graphics, and keeps the one picked in the URL', async ({
  page,
}) => {
  await open(page);
  await picker(page).click();
  // By id, not by folder: the banner's is src/promo/banner.
  await expect(options(page).locator('strong')).toHaveText([
    'banner',
    'blend',
    'board',
    'bobbin',
    'drift',
    'easel',
    'fills',
    'flick',
    'hush',
    'lag',
    'liar',
    'nudge',
    'pane',
    'photo',
    'pulse',
    'reel',
    'roster',
    'scrawl',
    'slate',
    'spool',
    'squeeze',
    'tally',
    'ticket',
    'veto',
  ]);
  await pick(page, 'board');
  await expect(page.locator('.panel h1')).toHaveText('Board');
  await expect(page).toHaveURL(/graphic=board/);
  await page.reload();
  await expect(page.locator('.panel h1')).toHaveText('Board');
});

test('the picker filters on id, name and folder, opens on "/", and counts the problems', async ({
  page,
}) => {
  await page.route('**/__taktful/problems', (route) =>
    route.fulfill({ json: checked({ board: ['no data', 'no step'] }) })
  );
  // Low, so the list scrolls down to the graphic shown; the panel must not.
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const popup = page.locator('.picker .popup');
  await expect(popup).toBeHidden();

  // From anywhere on the page, at the graphic shown.
  await page.keyboard.press('/');
  await expect(picker(page)).toBeFocused();
  await expect(picker(page)).toHaveValue('roster');
  await expect(options(page)).toHaveCount(24);
  await expect(popup.getByRole('option', { selected: true })).toContainText(
    'roster'
  );
  const board = popup.locator('[data-id="board"]');
  await expect(board.locator('.tag')).toHaveText('2 problems');
  await expect(popup.locator('.tag')).toHaveCount(1);
  // On top of the panel, and inside it, with the field above.
  await expect(picker(page)).toBeInViewport({ ratio: 1 });
  await expect(popup.getByRole('option', { selected: true })).toBeInViewport({
    ratio: 1,
  });
  const inside = await popup.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const around = el.closest('.panel')!.getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.bottom - 8);
    return (
      box.left >= around.left &&
      box.right <= around.right &&
      box.bottom <= innerHeight &&
      el.contains(at)
    );
  });
  expect(inside).toBe(true);

  // By folder: the banner's is src/promo/banner.
  await page.keyboard.type('promo');
  await expect(options(page).locator('strong')).toHaveText(['banner']);
  await expect(popup.getByRole('status')).toHaveText('1 of 24');
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(picker(page)).toHaveValue('roster');
  await expect(page.locator('.panel h1')).toHaveText('Roster');

  await page.keyboard.type('board');
  await page.keyboard.press('Enter');
  await expect(page.locator('.panel h1')).toHaveText('Board');
  await expect(page).toHaveURL(/graphic=board/);
  await expect(picker(page)).toBeFocused();

  // In a field, "/" is text.
  const text = page.locator('.panel .form input[type="text"]').first();
  await text.fill('1');
  await text.press('/');
  await expect(text).toHaveValue('1/');
  await expect(popup).toBeHidden();
});

test('a graphic the project does not have falls back to the first, with a note', async ({
  page,
}) => {
  await open(page, '?graphic=gone');
  await expect(page.locator('.panel h1')).toHaveText('Banner');
  // Still asked for, so a reload finds it once the project has it.
  await expect(page).toHaveURL(/graphic=gone/);
  const note = page.locator('.panel .note');
  await expect(note).toHaveText(
    'No graphic "gone" in this project. Showing banner.'
  );
  await expectCall(page, 'load');
  await pick(page, 'board');
  await expect(page.locator('.panel h1')).toHaveText('Board');
  await expect(note).toBeHidden();
  await expect(page).toHaveURL(/graphic=board/);
});

test('mounts a graphic from a nested folder', async ({ page }) => {
  // The banner is in src/promo/banner.
  const loaded = page.waitForResponse(/\/src\/promo\/banner\/graphic\.ts/);
  await open(page, '?graphic=banner');
  expect((await loaded).ok()).toBe(true);
  await expect(page.locator('.panel h1')).toHaveText('Banner');
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
});

test('the buttons that call the graphic are disabled until it is mounted', async ({
  page,
}) => {
  // The graphic's module held back: the panel is up, nothing is mounted.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/src\/board\/graphic\.ts(\?|$)/, async (route) => {
    await held;
    await route.continue();
  });
  await open(page, '?graphic=board');
  const actions = ['Play', 'Stop', 'Update', 'Flash'];
  for (const name of actions) await expect(button(page, name)).toBeDisabled();
  // Mounts the graphic, so it needs none.
  await expect(button(page, 'Reload')).toBeEnabled();

  release();
  await expectCall(page, 'load');
  for (const name of actions) await expect(button(page, name)).toBeEnabled();
});

test('play, update and stop reach the graphic and are logged', async ({
  page,
}) => {
  await open(page, '?graphic=board');
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction', '"currentStep":0');
  await expect(page.locator('.canvas [data-ref="score"]')).toHaveText('0');

  await page.locator('.field[data-key="score"] input').fill('3');
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"score":3');
  await expect(page.locator('.canvas [data-ref="score"]')).toHaveText('3');

  await button(page, 'Stop').click();
  await expectCall(page, 'stopAction');
});

test('a custom action sends what its payload form says', async ({ page }) => {
  await open(page, '?graphic=board');
  // Loaded first: a click before the graphic is mounted does nothing.
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
  await page
    .locator('.custom-action')
    .getByLabel('Team', { exact: true })
    .selectOption('away');
  await button(page, 'Flash').click();
  await expectCall(page, 'customAction', '"id":"flash"', '"team":"away"');
});

test('a reload Vite makes for an edit puts an on-air graphic back on air, without animating', async ({
  page,
}) => {
  await open(page, '?graphic=board');
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
  await edit(page, 'board');
  await expectCall(page, 'playAction', '"goto":0', '"skipAnimation":true');
  await expect(page.locator('.canvas .board')).toBeVisible();
});

test('a reload of its own, or picking the graphic again, loads it off air, and Play takes it (issue 1, item 113)', async ({
  page,
}) => {
  await open(page, '?graphic=board');
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction', '"currentStep":0');
  await page.reload();
  await expectCall(page, 'load');
  await expect(page.locator('.log li')).toHaveCount(1);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction', '"currentStep":0');
  await expect(page.locator('.canvas [data-ref="score"]')).toHaveText('0');

  // Away to another graphic and back, on air when it left.
  await pick(page, 'slate');
  await expect(page.locator('.panel h1')).toHaveText('Slate');
  await pick(page, 'board');
  await expect(page.locator('.panel h1')).toHaveText('Board');
  await expectCall(page, 'load');
  await button(page, 'Play').click();
  await expectCall(page, 'playAction', '"currentStep":0');
});

test('a number that is typed is there after a reload for an edit, also half of it', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const offset = page.locator('.panel').getByLabel('Offset', { exact: true });
  for (const [start, end, sent] of [
    ['-', '5', '-5'],
    ['1e', '3', '1000'],
  ] as const) {
    await offset.fill('');
    await offset.pressSequentially(start);
    await expect(offset).toHaveAttribute('aria-invalid', 'true');
    await edit(page, 'roster');
    await expect(offset).toHaveValue(start);
    await expect(offset).toHaveAccessibleDescription(/not a number/);
    await offset.press('End');
    await offset.pressSequentially(end);
    await edit(page, 'roster');
    await expect(offset).toHaveValue(
      start + end === '1e3' ? /^1(e3|000)$/ : '-5'
    );
    await expect(offset).not.toHaveAttribute('aria-invalid');
    await expectCall(page, 'load');
    await button(page, 'Update').click();
    await expectCall(page, 'updateAction', `"offset":${sent}`);
  }
});

test('a list, and an object in an object, are edited in the form and reach the graphic', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const form = page.locator('.panel .form');
  const status = form.getByRole('status');
  const shown = page.locator('.canvas .player');
  await expect(shown).toHaveText(['Kim (N) 12 80', 'Alex (S)']);

  // A cell of a row, and a row in a list in a row.
  const alex = form.getByRole('group', { name: 'Row 2 Alex', exact: true });
  await alex.getByLabel('Name', { exact: true }).fill('Robin');
  const robin = form.getByRole('group', { name: 'Row 2 Robin', exact: true });
  await robin.getByRole('button', { name: 'Add a row to goals' }).click();
  const goal = robin
    .getByRole('group', { name: 'goals', exact: true })
    .getByLabel('Row 1', { exact: true });
  await expect(goal).toBeFocused();
  await goal.fill('33');

  // Two levels down, in a <details>.
  const coach = form.getByRole('group', { name: 'Coach', exact: true });
  await coach.locator('summary').click();
  await coach.getByLabel('Town', { exact: true }).fill('Moss');
  await expect(coach.locator('.mark').first()).toHaveText('not sent');
  await goal.press('Control+Enter');
  await expectCall(page, 'updateAction', '"town":"Moss"');
  await expect(shown).toHaveText(['Kim (N) 12 80', 'Robin (S) 33']);
  await expect(page.locator('.canvas .coach')).toHaveText('Bo, Moss');
  await expect(coach.locator('.mark').first()).toBeHidden();
  await expect(status).toHaveText('');
});

test('Alt and an arrow key move a row of a list, which keeps the focus and its unfinished text', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const form = page.locator('.panel .form');
  const status = form.getByRole('status');
  const shown = page.locator('.canvas .player');
  const card = (name: string) => form.getByRole('group', { name, exact: true });

  const name = card('Row 2 Alex').getByLabel('Name', { exact: true });
  await name.click();
  await name.press('End');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(status).toContainText('Row 2 moved up.');
  const moved = card('Row 1 Alex').getByLabel('Name', { exact: true });
  await expect(moved).toBeFocused();
  // The caret too.
  await page.keyboard.type('a');
  // The card is named after what is typed.
  await expect(
    card('Row 1 Alexa').getByLabel('Name', { exact: true })
  ).toHaveValue('Alexa');
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"name":"Alexa"');
  await expect(shown).toHaveText(['Alexa (S)', 'Kim (N) 12 80']);

  // The innermost row: a goal of Kim's, half typed.
  const goals = card('Row 2 Kim').getByRole('group', {
    name: 'goals',
    exact: true,
  });
  await goals.getByLabel('Row 1', { exact: true }).fill('1e');
  await page.keyboard.press('Alt+ArrowDown');
  const goal = goals.getByLabel('Row 2', { exact: true });
  await expect(goal).toBeFocused();
  await expect(goal).toHaveValue('1e');
  await edit(page, 'roster');
  await expect(goal).toHaveValue('1e');
  await expect(goal).toHaveAttribute('aria-invalid', 'true');
  await goal.press('End');
  await goal.pressSequentially('1');
  await expectCall(page, 'load');
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"goals":[80,10]');
  await expect(shown).toHaveText(['Alexa (S)', 'Kim (N) 80 10']);
});

test('an example of the whole data fills the form, reaches the graphic, and is undone', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const form = page.locator('.panel .form');
  const status = form.getByRole('status');
  const shown = page.locator('.canvas .player');
  const title = form.getByLabel('Title', { exact: true });
  const menu = form.getByLabel('Example for the data', { exact: true });
  // Beside the buttons, inside the panel.
  const at = (await menu.boundingBox())!;
  const json = (await form
    .getByRole('button', { name: 'JSON', exact: true })
    .boundingBox())!;
  const head = (await form.boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(json.x + json.width);
  expect(at.y).toBeLessThan(json.y + json.height);
  expect(at.x + at.width).toBeLessThanOrEqual(head.x + head.width);

  await menu.selectOption('Cup final');
  await expect(status).toContainText('The example put in the data');
  await expect(title).toHaveValue('Cup final');
  await button(page, 'Update').click();
  await expect(shown).toHaveText(['Noor (W) 5']);
  await expect(page.locator('.canvas .coach')).toHaveText('Eli, Moss');

  // An Update ends the Undo of what it sent, so another pick.
  await page.getByLabel('Update on change').check();
  await menu.focus();
  await menu.selectOption('No squad yet');
  await expect(shown).toHaveCount(0);
  await button(page, 'Undo').click();
  await expect(title).toHaveValue('Cup final');
  await expect(shown).toHaveText(['Noor (W) 5']);
  await expect(menu).toBeFocused();
});

test('a row of a list is removed and brought back, and a list that is too long is refused', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const form = page.locator('.panel .form');
  const status = form.getByRole('status');
  const shown = page.locator('.canvas .player');
  const players = form.locator('.field[data-key="players"]');
  const cards = players.locator('.card');

  await button(page, 'Remove row 1').first().click();
  await expect(cards).toHaveCount(1);
  await button(page, 'Undo').click();
  await expect(cards).toHaveCount(2);
  await button(page, 'Remove row 1').first().click();
  await button(page, 'Update').click();
  await expect(shown).toHaveText(['Alex (S)']);

  // More than the list takes: kept whole in the form, and the graphic keeps
  // the last it took, and says so.
  await button(page, 'JSON of Players').click();
  const text = players.getByRole('textbox', { name: 'JSON of Players' });
  const [alex] = JSON.parse(await text.inputValue()) as unknown[];
  await text.fill(JSON.stringify([alex, alex, alex, alex]));
  await button(page, 'Apply the JSON of Players').click();
  await expect(cards).toHaveCount(4);
  await expect(players.getByText('4 rows · 0–3')).toHaveClass(/wrong/);
  await expect(button(page, 'Add a row to Players')).toBeDisabled();
  const problem = 'must have at most 3 items';
  await expect(players.locator('> .problem')).toHaveText(problem);
  await expect(players).toHaveAccessibleDescription(new RegExp(problem));
  await expect(form.locator('.counted-problems')).toContainText(
    'The graphic will keep its last good players'
  );
  await form.getByLabel('Title', { exact: true }).focus();
  await button(page, '1 problem').click();
  await expect(players).toBeFocused();
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction');
  await expect(status).toContainText('players must have at most 3 items');
  await expect(players.locator('.mark').first()).toHaveText('refused');
  await expect(players.locator('> .problem')).toHaveText(problem);
  await expect(shown).toHaveCount(1);
  await expect(cards).toHaveCount(4);
});

test('a list is a table once the panel is wide enough, and its cells reach the graphic', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const form = page.locator('.panel .form');
  const table = form.getByRole('table', { name: 'Staff', exact: true });
  const cell = (name: string) => table.getByLabel(name, { exact: true });
  const width = () =>
    page.locator('.panel').evaluate((el) => (el as HTMLElement).offsetWidth);
  await expect(form.getByRole('group', { name: 'Row 1 Ada' })).toBeVisible();
  await expect(table).toHaveCount(0);

  const handle = page.getByRole('separator', { name: 'Panel width' });
  const edge = (await handle.boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, 300);
  await page.mouse.down();
  await page.mouse.move(edge.x - 200, 300);
  await page.mouse.move(edge.x + edge.width / 2 - 360, 300);
  await page.mouse.up();
  expect(await width()).toBe(740);
  await expect(handle).toHaveAttribute('aria-valuenow', '740');
  await expect(table).toBeVisible();
  // All of it, with the row's "…", without a scrollbar of its own.
  expect(
    await table.evaluate((el) => {
      const box = el.parentElement!;
      return box.scrollWidth - box.clientWidth;
    })
  ).toBe(0);
  // A colour's text is all in view, beside the swatch.
  await expect(cell('Colour, row 1')).toHaveValue('#2dd17d');
  expect(
    await cell('Colour, row 1').evaluate(
      (el) => el.scrollWidth - el.clientWidth
    )
  ).toBe(0);
  await expect(table.getByRole('columnheader')).toHaveText([
    'Row',
    'Name',
    'Role',
    'Since',
    'Travels',
    'Colour',
    'Home · Town',
    'Home · Country',
    'Actions',
  ]);

  const shown = page.locator('.canvas .staff');
  await cell('Home · Town, row 2').fill('Malmö');
  await cell('Role, row 2').selectOption({ label: 'Coach' });
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"town":"Malmö"');
  await expect(shown).toHaveText(['Ada, coach, Hamar', 'Ben, coach, Malmö']);

  // The row moves, and the cell keeps the focus, the caret and its text.
  const since = cell('Since, row 2');
  await since.click();
  await since.pressSequentially('1e');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(cell('Since, row 1')).toBeFocused();
  await expect(cell('Since, row 1')).toHaveValue('1e');
  await page.keyboard.type('3');
  await button(page, 'Actions for row 1').last().click();
  await table.getByRole('button', { name: 'Duplicate row 1' }).click();
  await expect(cell('Since, row 2')).toHaveValue(/^1(e3|000)$/);
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"since":1000');
  await expect(shown).toHaveText([
    'Ben, coach, Malmö',
    'Ben, coach, Malmö',
    'Ada, coach, Hamar',
  ]);
});

test("an optional object in a table's row is unset from the row's menu, and comes back", async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  await button(page, 'Show Staff as a table').click();
  const form = page.locator('.panel .form');
  const table = form.getByRole('table', { name: 'Staff', exact: true });
  const cell = (name: string) => table.getByLabel(name, { exact: true });
  const unset = (row: number) =>
    table.getByRole('button', { name: `Unset Home, row ${row}`, exact: true });
  const shown = page.locator('.canvas .staff');
  await expect(unset(1)).toBeHidden();

  // From the row it has moved to.
  await button(page, 'Actions for row 2').last().click();
  await table.getByRole('button', { name: 'Move row 2 up' }).click();
  await expect(cell('Name, row 1')).toHaveValue('Ben');
  await expect(unset(1)).toHaveText('⊘ Home');
  await unset(1).click();
  await expect(cell('Home · Town, row 1')).toBeFocused();
  await expect(cell('Home · Town, row 1')).toHaveValue('');
  await expect(cell('Home · Town, row 2')).toHaveValue('Hamar');
  await expect(unset(1)).toBeHidden();
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"name":"Ben"');
  await expect(shown).toHaveText(['Ben, doctor, no home', 'Ada, coach, Hamar']);

  await button(page, 'Actions for row 1').last().click();
  await expect(unset(1)).toBeDisabled();
  await button(page, 'Undo').click();
  await expect(cell('Home · Town, row 1')).toHaveValue('Lund');
  await expect(unset(1)).toBeFocused();
  await button(page, 'Update').click();
  await expect(shown).toHaveText(['Ben, doctor, Lund', 'Ada, coach, Hamar']);
});

test('cells copied in a spreadsheet are pasted in a table, and undone, in one change', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  await button(page, 'Show Staff as a table').click();
  const form = page.locator('.panel .form');
  const table = form.getByRole('table', { name: 'Staff', exact: true });
  const cell = (name: string) => table.getByLabel(name, { exact: true });
  const paste = async (rows: string[][]) => {
    const text = rows.map((cells) => cells.join('\t')).join('\r\n') + '\r\n';
    await page.evaluate(
      (copied) => navigator.clipboard.writeText(copied),
      text
    );
    await page.keyboard.press('ControlOrMeta+V');
  };
  const shown = page.locator('.canvas .staff');

  await cell('Name, row 1').focus();
  const staff = [
    ['"Bo ""B"" Berg"', 'Doctor', '2020', 'TRUE'],
    ['Cy', 'coach', '2021', 'FALSE'],
    ['Di', 'Doctor', '2022', 'TRUE'],
  ];
  await paste(staff);
  await expect(cell('Travels, row 3')).toBeFocused();
  await expect(cell('Travels, row 3')).toBeChecked();
  await expect(cell('Travels, row 2')).not.toBeChecked();
  await expect(cell('Since, row 3')).toHaveValue('2022');
  await expect(cell('Home · Town, row 2')).toHaveValue('Lund');
  await expect(form.getByRole('status')).toContainText(
    '3 rows pasted, 1 of them new.'
  );
  await button(page, 'Undo').click();
  await expect(cell('Name, row 3')).toHaveCount(0);
  await expect(cell('Name, row 2')).toHaveValue('Ben');
  await expect(cell('Name, row 1')).toHaveValue('Ada');
  await expect(cell('Name, row 1')).toBeFocused();

  await paste(staff);
  // A new row has no colour yet, and the graphic refuses it without.
  await cell('Colour, row 3').fill('#112233');
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"since":2022');
  await expect(shown).toHaveText([
    /^Bo "B" Berg, doctor, Hamar$/,
    /^Cy, coach, Lund$/,
    /^Di, doctor, /,
  ]);

  // With the focus on a menu and on a box, which take no text themselves.
  await cell('Role, row 2').focus();
  await paste([['Doctor', '1999']]);
  await expect(cell('Since, row 2')).toBeFocused();
  await expect(cell('Since, row 2')).toHaveValue('1999');
  await cell('Travels, row 2').dblclick();
  await paste([['TRUE', '#112233', 'Oslo']]);
  await expect(cell('Travels, row 2')).toBeChecked();
  await expect(cell('Home · Town, row 2')).toHaveValue('Oslo');
  await button(page, 'Undo').click();
  await expect(cell('Travels, row 2')).not.toBeChecked();
  await expect(cell('Home · Town, row 2')).toHaveValue('Lund');
  // One cell is text like any other, at the caret.
  await cell('Name, row 2').press('End');
  await paste([['ril']]);
  await expect(cell('Name, row 2')).toHaveValue('Cyril');
});

test('the width of the panel, and Table or Cards, are kept over a reload', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  const form = page.locator('.panel .form');
  const table = form.getByRole('table', { name: 'Staff', exact: true });
  const handle = page.getByRole('separator', { name: 'Panel width' });
  await button(page, 'Show Staff as a table').click();
  await expect(table).toBeVisible();
  // Reached from the keyboard, the last cell of a table that scrolls is not
  // behind the "…" that stays in view.
  const last = table.getByLabel('Home · Country, row 1', { exact: true });
  await table.getByLabel('Home · Town, row 1', { exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(last).toBeFocused();
  const menu = button(page, 'Actions for row 1').last();
  const right = await last.evaluate((el) => el.getBoundingClientRect().right);
  expect(right).toBeLessThanOrEqual((await menu.boundingBox())!.x);

  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '396');
  await page.reload();
  await expect(table).toBeVisible();
  await expect(handle).toHaveAttribute('aria-valuenow', '396');
  await handle.dblclick();
  await expect(handle).toHaveAttribute('aria-valuenow', '380');
  await button(page, 'Show Staff as cards').click();
  await expect(table).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.panel h1')).toBeVisible();
  await expect(handle).toHaveAttribute('aria-valuenow', '380');
  // Still cards where the width alone gives a table, as in the case above.
  await handle.press('End');
  await expect(handle).toHaveAttribute('aria-valuenow', '1600');
  await expect(form.getByRole('group', { name: 'Row 1 Ada' })).toBeVisible();
  await expect(button(page, 'Show Staff as cards')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(table).toHaveCount(0);
});

test('a table wider than a narrow window scrolls by itself, not the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  await button(page, 'Show Staff as a table').click();
  const table = page.getByRole('table', { name: 'Staff', exact: true });
  await expect(table).toBeVisible();
  const hidden = (el: Element) => el.scrollWidth - el.clientWidth;
  const box = page.locator('.scroll', { has: table });
  expect(await box.evaluate(hidden)).toBeGreaterThan(0);
  expect(await page.locator('html').evaluate(hidden)).toBe(0);
});

test('Update on change sends what is typed once it rests, and is kept in the URL', async ({
  page,
}) => {
  await open(page, '?graphic=roster');
  await expectCall(page, 'load');
  await page.locator('.panel').getByLabel('Update on change').check();
  await expect(page).toHaveURL(/auto=1/);
  const title = page.locator('.panel').getByLabel('Title', { exact: true });
  // The caret of a field that gets the focus is at its start.
  await title.press('End');
  await title.pressSequentially(' A', { delay: 20 });
  await expectCall(page, 'updateAction', '"title":"Squad A"');
  await expect(page.locator('.canvas h1')).toHaveText('Squad A');
  await expect(page.locator('.log li')).toHaveCount(2);
  // The answer leaves the caret where it is.
  await expect(title).toBeFocused();
  await page.keyboard.type('B', { delay: 20 });
  await expectCall(page, 'updateAction', '"title":"Squad AB"');
  await expect(page.locator('.log li')).toHaveCount(3);
});

/** The field `key` of the schedule's action `index`. */
const scheduled = (page: Page, index: number, key: string) =>
  page
    .locator('.panel .field[data-key="schedule"]')
    .locator(`.field[data-key="${index}"]`)
    .locator(`.field[data-key="${key}"]`);

test('non-real time: the schedule is set, and the slider seeks it', async ({
  page,
}) => {
  await open(page, '?graphic=board&render=non-realtime');
  await expectCall(page, 'setActionsSchedule', '"timestamp":500');
  // Once the graphic has been sought to where the slider is.
  const slider = page.locator('.panel input[type="range"]');
  await expect(slider).toBeEnabled();
  const frame = () =>
    page.locator('.canvas .board').evaluate((el) => el.style.opacity);
  const seek = async (ms: number) => {
    await slider.evaluate((el, value) => {
      (el as HTMLInputElement).value = String(value);
      el.dispatchEvent(new Event('input'));
    }, ms);
    await expect(page.locator('.panel output')).toHaveText(`${ms} ms`);
  };
  // Before the play at 500 ms, then on air, then after the stop at 5000.
  await seek(0);
  const before = await frame();
  await seek(2000);
  await expect.poll(frame).toBe('1');
  await seek(8000);
  await expect.poll(frame).toBe(before);

  // With the stop later, it is on air there.
  const stop = scheduled(page, 1, 'timestamp').locator('input');
  await expect(stop).toHaveValue('5000');
  await stop.fill('9000');
  await button(page, 'Apply').click();
  await expectCall(page, 'setActionsSchedule', '"timestamp":9000');
  await expect.poll(frame).toBe('1');

  await page.reload();
  await expectCall(page, 'setActionsSchedule', '"timestamp":9000');
  await expect(stop).toHaveValue('9000');
});

test("non-real time: an action's params are edited in the form", async ({
  page,
}) => {
  await open(page, '?graphic=board&render=non-realtime');
  await expectCall(page, 'setActionsSchedule');
  await scheduled(page, 0, 'params').locator('summary').click();
  await scheduled(page, 0, 'goto').locator('input').fill('1');
  await button(page, 'Apply').click();
  await expectCall(
    page,
    'setActionsSchedule',
    '{"type":"playAction","params":{"goto":1}}'
  );

  await button(page, 'Add a row to Actions').click();
  await scheduled(page, 2, 'timestamp').locator('input').fill('2000');
  await scheduled(page, 2, 'type')
    .locator('select[data-part="control"]')
    .selectOption({ label: 'customAction' });
  await scheduled(page, 2, 'params').locator('summary').click();
  await scheduled(page, 2, 'id')
    .locator('select[data-part="control"]')
    .selectOption({ label: 'flash' });
  await scheduled(page, 2, 'payload')
    .locator('textarea')
    .fill('{ "team": "away" }');
  await expect(
    page.locator('.panel .field[data-key="schedule"]')
  ).toContainText('2000 ms · customAction flash');
  await button(page, 'Apply').click();
  await expectCall(
    page,
    'setActionsSchedule',
    '"timestamp":2000',
    '"id":"flash"',
    '"payload":{"team":"away"}'
  );
});

test('non-real time: a schedule of the wrong shape is an error in its form, and is not sent', async ({
  page,
}) => {
  await open(page, '?graphic=board&render=non-realtime');
  await expectCall(page, 'setActionsSchedule');
  const calls = await page.locator('.log li').count();
  await button(page, 'JSON of Actions').click();
  const schedule = page.getByRole('textbox', { name: 'JSON of Actions' });
  await schedule.fill('[{ "timestamp": "500" }]');
  await button(page, 'Apply').click();
  const status = page.locator('.panel .form').first().getByRole('status');
  await expect(status).toContainText('Not set: Entry 1: "timestamp"');
  // And at its field.
  await expect(schedule).toHaveAttribute('aria-invalid', 'true');
  await expect(schedule).toHaveAccessibleDescription(
    /timestamp must be number/
  );
  await expect(page.locator('.log li')).toHaveCount(calls);

  await schedule.fill('[]');
  await expect(status).not.toContainText('Not set');
  await expect(schedule).not.toHaveAttribute('aria-invalid', 'true');
  await button(page, 'Apply').click();
  await expectCall(page, 'setActionsSchedule', '"schedule":[]');
});

test('shows what the build would refuse, from the dev server', async ({
  page,
}) => {
  await page.route('**/__taktful/problems', (route) =>
    route.fulfill({
      json: checked({ board: ['the defaults do not match the schema: score'] }),
    })
  );
  await open(page, '?graphic=board');
  const problems = page.locator('.panel .problems');
  await expect(problems).toBeVisible();
  await expect(problems).toContainText('Would not build');
  await expect(problems).toContainText(
    'the defaults do not match the schema: score'
  );
  // Another graphic, without problems: hidden.
  await pick(page, 'banner');
  await expect(problems).toBeHidden();
});

test('an event of the dev server older than what the page has changes nothing', async ({
  page,
}) => {
  let send!: (event: ProblemsEvent) => void;
  // The dev server's own messages go through as they are.
  await page.routeWebSocket(/./, (socket) => {
    socket.connectToServer();
    send = (data) =>
      socket.send(
        JSON.stringify({ type: 'custom', event: PROBLEMS_EVENT, data })
      );
  });
  const now = checked({ board: ['the newer'] });
  await page.route('**/__taktful/problems', (route) =>
    route.fulfill({ json: now })
  );
  await open(page, '?graphic=board');
  const problems = page.locator('.panel .problems li');
  await expect(problems).toHaveText('the newer');
  await picker(page).click();
  const board = page.locator('.picker [data-id="board"]');
  const banner = page.locator('.picker [data-id="banner"]');

  const event = { warnings: [], id: 'board', name: 'Old', problems: ['older'] };
  send({ ...event, revision: now.revision - 1 });
  // One the page takes, after it: the one before has been handled.
  send({ ...event, revision: now.revision + 1, id: 'banner', name: 'New' });
  await expect(banner).toContainText('New');
  // Read once: a later message could put the name back while expect retries.
  expect(await board.locator('.about').textContent()).toBe('Board · src/board');
  expect(await problems.allTextContents()).toEqual(['the newer']);
  // The same with a newer revision is taken.
  send({ ...event, revision: now.revision + 2 });
  await expect(problems).toHaveText('older');
  await expect(board).toContainText('Old');
});

test('shows a warning of the dev server, and an error nothing caught in the log', async ({
  page,
}) => {
  const warning = 'the checker ignores schema.properties.score.contains';
  await page.route('**/__taktful/problems', (route) =>
    route.fulfill({ json: checked({}, { board: [warning] }) })
  );
  await open(page, '?graphic=board');
  await expectCall(page, 'load');
  const panel = page.locator('.panel');
  await expect(panel.locator('.warnings')).toBeVisible();
  await expect(panel.locator('.warnings')).toHaveText(/^\s*Warnings\s+the/);
  await expect(panel.locator('.warnings li')).toHaveText(warning);
  await expect(panel.locator('.problems')).toBeHidden();

  // Thrown in each of 5 frames, by no call.
  await page.evaluate(() => {
    let frames = 0;
    const frame = () => {
      if (++frames < 5) requestAnimationFrame(frame);
      throw new TypeError('no such ref');
    };
    requestAnimationFrame(frame);
  });
  const entries = panel.locator('.log li');
  await expect(entries.first()).toContainText('5 times');
  await expect(entries.first()).toHaveClass(/failed/);
  await expect(entries.first().locator('code')).toHaveText('page error');
  await expect(entries.first().locator('.result')).toHaveText(
    'TypeError: no such ref'
  );
  // The call before them is still there.
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(1)).toContainText('load(');
  await page.evaluate(() => void Promise.reject(new Error('no picture')));
  await expect(entries.first()).toContainText('page error');
  await expect(entries.first()).toContainText('Error: no picture');
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
  await expect(entries).toHaveCount(4);

  // Another graphic, without warnings; the log stays.
  await pick(page, 'banner');
  await expect(panel.locator('h1')).toHaveText('Banner');
  await expect(panel.locator('.warnings')).toBeHidden();
});

test('a call in the log opens, is marked by how it went, and is copied; an earlier update goes back in the form', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // It refuses another count on air.
  await open(page, '?graphic=veto');
  await expectCall(page, 'load');
  const entries = page.locator('.panel .log li');
  const form = page.locator('.panel .form').last();
  const count = form.getByLabel('Count', { exact: true });
  await count.fill('3');
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction');
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
  await count.fill('1');
  await button(page, 'Update').click();

  await expect(entries).toHaveCount(4);
  const refused = entries.first();
  await expect(refused).toHaveClass(/failed/);
  await expect(refused.locator('.outcome')).toHaveText('status 400');
  await expect(refused.locator('.result')).toHaveText('No new count on air');
  await expect(refused.locator('pre')).toHaveCount(0);
  await refused.locator('summary').click();
  await refused.getByRole('button', { name: 'Copy updateAction' }).click();
  await expect(refused.getByRole('status')).toHaveText('Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied)).toEqual({
    method: 'updateAction',
    params: { data: { count: 1 } },
  });

  const earlier = entries.nth(2);
  await earlier.locator('summary').click();
  const load = earlier.getByRole('button', {
    name: 'Load the data of updateAction',
  });
  await load.click();
  await expect(count).toHaveValue('3');
  const undo = form.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeInViewport();
  await undo.click();
  await expect(count).toHaveValue('1');

  // Text that is no number yet is not lost.
  await count.fill('1e');
  await load.click();
  await expect(form.locator('.status')).toContainText(
    'was not put in the form: Count: not a number'
  );
  await expect(count).toHaveValue('1e');

  // Loaded again, and sent.
  await count.fill('1');
  await load.click();
  await button(page, 'Update').click();
  await expect(entries).toHaveCount(5);
  await expectCall(page, 'updateAction', '"count":3');
});

test('shows the folders the dev server cannot list, with any graphic and with none', async ({
  page,
}) => {
  await page.route('**/__taktful/not-listed', (route) =>
    route.fulfill({
      json: [
        { folder: 'src/crash', kind: 'import', why: 'no data\n  at line 2' },
        {
          folder: 'src/twin',
          kind: 'collision',
          why: 'two graphics with id "board": src/board and src/twin',
        },
      ],
    })
  );
  const box = page.locator('.panel .not-listed');
  const shown = async () => {
    await expect(box).toBeVisible();
    await expect(box.locator('h3')).toHaveText([
      'Could not be imported',
      'Clash with another graphic',
    ]);
    await expect(box.locator('li')).toHaveText([
      'src/crash: no data at line 2',
      'src/twin: two graphics with id "board": src/board and src/twin',
    ]);
  };
  await open(page, '?graphic=board');
  await shown();
  await pick(page, 'banner');
  await expect(page.locator('.panel h1')).toHaveText('Banner');
  await shown();

  // None listed; then, once one is, that one, though the URL had none.
  // With a ?t= after an earlier test touched a module.
  const list = /virtual:taktful\/graphics(\?|$)/;
  await page.route(list, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: 'export default [];',
    })
  );
  await page.goto('/');
  await expect(page.locator('.panel')).toContainText('No graphics.');
  await shown();
  await page.unroute(list);
  await page.reload();
  await expect(page.locator('.panel h1')).toHaveText('Banner');
});

test('the picker and the problems stay when a manifest does not import', async ({
  page,
}) => {
  await page.route(/\/src\/board\/manifest\.ts(\?|$)/, (route) =>
    route.fulfill({ status: 500 })
  );
  await page.route('**/__taktful/problems', (route) =>
    route.fulfill({ json: checked({ board: ['no data'] }) })
  );
  await page.goto('/?graphic=board');
  const panel = page.locator('.panel');
  await expect(panel).toContainText('Cannot read the manifest of board');
  await expect(panel.locator('.problems')).toContainText('no data');
  await pick(page, 'banner');
  await expect(panel.locator('h1')).toHaveText('Banner');
  await expect(panel.locator('.problems')).toBeHidden();
});

test('a placeholder picture fills an image-path in an object, and loads', async ({
  page,
}) => {
  await open(page, '?graphic=photo');
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');

  // The menu of the whole object; its url has one of its own.
  const menu = page
    .locator('.panel')
    .getByLabel('Placeholder picture for picture');
  const served = page.waitForResponse(
    /\/__taktful\/placeholder\/1080x1350\.svg$/
  );
  await menu.selectOption('1080x1350');
  const picture = page.locator('.field[data-key="picture"]');
  const origin = new URL(page.url()).origin;
  const url = `${origin}/__taktful/placeholder/1080x1350.svg`;
  await expect(picture.locator('[data-key="url"] input')).toHaveValue(url);
  await expect(picture.locator('[data-key="alt"] input')).toHaveValue(
    'A placeholder'
  );
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', `"url":"${url}"`);

  const img = page.locator('.canvas img.photo');
  await expect(img).toHaveAttribute('src', url);
  const response = await served;
  expect(response.headers()['content-type']).toBe('image/svg+xml');
  await expect
    .poll(() =>
      img.evaluate((el: HTMLImageElement) =>
        el.complete ? [el.naturalWidth, el.naturalHeight] : []
      )
    )
    .toEqual([1080, 1350]);
});

test('a colour with alpha is all in view in a table at its least width', async ({
  page,
}) => {
  await open(page, '?graphic=photo');
  await expectCall(page, 'load');
  const table = page.getByRole('table', { name: 'Rings', exact: true });
  await table.evaluate((el: HTMLElement) => {
    el.style.width = el.style.minWidth;
  });
  expect(await table.evaluate((el: HTMLElement) => el.offsetWidth)).toBe(290);
  const colour = table.getByLabel('Colour, row 1', { exact: true });
  await expect(colour).toHaveValue('#00ddbbdd');
  expect(await colour.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0
  );
});

test('a placeholder picture stretches as a raster does, in an img of another aspect', async ({
  page,
}) => {
  await open(page, '?graphic=photo');
  const origin = new URL(page.url()).origin;
  // 800x450 in a 200x200 box: stretched, the top-left corner's red square
  // reaches the box's top; letterboxed, the box's top is empty.
  await page.evaluate((src) => {
    const img = document.createElement('img');
    img.id = 'stretch';
    img.src = src;
    img.style.cssText =
      'position:fixed;left:0;top:0;width:200px;height:200px;object-fit:fill;background:#fff;z-index:9';
    document.body.append(img);
    return img.decode();
  }, `${origin}/__taktful/placeholder/800x450.svg`);
  const shot = await page.locator('#stretch').screenshot();
  const [r, g, b] = await page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(img, 0, 0);
    // Inside the corner square, clear of its border and label.
    return [...context.getImageData(3, 29, 1, 1).data];
  }, shot.toString('base64'));
  // The corner's red (#e8473f), not the white behind a letterbox.
  expect(r).toBeGreaterThan(200);
  expect(g).toBeLessThan(120);
  expect(b).toBeLessThan(120);
});
