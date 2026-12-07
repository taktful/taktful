/**
 * The file `vite build` writes into the output folder beside the manifests:
 * each graphic built, by id, with its folder relative to the Vite root, with
 * forward slashes (`src/news/score`), however the plugin found it (the
 * `graphics` option or the search under `src/`). `ografThumbnail()` reads it
 * for its default file. Not part of OGraf: a renderer reads the
 * `.ograf.json` files.
 */
export const GRAPHIC_LIST = 'taktful-graphics.json';

/** What GRAPHIC_LIST holds, sorted by id. */
export interface GraphicList {
  graphics: { id: string; folder: string }[];
}
