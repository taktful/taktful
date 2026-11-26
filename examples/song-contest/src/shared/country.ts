import { html, preloadImage, type LoadBudget } from 'taktful';
import { countries, type Country } from './contest.ts';
import { flags } from './flags.ts';

/**
 * A country pill (`.pill` in tokens.css): the flag and the name. `show()`
 * writes both from the country alone, so a render that calls it leaves the
 * same page whatever was there before.
 */
export function countryPill() {
  const el = html`<div class="pill">
    <img class="flag" alt="" />
    <span class="name"></span>
  </div>` as HTMLDivElement;
  const flag = el.querySelector('img')!;
  const name = el.querySelector('span')!;
  return {
    el,
    flag,
    name,
    show(country: Country) {
      name.textContent = countries[country];
      showFlag(flag, country);
    },
  };
}

/** Point `img` at the country's flag, without reloading the same one. */
export function showFlag(img: HTMLImageElement, country: Country) {
  if (img.getAttribute('src') !== flags[country])
    img.setAttribute('src', flags[country]);
}

/**
 * Decode the flags before a render shows them; whether all are ready.
 * Within a load budget (`graphic.loadBudget`), if given one.
 */
export async function preloadFlags(
  list: Country[],
  signal: AbortSignal,
  budget?: LoadBudget
): Promise<boolean> {
  const ready = await Promise.all(
    [...new Set(list)].map((c) => preloadImage(flags[c], { signal, budget }))
  );
  return ready.every(Boolean);
}
