import { loadFont } from 'taktful';
// Emitted next to the graphics by the build; the URL is resolved relative to
// the module at run time, so the folder works wherever it is served from.
import openSansUrl from '@fontsource-variable/open-sans/files/open-sans-latin-wdth-normal.woff2?url';

/**
 * Open Sans, variable in weight (300-800) and width (75-100%), Latin subset,
 * which covers the Western European languages. Registered under a family name of our own, since
 * `document.fonts` is shared by every graphic on the renderer's page.
 */
export const FONT_FAMILY = 'taktful Open Sans';

export function loadOpenSans(): Promise<FontFace | undefined> {
  return loadFont({
    family: FONT_FAMILY,
    url: openSansUrl,
    descriptors: { weight: '300 800', stretch: '75% 100%' },
  });
}
