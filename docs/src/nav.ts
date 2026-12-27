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
  /**
   * The bare specifiers the page's shown code imports, in the line under its
   * heading; the page test checks them against the code. null for a page
   * that compares or lists, and shows no line.
   */
  imports: string[] | null;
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
        pages: [
          { slug: 'overview', title: 'Overview', imports: null },
          {
            slug: 'first-graphic',
            title: 'Your first graphic',
            imports: [
              '@playwright/test',
              'taktful',
              'taktful/conformance',
              'taktful/schema',
              'taktful/testing',
              'taktful/vite',
              'vite',
            ],
          },
          { slug: 'examples', title: 'Examples', imports: null },
        ],
      },
      {
        group: 'Graphics',
        pages: [
          {
            slug: 'manifest',
            title: 'The manifest',
            imports: ['taktful/schema'],
          },
          {
            slug: 'hooks',
            title: 'Setup and hooks',
            imports: ['taktful', 'taktful/schema'],
          },
          {
            slug: 'loading',
            title: 'Data, fonts, images and video',
            imports: ['taktful', 'taktful/schema'],
          },
          {
            slug: 'non-real-time',
            title: 'Non-real time',
            imports: ['taktful'],
          },
          {
            slug: 'sharing',
            title: 'Sharing between graphics',
            imports: ['taktful'],
          },
          {
            slug: 'build',
            title: 'Build and dev server',
            imports: ['taktful/vite', 'vite'],
          },
        ],
      },
      {
        group: 'Animation engines',
        pages: [
          { slug: 'engines', title: 'Choosing an engine', imports: null },
          {
            slug: 'tempo-graphics',
            title: 'tempo graphics',
            imports: ['taktful', 'taktful/schema'],
          },
          {
            slug: 'porting',
            title: 'Porting from GSAP, anime.js and lit',
            imports: ['taktful'],
          },
          {
            slug: 'gsap',
            title: 'GSAP graphics',
            imports: [
              '@taktful/core',
              '@taktful/gsap-adapter',
              '@taktful/schema',
              '@taktful/vite',
              'gsap',
              'vite',
            ],
          },
          {
            slug: 'waapi',
            title: 'Web Animations graphics',
            imports: [
              '@taktful/core',
              '@taktful/vite',
              '@taktful/waapi-adapter',
              'vite',
            ],
          },
          {
            slug: 'no-library',
            title: 'No animation library',
            imports: [
              '@taktful/core',
              '@taktful/schema',
              '@taktful/vite',
              'vite',
            ],
          },
        ],
      },
      {
        group: 'Testing',
        pages: [
          {
            slug: 'testing',
            title: 'Testing graphics',
            imports: [
              '@playwright/test',
              'taktful/conformance',
              'taktful/testing',
            ],
          },
          {
            slug: 'thumbnails',
            title: 'Thumbnails',
            imports: ['@playwright/test', 'taktful/testing'],
          },
          {
            slug: 'soak',
            title: 'Soak tests',
            imports: ['@playwright/test', 'taktful/soak', 'taktful/testing'],
          },
        ],
      },
      {
        group: 'Going further',
        pages: [
          {
            slug: 'own-element',
            title: 'An element of your own',
            imports: [
              '@taktful/waapi-adapter',
              'lit',
              'taktful',
              'taktful/plan',
            ],
          },
          {
            slug: 'adapters',
            title: 'Writing an adapter',
            imports: [
              '@taktful/core',
              '@taktful/core/animator',
              '@taktful/schema',
            ],
          },
        ],
      },
      {
        group: 'Reference',
        pages: [
          { slug: 'packages', title: 'Packages and entries', imports: null },
          { slug: 'changes', title: 'Changes', imports: null },
        ],
      },
    ],
  },
  {
    part: 'tempo',
    groups: [
      {
        group: 'Getting started',
        pages: [
          {
            slug: 'introduction',
            title: 'Introduction',
            imports: [
              '@taktful/html',
              '@taktful/tempo',
              '@taktful/tempo/motion',
              '@taktful/tempo/shader',
              '@taktful/tempo/split',
            ],
          },
        ],
      },
      {
        group: 'Animating',
        pages: [
          {
            slug: 'tweens',
            title: 'Tweens and targets',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'properties',
            title: 'Properties and values',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'tween-options',
            title: 'Tween options',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'keyframes',
            title: 'Keyframes',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'stagger',
            title: 'Stagger',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'value-maps',
            title: 'Value maps',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
        ],
      },
      {
        group: 'Composing',
        pages: [
          {
            slug: 'timeline',
            title: 'Timeline',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'combinators',
            title: 'Combinators',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'precedence',
            title: 'Capture and precedence',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
        ],
      },
      {
        group: 'Easing',
        pages: [
          {
            slug: 'easing',
            title: 'Easing',
            imports: ['@taktful/html', '@taktful/tempo', '@taktful/tempo/ease'],
          },
        ],
      },
      {
        group: 'Playing',
        pages: [
          {
            slug: 'player',
            title: 'Player',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'program',
            title: 'Program and export',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'markers',
            title: 'Markers',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          {
            slug: 'clock',
            title: 'Clocks and time',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
        ],
      },
      {
        group: 'Helpers',
        pages: [
          {
            slug: 'paths',
            title: 'Motion paths and drawing',
            imports: ['@taktful/html', '@taktful/tempo', '@taktful/tempo/path'],
          },
          {
            slug: 'morph',
            title: 'Morph',
            imports: ['@taktful/html', '@taktful/tempo', '@taktful/tempo/path'],
          },
          {
            slug: 'text',
            title: 'Text',
            imports: [
              '@taktful/html',
              '@taktful/tempo',
              '@taktful/tempo/split',
              '@taktful/tempo/text',
            ],
          },
          {
            slug: 'motion',
            title: 'Wiggle, noise and physics',
            imports: [
              '@taktful/html',
              '@taktful/tempo',
              '@taktful/tempo/motion',
            ],
          },
          {
            slug: 'shader',
            title: 'Shader targets',
            imports: [
              '@taktful/html',
              '@taktful/tempo',
              '@taktful/tempo/shader',
            ],
          },
          {
            slug: 'media',
            title: 'Video and audio targets',
            imports: ['@taktful/tempo', '@taktful/tempo/media'],
          },
        ],
      },
      {
        group: 'Reference',
        pages: [
          {
            slug: 'utilities',
            title: 'Utilities and errors',
            imports: ['@taktful/html', '@taktful/tempo'],
          },
          { slug: 'api', title: 'API index', imports: [] },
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

/**
 * What a project needs for each specifier a page imports: the package and
 * its peers (optional peers too for a test entry). The page test checks each
 * workspace row against the packages' package.json. Entries that are not for
 * graphic authors have no row, so a page that imports one fails.
 */
export const NEEDS: Record<string, string[]> = {
  taktful: ['taktful', 'vite'],
  ...Object.fromEntries(
    [
      'plan',
      'schema',
      'split',
      'shader',
      'path',
      'text',
      'motion',
      'ease',
      'vite',
    ].map((e) => [`taktful/${e}`, ['taktful', 'vite']])
  ),
  ...Object.fromEntries(
    ['testing', 'conformance', 'soak'].map((e) => [
      `taktful/${e}`,
      ['taktful', 'vite', '@playwright/test'],
    ])
  ),
  '@taktful/core': ['@taktful/core'],
  '@taktful/core/animator': ['@taktful/core'],
  '@taktful/core/plan': ['@taktful/core'],
  '@taktful/schema': ['@taktful/schema'],
  '@taktful/vite': ['@taktful/vite', 'vite'],
  ...Object.fromEntries(
    ['testing', 'conformance', 'soak'].map((e) => [
      `@taktful/vite/${e}`,
      ['@taktful/vite', 'vite', '@playwright/test'],
    ])
  ),
  '@taktful/gsap-adapter': [
    '@taktful/gsap-adapter',
    '@taktful/core',
    '@taktful/schema',
    'gsap',
  ],
  '@taktful/waapi-adapter': [
    '@taktful/waapi-adapter',
    '@taktful/core',
    '@taktful/schema',
  ],
  '@taktful/tempo-adapter': [
    '@taktful/tempo-adapter',
    '@taktful/core',
    '@taktful/schema',
    '@taktful/tempo',
  ],
  '@taktful/tempo': ['@taktful/tempo'],
  ...Object.fromEntries(
    ['split', 'shader', 'ease', 'path', 'text', 'motion', 'media'].map((e) => [
      `@taktful/tempo/${e}`,
      ['@taktful/tempo'],
    ])
  ),
  '@taktful/html': ['@taktful/html'],
  vite: ['vite'],
  '@playwright/test': ['@playwright/test'],
  gsap: ['gsap'],
  lit: ['lit'],
};

/** The entries whose code needs Playwright: their rows add its optional peer. */
export const TEST_ENTRIES = [
  'taktful/testing',
  'taktful/conformance',
  'taktful/soak',
  '@taktful/vite/testing',
  '@taktful/vite/conformance',
  '@taktful/vite/soak',
];

/** What a project needs for a page's imports, sorted. */
export function needsOf(imports: string[]): string[] {
  const out = new Set<string>();
  for (const s of imports) for (const n of NEEDS[s] ?? [s]) out.add(n);
  return [...out].sort();
}

/**
 * A tempo page's specifier's name in a graphic: `@taktful/tempo/x` is
 * `taktful/x`; `@taktful/tempo`, `@taktful/tempo/media` and `@taktful/html`
 * are `taktful`, which has no media entry of its own.
 */
export function inGraphic(specifier: string): string | undefined {
  if (
    specifier === '@taktful/tempo' ||
    specifier === '@taktful/tempo/media' ||
    specifier === '@taktful/html'
  )
    return 'taktful';
  const m = specifier.match(/^@taktful\/tempo\/(.+)$/);
  return m ? `taktful/${m[1]}` : undefined;
}
