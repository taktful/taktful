// The names the Packages page (pages/packages.html) lists for each entry of
// this package. pnpm check fails when one of them is removed; the page test
// checks the page's lists against these imports, entry by entry.

import {
  createTempoGraphic,
  tempoAnimator,
  tempoElement,
  tempoSetup,
  type TempoHooks,
} from '@taktful/tempo-adapter';
