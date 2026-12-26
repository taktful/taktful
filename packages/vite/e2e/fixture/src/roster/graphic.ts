import { html, ografElement } from '@taktful/core';
import descriptor from './manifest.ts';

export default ografElement(descriptor, {
  styles:
    '.roster { position: absolute; top: 96px; left: 96px; color: #fff; background: #111; }',
  url: import.meta.url,
  setup(graphic) {
    const roster = html`<div class="roster"></div>`;
    graphic.stage.append(roster);
    return {
      render({ title, offset, note, coach, players, staff }) {
        roster.style.marginTop = `${offset}px`;
        roster.replaceChildren(
          html`<h1>${title}</h1>`,
          html`<p class="note">${note}</p>`,
          html`<p class="coach">${coach.name}, ${coach.from.town}</p>`,
          ...players.map(
            ({ name, club, goals }) =>
              html`<p class="player">
                ${name} (${club.short}) ${goals.join(' ')}
              </p>`
          ),
          ...staff.map(
            ({ name, role, home = { town: 'no home' } }) =>
              html`<p class="staff">${name}, ${role}, ${home.town}</p>`
          )
        );
      },
    };
  },
});
