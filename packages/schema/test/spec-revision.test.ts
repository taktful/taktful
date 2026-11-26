import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { OGRAF_SPEC } from '../src/spec-revision.ts';

const schemaRoot = fileURLToPath(new URL('../ograf-schemas/', import.meta.url));

function* jsonFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* jsonFiles(path);
    else if (entry.name.endsWith('.json')) yield path;
  }
}

/**
 * SHA-256 over each `.json` file's path from ograf-schemas and its text,
 * in path order, with line endings as `\n` so a checkout that converts them
 * gets the same hash.
 */
const schemasHash = () => {
  const hash = createHash('sha256');
  const paths = [...jsonFiles(schemaRoot)]
    .map((path) => relative(schemaRoot, path).split(sep).join('/'))
    .sort();
  for (const path of paths) {
    const text = readFileSync(join(schemaRoot, path), 'utf8');
    hash.update(`${path}\n${text.replaceAll('\r\n', '\n')}\n`);
  }
  return hash.digest('hex');
};

describe('the recorded OGraf spec revision', () => {
  test('matches the vendored schemas', () => {
    expect(
      schemasHash(),
      'packages/schema/ograf-schemas changed: if they are a new spec revision, set commit, version, types and schemasSha256 (the hash received below) in packages/schema/src/spec-revision.ts, and check the conformance suite against its Specification.md'
    ).toBe(OGRAF_SPEC.schemasSha256);
  });

  test('matches the ograf types the packages depend on', () => {
    for (const pkg of ['core', 'schema', 'vite']) {
      const { dependencies } = JSON.parse(
        readFileSync(
          fileURLToPath(new URL(`../../${pkg}/package.json`, import.meta.url)),
          'utf8'
        )
      ) as { dependencies: Record<string, string> };
      expect(
        dependencies.ograf,
        `packages/${pkg} depends on another ograf: update packages/schema/ograf-schemas and packages/schema/src/spec-revision.ts to the spec revision that has it, or keep ograf at ${OGRAF_SPEC.types}`
      ).toBe(OGRAF_SPEC.types);
    }
  });
});
