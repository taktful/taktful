/**
 * The OGraf spec revision this repo follows: the JSON Schemas in
 * ../ograf-schemas are copied from it, the `ograf` types package is its
 * version of them, and the conformance suite's expectations follow its
 * Specification.md. A spec update is a deliberate change of all three:
 * spec-revision.test.ts fails when the vendored schemas or the `ograf`
 * dependency change without this.
 */
export const OGRAF_SPEC = {
  repository: 'ebu/ograf',
  /** The commit the schemas were copied from, of 2026-10-29. */
  commit: 'f89f78942cca0e035ba0c8896ed4d5defcbf0054',
  /** The spec's major version, the `v1` folder at that commit. */
  version: 'v1',
  /** The `ograf` types package at that commit (v1/typescript-definitions). */
  types: '1.2.1',
  /**
   * SHA-256 of the vendored `.json` schemas, as spec-revision.test.ts
   * computes it.
   */
  schemasSha256:
    'd83ab702156e5e8b72036adfc011bbf30ad295a8701900c68306bf5f816b0c07',
} as const;

/** The revision in a few words, for test titles: `OGraf v1 at ebu/ograf@f89f789`. */
export const OGRAF_SPEC_NAME = `OGraf ${OGRAF_SPEC.version} at ${OGRAF_SPEC.repository}@${OGRAF_SPEC.commit.slice(0, 7)}`;
