/**
 * The pages, in reading order, by part and group. Each slug is
 * pages/<slug>.html. The taktful part is about writing OGraf graphics; the
 * tempo part is tempo's own pages, under the groups they had before the site
 * covered all of taktful, with the same slugs.
 */
export type PartName = 'taktful' | 'tempo';

export interface NavPage {
  slug: string;
  title: string;
}

export interface NavGroup {
  group: string;
  pages: NavPage[];
}

export interface NavPart {
  part: PartName;
  groups: NavGroup[];
}

export const NAV: NavPart[] = [
  {
    part: 'taktful',
    groups: [
      {
        group: 'Getting started',
        pages: [{ slug: 'overview', title: 'Overview' }],
      },
    ],
  },
  {
    part: 'tempo',
    groups: [
      {
        group: 'Getting started',
        pages: [{ slug: 'introduction', title: 'Introduction' }],
      },
      {
        group: 'Animating',
        pages: [
          { slug: 'tweens', title: 'Tweens and targets' },
          { slug: 'properties', title: 'Properties and values' },
          { slug: 'tween-options', title: 'Tween options' },
          { slug: 'keyframes', title: 'Keyframes' },
          { slug: 'stagger', title: 'Stagger' },
          { slug: 'value-maps', title: 'Value maps' },
        ],
      },
      {
        group: 'Composing',
        pages: [
          { slug: 'timeline', title: 'Timeline' },
          { slug: 'combinators', title: 'Combinators' },
          { slug: 'precedence', title: 'Capture and precedence' },
        ],
      },
      {
        group: 'Easing',
        pages: [{ slug: 'easing', title: 'Easing' }],
      },
      {
        group: 'Playing',
        pages: [
          { slug: 'player', title: 'Player' },
          { slug: 'program', title: 'Program and export' },
          { slug: 'markers', title: 'Markers' },
          { slug: 'clock', title: 'Clocks and time' },
        ],
      },
      {
        group: 'Helpers',
        pages: [
          { slug: 'paths', title: 'Motion paths and drawing' },
          { slug: 'morph', title: 'Morph' },
          { slug: 'text', title: 'Text' },
          { slug: 'motion', title: 'Wiggle, noise and physics' },
          { slug: 'shader', title: 'Shader targets' },
        ],
      },
      {
        group: 'Reference',
        pages: [
          { slug: 'utilities', title: 'Utilities and errors' },
          { slug: 'api', title: 'API index' },
        ],
      },
    ],
  },
];

export interface Page extends NavPage {
  part: PartName;
  group: string;
}

export const PAGES: Page[] = NAV.flatMap(({ part, groups }) =>
  groups.flatMap(({ group, pages }) =>
    pages.map((page) => ({ ...page, part, group }))
  )
);

/** The page `#/` and unknown routes open. */
export const LANDING = 'overview';
