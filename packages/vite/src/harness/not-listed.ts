import { html } from '@taktful/core';
import {
  NOT_LISTED_EVENT,
  NOT_LISTED_PATH,
  type NotListed,
} from '../dev-paths.ts';

/**
 * The folders whose graphic the dev server can't list, and why: shown
 * whichever graphic is picked, and when there is none. The dev server lists
 * a graphic, and reloads the page, once its folder is mended.
 */
export const notListedBox = html`<section class="not-listed" hidden></section>`;

const titles = {
  import: 'Could not be imported',
  collision: 'Clash with another graphic',
} as const;

function show(all: NotListed[]) {
  notListedBox.hidden = all.length === 0;
  notListedBox.replaceChildren(
    html`<h2>Not listed</h2>`,
    ...(['import', 'collision'] as const).flatMap((kind) => {
      const some = all.filter((left) => left.kind === kind);
      if (some.length === 0) return [];
      return [
        html`<h3>${titles[kind]}</h3>`,
        html`<ul>
          ${some.map(({ folder, why }) => html`<li><strong>${folder}</strong>: ${why}</li>`)}
        </ul>`,
      ];
    })
  );
}

/** Set once an event has come: it is newer than what the fetch gets. */
let told = false;
import.meta.hot?.on(NOT_LISTED_EVENT, (all: NotListed[]) => {
  told = true;
  show(all);
});
void fetch(NOT_LISTED_PATH)
  .then((response) => response.json() as Promise<NotListed[]>)
  .then((all) => {
    if (!told) show(all);
  })
  .catch(() => {
    // Served by the plugin's dev server only.
  });
