import { ografConformance } from 'taktful/conformance';
import { mount, type MountedGraphic } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';
import {
  madeUpSheet,
  standings,
  type Standings,
} from '../src/shared/contest.ts';

// The sheet in the manifest's defaults, and what each step shows.
const sheet = madeUpSheet();
const juryEnd = sheet.juries.length * 3;
const at = (reveal: number) => standings(sheet, reveal);

ografConformance(test, expect, 'scoreboard', {
  // How long an update takes depends on what the step shows.
  updateDurations: [
    // The first jury's 1 to 10 points, the caption swapped.
    { data: { reveal: 1 }, duration: 1110 },
    // Straight to the first jury added up: the rows move.
    { data: { reveal: 3 }, duration: 1150 },
  ],
});

/** Stand-in for the video feed, through the window. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

interface Shown {
  column: number;
  line: number;
  total: number;
  chip: number | undefined;
  current: boolean;
  done: boolean;
  winner: boolean;
}

/** What the board shows, by country, read from the page. */
const shown = (g: MountedGraphic) =>
  g.eval<Record<string, Shown>>('.board', (board) =>
    Object.fromEntries(
      [...board.querySelectorAll<HTMLElement>('.row')].map((row) => [
        row.dataset.country,
        {
          column: Number(row.style.getPropertyValue('--column')),
          line: Number(row.style.getPropertyValue('--line')),
          total: Number(row.querySelector('.total')!.textContent),
          chip: row.classList.contains('pending')
            ? Number(row.querySelector('.chip')!.textContent)
            : undefined,
          current: row.classList.contains('current'),
          done: row.classList.contains('done'),
          winner: row.classList.contains('winner'),
        },
      ])
    )
  );

/** What the board should show at a step, as `shown()` reads it. */
const expected = ({ rows }: Standings): Record<string, Shown> =>
  Object.fromEntries(
    rows.map((r) => [
      r.country,
      {
        column: Math.floor(r.place / Math.ceil(rows.length / 2)),
        line: r.place % Math.ceil(rows.length / 2),
        total: r.total,
        chip: r.pending,
        current: r.current,
        done: r.done,
        winner: r.winner,
      },
    ])
  );

test.describe('scoreboard', () => {
  test('a jury: its 1 to 10 points, its 12, then added up', async ({
    page,
  }) => {
    const g = await mount(page, 'scoreboard');
    await g.play({ skipAnimation: true });
    expect(await shown(g)).toEqual(expected(at(0)));
    expect(await g.text('.caption .title')).toBe('The juries');

    const jury = sheet.juries[0]!;
    expect(await g.update({ reveal: 1 })).toEqual({ statusCode: 200 });
    expect(await shown(g)).toEqual(expected(at(1)));
    expect((await shown(g))[jury.p10]!.chip).toBe(10);
    expect((await shown(g))[jury.p12]!.chip).toBeUndefined();
    expect(await g.text('.caption .title')).toBe('Norway');
    expect(await g.text('.caption .detail')).toBe('1st of 37 countries');

    await g.update({ reveal: 2 });
    expect((await shown(g))[jury.p12]!.chip).toBe(12);
    expect(
      await g.eval(`[data-country="${jury.p12}"]`, (row) =>
        row.classList.contains('twelve')
      )
    ).toBe(true);

    await g.update({ reveal: 3 });
    const board = await shown(g);
    expect(board).toEqual(expected(at(3)));
    expect(board[jury.p12]).toMatchObject({ column: 0, line: 0, total: 12 });
    // Once in place, the move lets go: what shows is the end of the take
    // under it, not an offset.
    expect(
      await g.eval(`[data-country="${jury.p12}"]`, (row) => row.style.translate)
    ).toBe('0px');
  });

  test('the televote, from the bottom of the board after the juries', async ({
    page,
  }) => {
    const g = await mount(page, 'scoreboard', { data: { reveal: juryEnd } });
    await backdrop(page);
    await g.play({ skipAnimation: true });
    const juries = at(juryEnd);
    const bottom = juries.rows.find((r) => r.place === juries.rows.length - 1)!;

    await g.update({ reveal: juryEnd + 1 });
    const televote = sheet.televote.find((t) => t.country === bottom.country)!;
    expect((await shown(g))[bottom.country]).toMatchObject({
      current: true,
      chip: televote.points,
      total: bottom.total,
    });
    expect(await g.text('.caption .title')).toBe('Televote');

    await g.update({ reveal: juryEnd + 2 });
    expect((await shown(g))[bottom.country]).toMatchObject({
      current: false,
      done: true,
      chip: undefined,
      total: bottom.total + televote.points,
    });
    expect(await shown(g)).toEqual(expected(at(juryEnd + 2)));

    await g.update({ reveal: juryEnd + 9 });
    // The board is the same every run, but Chromium rasters the edge of the
    // lit row's glow one of two ways, by how the frames of the moves fell
    // (3 or 4 pixels, more often on a slow machine); any other change
    // differs by far more.
    await expect(page).toHaveScreenshot('scoreboard-televote.png', {
      maxDiffPixels: 10,
    });
  });

  test('the winner, lit at the top', async ({ page }) => {
    const last = at(0).steps;
    const g = await mount(page, 'scoreboard', { data: { reveal: last - 1 } });
    await g.play({ skipAnimation: true });
    await g.update({ reveal: last });
    const board = await shown(g);
    expect(board).toEqual(expected(at(last)));
    const winner = Object.entries(board).find(([, r]) => r.winner)![0];
    expect(board[winner]).toMatchObject({ column: 0, line: 0 });
    expect(await g.text('.caption .detail')).toBe('Winner');
    expect(await g.opacity(`[data-country="${winner}"] .glow`)).toBe(1);
    // Past the last step is the last step.
    await g.update({ reveal: 999 });
    expect(await shown(g)).toEqual(expected(at(last)));
  });

  test('a sheet that cannot be right is refused', async ({ page }) => {
    const g = await mount(page, 'scoreboard', { data: { reveal: 3 } });
    await g.play({ skipAnimation: true });
    const juries = structuredClone(sheet.juries);
    juries[1]!.p12 = juries[1]!.from;
    const refused = (await g.update({ juries, reveal: 6 })) as {
      statusCode: number;
      statusMessage: string;
    };
    expect(refused.statusCode).toBe(400);
    expect(refused.statusMessage).toBe(
      'The jury of Spain gives its own country points'
    );
    // Refused, so the board stays as it was.
    expect(await shown(g)).toEqual(expected(at(3)));
  });
});
