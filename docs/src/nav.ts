/** The pages, in reading order, by group. Each slug is pages/<slug>.html. */
export const NAV: {
  group: string;
  pages: { slug: string; title: string }[];
}[] = [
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
];

export const PAGES = NAV.flatMap((g) => g.pages);
