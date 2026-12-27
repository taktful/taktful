import { loadFont } from 'taktful';
// Emitted into assets/ by the build and loaded relative to the module.
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';

/** Inter, variable in weight (100-900), Latin subset. */
export const FONT_FAMILY = 'taktful Inter';

export function loadInter(): Promise<FontFace | undefined> {
  return loadFont({
    family: FONT_FAMILY,
    url: interUrl,
    descriptors: { weight: '100 900' },
  });
}
