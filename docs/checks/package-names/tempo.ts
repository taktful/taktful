// The names the Packages page (pages/packages.html) lists for each entry of
// this package. pnpm check fails when one of them is removed; the page test
// checks the page's lists against these imports, entry by entry.

import {
  createPlayer,
  createProgram,
  fromTo,
  seq,
  par,
  timeline,
  to,
} from '@taktful/tempo';
import { lines, split } from '@taktful/tempo/split';
import {
  createGlslShader,
  createWgslShader,
  shaderTime,
} from '@taktful/tempo/shader';
import { customEase, easeFromCss } from '@taktful/tempo/ease';
import { drawPath, measurePath, morph, motionPath } from '@taktful/tempo/path';
import { scramble, typewriter } from '@taktful/tempo/text';
import { noise, physics, squash, wiggle } from '@taktful/tempo/motion';
import { createMedia, mediaTime } from '@taktful/tempo/media';
