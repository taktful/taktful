// The checker only: this runs in Node and needs none of the DOM code in the
// main entry.
import {
  check,
  createDefault,
  ignoredKeywords,
  invalidExamples,
  invalidPatterns,
  type JsonSchema,
} from '@taktful/core/check';
import { toManifest, type GraphicDescriptor } from '@taktful/schema';
import { validateManifest } from '@taktful/schema/validate';
import { outputName } from './output-name.ts';
import { findThumbnails } from './thumbnails.ts';

/**
 * What is wrong with a graphic that the build would refuse, one message
 * each, empty when nothing is: the defaults, patterns and examples of its
 * schemas, its thumbnails, and its manifest against the official schema.
 * The build stops on them; the dev server reports them and carries on. A
 * check that throws, as on a descriptor written by hand with a part
 * missing, is a problem too.
 */
export function graphicProblems(
  descriptor: GraphicDescriptor,
  dir: string
): string[] {
  const problems: string[] = [];
  try {
    findProblems(descriptor, dir, problems);
  } catch (error) {
    problems.push(`the checks stopped: ${(error as Error).message}`);
  }
  return problems;
}

/** Adds to `problems`, so those found before a check throws are kept. */
function findProblems(
  descriptor: GraphicDescriptor,
  dir: string,
  problems: string[]
): void {
  // A default the schema itself refuses would be replaced at run time,
  // which hides the mistake.
  const schema = descriptor.schema as unknown as JsonSchema;
  const refused = check(schema, createDefault(schema), '', 'data');
  if (refused) {
    problems.push(`the defaults do not match the schema: ${refused}`);
  }
  // The same for each custom action's payload, which a payload-less call
  // fills from these defaults.
  for (const action of descriptor.customActions) {
    if (!action.schema) continue;
    const payload = action.schema as unknown as JsonSchema;
    const problem = check(payload, createDefault(payload), 'payload');
    if (problem) {
      problems.push(
        `the payload defaults of action "${action.id}" do not match its schema: ${problem}`
      );
    }
  }
  // A pattern that does not compile refuses every value, which the defaults
  // above may not reach (an optional field, a list's items).
  const patterns = [
    ...invalidPatterns(descriptor.schema),
    ...descriptor.customActions.flatMap((action) =>
      invalidPatterns(action.schema, `customActions "${action.id}"`)
    ),
  ];
  if (patterns.length > 0) {
    problems.push(
      `patterns that do not compile (with the u flag, as Ajv): ${patterns.join('; ')}`
    );
  }
  // An example the schema refuses would fill the dev server's form with
  // data the graphic then refuses.
  const examples = [
    ...invalidExamples(descriptor.schema),
    ...descriptor.customActions.flatMap((action) =>
      invalidExamples(action.schema, `customActions "${action.id}"`)
    ),
  ];
  if (examples.length > 0) {
    problems.push(`examples their schema refuses: ${examples.join('; ')}`);
  }
  // The manifest as the build writes it, with file names standing in for
  // the hashed ones.
  let thumbnails: ReturnType<typeof findThumbnails> = [];
  try {
    thumbnails = findThumbnails(dir);
  } catch (error) {
    problems.push((error as Error).message);
  }
  const manifest = toManifest(descriptor, {
    main: `${outputName(descriptor.id)}.mjs`,
    thumbnails: thumbnails.map((t) => ({
      file: `assets/${outputName(descriptor.id)}-${t.name}`,
      resolution: { width: t.width, height: t.height },
    })),
  });
  for (const problem of validateManifest(manifest)) {
    problems.push(`${outputName(descriptor.id)}.ograf.json: ${problem}`);
  }
}

/**
 * What the build accepts but warns about: schema keywords the graphic's
 * checker does not apply, so data they refuse is accepted on air while a
 * server validating with Ajv refuses it.
 */
export function graphicWarnings(descriptor: GraphicDescriptor): string[] {
  let ignored: string[];
  try {
    ignored = [
      ...ignoredKeywords(descriptor.schema),
      ...descriptor.customActions.flatMap((action) =>
        ignoredKeywords(action.schema, `customActions "${action.id}"`)
      ),
    ];
  } catch {
    // graphicProblems() reports such a descriptor.
    return [];
  }
  return ignored.length > 0
    ? [
        `the checker ignores ${ignored.join(', ')}: data they refuse is accepted on air`,
      ]
    : [];
}
