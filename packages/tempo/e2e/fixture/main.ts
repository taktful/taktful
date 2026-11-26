import * as tempo from '../../src/index.ts';
import * as motion from '../../src/motion.ts';
import * as path from '../../src/path.ts';
import { lines, split } from '../../src/split.ts';
import * as text from '../../src/text.ts';
import { Reference } from '../../test/support/reference.ts';

// The library on `window`, for the tests to drive with page.evaluate(), and
// the reference evaluator (§5.4.5) to check it against.
Object.assign(window, {
  tempo,
  motion,
  path,
  split,
  lines,
  text,
  Reference,
  ready: true,
});
