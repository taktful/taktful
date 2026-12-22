import { loadFont, type LoadBudget } from 'taktful';
// Emitted into assets/ by the build and loaded relative to the module.
import outfitUrl from '@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2?url';

/** Outfit, variable in weight (100-900), Latin subset. */
export const FONT_FAMILY = 'taktful Outfit';

/** Within a load budget (`graphic.loadBudget`), if given one. */
export function loadOutfit(budget?: LoadBudget): Promise<FontFace | undefined> {
  return loadFont({
    family: FONT_FAMILY,
    url: outfitUrl,
    descriptors: { weight: '100 900' },
    budget,
  });
}
