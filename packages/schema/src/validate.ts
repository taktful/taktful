import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import { MANIFEST_SCHEMA_URL } from './graphic.ts';

/**
 * Validation of manifests against the official OGraf JSON Schemas, vendored
 * in ../ograf-schemas. Node only: Ajv compiles with `new Function`, and none
 * of this belongs in a graphic.
 */

const schemaRoot = fileURLToPath(new URL('../ograf-schemas/', import.meta.url));

function* schemaFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* schemaFiles(path);
    else if (entry.name.endsWith('.json')) yield path;
  }
}

let validator: ReturnType<Ajv2020['compile']> | undefined;

function getValidator() {
  if (validator) return validator;
  // The GDD schemas use keywords such as `gddType` and `example` that Ajv's
  // strict mode rejects as unknown.
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  for (const file of schemaFiles(schemaRoot)) {
    ajv.addSchema(JSON.parse(readFileSync(file, 'utf8')));
  }
  validator = ajv.getSchema(MANIFEST_SCHEMA_URL);
  if (!validator) throw new Error(`No schema ${MANIFEST_SCHEMA_URL}`);
  return validator;
}

const describe = (error: ErrorObject) =>
  `${error.instancePath || '/'} ${error.message ?? error.keyword}${
    error.params && Object.keys(error.params).length > 0
      ? ` ${JSON.stringify(error.params)}`
      : ''
  }`;

/** Problems with the manifest, empty when it is valid. */
export function validateManifest(manifest: unknown): string[] {
  const validate = getValidator();
  if (validate(manifest)) return [];
  return (validate.errors ?? []).map(describe);
}
