# The matching's prototype

`match.mts` is the design's prototype of how a morph matches two outlines. `fixture.mts` runs it on the cases of `morph-prototype.test.ts` and writes the plans and frames, as hashes, to `../support/morph-prototype.json`. The prototype runs on the tempo sources from before the matching, commit 339c79a, which `base.mts` takes from git. A shallow clone may not have that commit.

From `packages/tempo`, with Node 24:

    node test/prototype/fixture.mts --check
    node test/prototype/fixture.mts && pnpm exec prettier --write test/support/morph-prototype.json

A changed fixture means that a case or the prototype changed. A change in `src/` cannot change it.
