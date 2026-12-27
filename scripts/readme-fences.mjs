/** The fences the release check type-checks, by their label. */
const checked = ['ts', 'typescript'];
/**
 * The labels a fence in a package's README may have. sh is not checked. Add
 * another language here when a README needs one.
 */
const allowed = [...checked, 'sh'];

/**
 * The blocks fenced as ts or typescript in a Markdown text, and the fences
 * that are a problem: one with another label than the allowed ones or none,
 * a TypeScript one that starts on a list item's or a quote's own line, and
 * one that is never closed.
 */
export function typescriptBlocks(markdown) {
  const blocks = [];
  const unread = [];
  let open;
  markdown.split(/\r?\n/).forEach((text, i) => {
    const [, before, mark, info] =
      /^((?:[ \t>*+-]|\d+[.)])*)(`{3,}|~{3,})([^`]*)$/.exec(text) ?? [];
    if (!open) {
      if (mark) {
        // What follows the first word is not the label.
        const [label] = info.trim().split(/\s/);
        open = { line: i + 1, before, mark, label, lines: [] };
      }
    } else if (
      mark?.startsWith(open.mark) &&
      info.trim() === '' &&
      /^[ \t>]*$/.test(before)
    ) {
      const { line, label } = open;
      const language = label.toLowerCase();
      if (!allowed.includes(language)) {
        const what = label ? `the label "${label}"` : 'no label';
        const why = `a fence with ${what}; the allowed ones are ${allowed.join(', ')}`;
        unread.push({ line, why });
      } else if (checked.includes(language)) {
        if (open.before.trim()) {
          const why = `the check does not read a ${label} example that starts on a list item's or a quote's line`;
          unread.push({ line, why });
        } else {
          blocks.push({ line, code: open.lines.map((l) => `${l}\n`).join('') });
        }
      }
      open = undefined;
    } else {
      // Without the fence's own indentation.
      open.lines.push(
        text.startsWith(open.before) ? text.slice(open.before.length) : text
      );
    }
  });
  if (open) unread.push({ line: open.line, why: 'the fence is not closed' });
  return { blocks, unread };
}
