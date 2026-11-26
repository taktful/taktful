// The names the Packages page (pages/packages.html) lists for each entry of
// this package. pnpm check fails when one of them is removed; the page test
// checks the page's lists against these imports, entry by entry.

import {
  createGsapGraphic,
  gsapAnimator,
  gsapElement,
  gsapSetup,
  type GsapHooks,
} from '@taktful/gsap-adapter';
