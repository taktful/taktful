// The names the Packages page (pages/packages.html) lists for each entry of
// this package. pnpm check fails when one of them is removed; the page test
// checks the page's lists against these imports, entry by entry.

import {
  chain,
  createWaapiGraphic,
  stagger,
  waapiAnimator,
  waapiElement,
  waapiSetup,
  type WaapiHooks,
} from '@taktful/waapi-adapter';
