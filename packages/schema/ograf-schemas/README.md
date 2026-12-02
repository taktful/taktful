The OGraf v1 JSON Schemas, copied from ebu/ograf's
`v1/specification/json-schemas` at the commit recorded in
`../src/spec-revision.ts` (MIT, see LICENSE). Used to validate generated
manifests at build time and in tests. Replace the folder to update, and set
the new revision and hash there: `spec-revision.test.ts` fails until they
match.
