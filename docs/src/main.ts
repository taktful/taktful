import './style.css';
import {
  mountDemo,
  mountFile,
  mountImage,
  mountRegion,
  mountSource,
  type Mounted,
} from './harness.ts';
import { highlight } from './highlight.ts';
import {
  inGraphic,
  LANDING,
  NAV,
  needsOf,
  PAGES,
  type Page,
  type PartName,
} from './nav.ts';

const pages = import.meta.glob<string>('../pages/*.html', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function pageHtml(slug: string): string | undefined {
  return pages[`../pages/${slug}.html`];
}

const nav = document.querySelector<HTMLElement>('#nav')!;
const content = document.querySelector<HTMLElement>('#content')!;
const toc = document.querySelector<HTMLElement>('#toc')!;
const filter = document.querySelector<HTMLInputElement>('#filter')!;

const products = document.querySelector<HTMLElement>('.products')!;
const tagline = document.querySelector<HTMLElement>('#tagline')!;
const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')!;
const pageBySlug = new Map(PAGES.map((p) => [p.slug, p]));
/** Each product's icon: a lower third, and a playhead. */
const ICONS: Record<PartName, string> = {
  taktful: '<path d="M1 3h14v6H1z"/><path d="M1 10h9v3H1z" opacity=".6"/>',
  tempo: '<path d="M3 1h10v5L9 10v5H7v-5L3 6z"/>',
};
let current: Page | undefined;
let mounted: Mounted[] = [];

function showProduct(part: PartName) {
  const root = document.documentElement;
  root.dataset.part = part;
  for (const link of products.querySelectorAll('a')) {
    if (link.dataset.part === part) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
  tagline.textContent =
    part === 'taktful'
      ? 'broadcast graphics on OGraf'
      : 'an animation engine for any web page';
  const colour = getComputedStyle(root).getPropertyValue('--plate').trim();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="${colour}">${ICONS[part]}</svg>`;
  icon.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  filter.placeholder = `Filter ${part} pages`;
  filter.setAttribute('aria-label', filter.placeholder);
  renderNav();
  document.getElementById('side')!.scrollTop = 0;
}

/** Section titles of every page, for the filter. */
const sectionIndex = new Map<string, { id: string; title: string }[]>();
for (const { slug } of PAGES) {
  const html = pageHtml(slug) ?? '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  sectionIndex.set(
    slug,
    [...doc.querySelectorAll('section[id] > h2')].map((h) => ({
      id: h.parentElement!.id,
      title: h.textContent ?? '',
    }))
  );
}

function renderNav() {
  const q = filter.value.trim().toLowerCase();
  const other: { slug: string; part: PartName }[] = [];
  nav.replaceChildren();
  for (const { part, groups } of NAV) {
    if (part !== current?.part && !q) continue;
    for (const group of groups) {
      const items: HTMLElement[] = [];
      for (const page of group.pages) {
        const sections = sectionIndex.get(page.slug) ?? [];
        const hits = q
          ? sections.filter((s) => s.title.toLowerCase().includes(q))
          : [];
        if (q && !page.title.toLowerCase().includes(q) && hits.length === 0)
          continue;
        if (part !== current?.part) {
          other.push({ slug: page.slug, part });
          continue;
        }
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `#/${page.slug}`;
        a.textContent = page.title;
        a.dataset.slug = page.slug;
        li.append(a);
        if (hits.length) {
          const sub = document.createElement('ul');
          for (const s of hits) {
            const sli = document.createElement('li');
            const sa = document.createElement('a');
            sa.href = `#/${page.slug}/${s.id}`;
            sa.textContent = s.title;
            sli.append(sa);
            sub.append(sli);
          }
          li.append(sub);
        }
        items.push(li);
      }
      if (!items.length) continue;
      const h = document.createElement('h3');
      h.textContent = group.group;
      const ul = document.createElement('ul');
      ul.append(...items);
      nav.append(h, ul);
    }
  }
  const first = other[0];
  if (first) {
    const link = document.createElement('a');
    link.className = 'other-part';
    link.href = `#/${first.slug}`;
    link.textContent = `${other.length} matching ${other.length === 1 ? 'page' : 'pages'} in ${first.part}`;
    nav.append(link);
  }
  markCurrent();
}

function markCurrent() {
  for (const a of nav.querySelectorAll<HTMLAnchorElement>('a[data-slug]')) {
    a.classList.toggle('current', a.dataset.slug === current?.slug);
  }
}

function route() {
  const [, slug = LANDING, section] =
    location.hash.match(/^#\/([\w-]+)(?:\/([\w-]+))?/) ?? [];
  // Only the site's own pages; anything else, `#/constructor` too, is the
  // landing page.
  const page = pageBySlug.get(slug) ?? pageBySlug.get(LANDING)!;
  const ready = page !== current ? show(page) : Promise.resolve();
  const scroll = () => {
    if (section) openSection(section);
    else window.scrollTo(0, 0);
  };
  scroll();
  // Demos and their code mount after the page, and move what is below
  // them; scroll again once they are in, unless the route has moved on.
  const gen = generation;
  const hash = location.hash;
  if (section)
    void ready.then(() => {
      if (gen === generation && location.hash === hash) scroll();
    });
}

const codes = (names: string[]) =>
  names.map((n) => `<code>${n}</code>`).join(', ');

/**
 * The line under a page's heading: what its code imports and, in the taktful
 * part, what a project needs for it, derived from the imports.
 */
function importsLine(page: Page): HTMLElement | null {
  if (!page.imports?.length) return null;
  const p = document.createElement('p');
  p.className = 'imports';
  let html = `Imports ${codes(page.imports)}.`;
  if (page.part === 'tempo') {
    const mapped = page.imports.flatMap((s) => inGraphic(s) ?? []);
    if (mapped.length) html += ` In a graphic: ${codes([...new Set(mapped)])}.`;
  } else {
    html += ` Needs ${codes(needsOf(page.imports))}.`;
    const adapter = page.imports.some((s) =>
      /^@taktful\/(gsap|waapi)-adapter$/.test(s)
    );
    if (adapter && !page.imports.includes('taktful'))
      html +=
        ' Beside tempo graphics, take core\'s names from <code>taktful</code> (<a href="#/packages/install">Packages</a>).';
  }
  p.innerHTML = html;
  return p;
}

/** Counts page changes, so a mount that finishes late knows it is stale. */
let generation = 0;

function show(page: Page): Promise<unknown> {
  const { slug, title, part } = page;
  const gen = ++generation;
  const loads: Promise<unknown>[] = [];
  for (const m of mounted) m.dispose();
  mounted = [];
  const previous = current;
  current = page;
  opened = undefined;
  if (previous?.part !== part) showProduct(part);
  else markCurrent();
  const html = pageHtml(slug);
  content.innerHTML =
    html ?? `<h1>${title}</h1><p>This page is not written yet.</p>`;
  const heading = content.querySelector('h1')!;
  heading.tabIndex = -1;
  if (previous && previous.part !== part) {
    setMenu(false);
    heading.focus({ preventScroll: true });
  }
  const line = importsLine(page);
  if (line) heading.after(line);
  for (const link of content.querySelectorAll<HTMLAnchorElement>(
    'a[href^="#/"]'
  )) {
    const target = pageBySlug.get(link.hash.split('/')[1]!);
    if (target && target.part !== part) link.classList.add('other-part');
  }
  // The suffix says which part of the site the page is in.
  document.title = `${title} · ${part}`;

  // Code written in the page itself. Shell, JSON, CSS and HTML blocks carry
  // data-lang and are shown as written; TypeScript is highlighted.
  for (const code of content.querySelectorAll<HTMLElement>('pre > code')) {
    const lang = code.dataset.lang ?? 'ts';
    if (lang === 'ts') code.innerHTML = highlight(code.textContent ?? '');
    code.parentElement!.classList.add('code');
  }
  for (const host of content.querySelectorAll<HTMLElement>('[data-demo]')) {
    const load = mountDemo(host, host.dataset.demo!).then(
      (m) => {
        if (gen === generation) mounted.push(m);
        else m.dispose();
      },
      (e) => {
        host.classList.add('demo');
        host.dataset.state = 'error';
        host.innerHTML = `<div class="demo-error">${String(e?.message ?? e)}</div>`;
      }
    );
    loads.push(load);
  }
  for (const host of content.querySelectorAll<HTMLElement>('[data-source]')) {
    loads.push(mountSource(host, host.dataset.source!));
  }
  for (const host of content.querySelectorAll<HTMLElement>('[data-file]')) {
    loads.push(mountFile(host, host.dataset.file!));
  }
  for (const host of content.querySelectorAll<HTMLElement>('[data-region]')) {
    loads.push(mountRegion(host, host.dataset.region!));
  }
  for (const img of content.querySelectorAll<HTMLImageElement>(
    'img[data-image]'
  )) {
    loads.push(mountImage(img, img.dataset.image!));
  }

  // Section anchors and the table of contents.
  toc.replaceChildren();
  const heads = content.querySelectorAll<HTMLElement>('section[id] > h2');
  if (heads.length) {
    const title = document.createElement('h3');
    title.textContent = 'On this page';
    const ul = document.createElement('ul');
    for (const h of heads) {
      const id = h.parentElement!.id;
      const link = document.createElement('a');
      link.href = `#/${slug}/${id}`;
      link.className = 'anchor';
      link.textContent = '#';
      h.append(link);
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = `#/${slug}/${id}`;
      a.textContent = h.firstChild?.textContent ?? '';
      li.append(a);
      ul.append(li);
    }
    toc.append(title, ul);
  }

  // Previous and next.
  const siblings = PAGES.filter((p) => p.part === part);
  const i = siblings.indexOf(page);
  const pager = document.createElement('nav');
  pager.className = 'pager';
  const prev = siblings[i - 1];
  const next = siblings[i + 1];
  pager.innerHTML =
    (prev
      ? `<a class="prev" href="#/${prev.slug}"><small>Previous</small>${prev.title}</a>`
      : '<span></span>') +
    (next
      ? `<a class="next" href="#/${next.slug}"><small>Next</small>${next.title}</a>`
      : '<span></span>');
  content.append(pager);
  markReading();
  return Promise.allSettled(loads);
}

/**
 * The section a link or the address opened, and its top in the window right
 * after the jump. It stays marked until a scroll moves it from there. The
 * reading line alone can't be trusted here: a short section near the page's
 * end never reaches the line, so the next one would be marked instead.
 */
let opened: { section: HTMLElement; top: number } | undefined;

function openSection(id: string) {
  const section = document.getElementById(id);
  if (!section) return;
  section.scrollIntoView();
  opened = { section, top: section.getBoundingClientRect().top };
  markReading();
}

/** Marks the section being read in the table of contents. */
function markReading() {
  const heads = [...content.querySelectorAll<HTMLElement>('section[id] > h2')];
  const root = document.documentElement;
  const room = root.scrollHeight - window.innerHeight;
  const atEnd = room > 0 && window.scrollY >= room - 1;
  // Just under where a section link puts a heading, below the header.
  const line = parseFloat(getComputedStyle(root).scrollPaddingTop) + 20;
  let reading: HTMLElement | undefined;
  if (opened) reading = heads.find((h) => h.parentElement === opened!.section);
  else if (atEnd) reading = heads.at(-1);
  else reading = heads.findLast((h) => h.getBoundingClientRect().top < line);
  const links = toc.querySelectorAll('a');
  heads.forEach((h, i) => {
    if (h === reading) links[i]?.setAttribute('aria-current', 'location');
    else links[i]?.removeAttribute('aria-current');
  });
}

filter.addEventListener('input', renderNav);
function clearFilter(event: MouseEvent) {
  if (!filter.value || !(event.target as Element).closest('a')) return;
  filter.value = '';
  renderNav();
}
products.addEventListener('click', clearFilter);
content.addEventListener('click', clearFilter);

// On a narrow screen the navigation is folded behind the Menu button.
const menu = document.querySelector<HTMLButtonElement>('#menu')!;
const setMenu = (open: boolean) => {
  document.body.classList.toggle('menu-open', open);
  menu.setAttribute('aria-expanded', String(open));
};
menu.addEventListener('click', () =>
  setMenu(!document.body.classList.contains('menu-open'))
);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('menu-open')) {
    e.preventDefault();
    setMenu(false);
    menu.focus();
  }
});
const closeOnLink = (e: MouseEvent) => {
  if ((e.target as Element).closest('a')) setMenu(false);
};
nav.addEventListener('click', closeOnLink);
products.addEventListener('click', closeOnLink);
window.addEventListener(
  'scroll',
  () => {
    // Opening a section scrolls too, and so does the browser when content
    // above it changes height. Neither moves the section in the window.
    if (opened) {
      const { top } = opened.section.getBoundingClientRect();
      if (Math.abs(top - opened.top) > 1) opened = undefined;
    }
    markReading();
  },
  { passive: true }
);
window.addEventListener('resize', () => {
  if (opened) openSection(opened.section.id);
  else markReading();
});
window.addEventListener('hashchange', route);
route();
