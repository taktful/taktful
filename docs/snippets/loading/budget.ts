import { loadBudget, loadFont, preloadImage } from 'taktful';

// Outside a graphic, such as on a page that shows several: one budget for a
// font and an image, so their waits don't add up.
export async function warmUp(fontUrl: string, imageUrl: string) {
  const budget = loadBudget(2500);
  await loadFont({ family: 'Show Inter', url: fontUrl, budget });
  const ready = await preloadImage(imageUrl, { budget });
  budget.end();
  return ready;
}
