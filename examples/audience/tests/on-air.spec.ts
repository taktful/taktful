import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

/** Stand-in for the video feed, so the white text shows. */
const grey = (page: Page) =>
  page.addStyleTag({ content: 'html, body { background: #666 !important; }' });

test('chat message, poll tag and poll result fit on air together', async ({
  page,
}) => {
  const tag = await mount(page, 'poll-tag', { data: { hold: 60_000 } });
  await grey(page);
  const result = await mount(page, 'poll-result', { append: true });
  const message = await mount(page, 'chat-message', { append: true });
  for (const g of [tag, result, message]) await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('all-on-air.png');
});

// When these graphics were animated with GSAP, which writes into the vars
// objects it is given, rest-state vars shared between graphics once made a
// graphic mounted after another's takeout skip its reset and show the first
// frame of its take. The rest state is the stylesheet now; this keeps it so.
test('a graphic mounted after another one took out starts hidden', async ({
  page,
}) => {
  const message = await mount(page, 'chat-message');
  await message.play();
  await message.stop();
  await message.dispose();
  const tag = await mount(page, 'poll-tag', { append: true });
  expect(await tag.eval('.box', (el) => getComputedStyle(el).visibility)).toBe(
    'hidden'
  );
});

// The quiz segment: the poll tag asks the chat to vote while the quiz shows
// the question and its alternatives, above the band left for subtitles.
test('the quiz with the poll tag inviting votes', async ({ page }) => {
  const tag = await mount(page, 'poll-tag', {
    data: { question: 'Which planet has the most moons?', hold: 60_000 },
  });
  await grey(page);
  const quiz = await mount(page, 'quiz', { append: true });
  await tag.play({ skipAnimation: true });
  await quiz.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('quiz-segment.png');
});
