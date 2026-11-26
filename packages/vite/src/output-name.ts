/** Device names Windows refuses as file names, whatever the extension. */
const DEVICES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * The file name a graphic's id gives its output: `<name>.mjs`,
 * `<name>.ograf.json` and its thumbnails' prefix. The spec lets an id be any
 * string without "/", which defineGraphic() refuses; the name keeps letters,
 * digits, `.`, `_` and `-`, so it is the same file on every system and a
 * relative URL in `main` that any renderer resolves. Anything else, and a dot at either end, becomes `_`; a Windows
 * device name gets a `_` after it. The manifest keeps the id as it is.
 * Ids made only of those characters, as the spec's reverse-domain example
 * (`com.my-company.my-lowerthird`), keep their name.
 */
export function outputName(id: string): string {
  const name = id
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\./, '_')
    .replace(/\.$/, '_');
  const stem = name.split('.')[0]!;
  return DEVICES.test(stem) ? name.replace(stem, `${stem}_`) : name;
}
