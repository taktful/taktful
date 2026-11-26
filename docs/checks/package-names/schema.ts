// The names the Packages page (pages/packages.html) lists for each entry of
// this package. pnpm check fails when one of them is removed; the page test
// checks the page's lists against these imports, entry by entry.

import {
  defineGraphic,
  gdd,
  Type,
  type DataOf,
  type GraphicDescriptor,
} from '@taktful/schema';
import { validateManifest } from '@taktful/schema/validate';
import { OGRAF_SPEC, OGRAF_SPEC_NAME } from '@taktful/schema/spec-revision';
