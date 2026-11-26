/**
 * A small TypeScript highlighter for the docs' code: comments, strings,
 * numbers, keywords, calls and object keys. It only has to read the docs'
 * own demos, so it does not parse; it tokenises left to right.
 */

const KEYWORDS = new Set(
  (
    'as async await break case catch class const continue default delete do ' +
    'else export extends false finally for from function if import in ' +
    'instanceof interface let new null of return static super switch this ' +
    'throw true try type typeof undefined var void while yield'
  ).split(' ')
);

const TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`)|(\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?\b)|([A-Za-z_$][\w$]*)/g;

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function highlight(src: string): string {
  let out = '';
  let last = 0;
  for (const m of src.matchAll(TOKEN)) {
    const i = m.index;
    out += escape(src.slice(last, i));
    last = i + m[0].length;
    const [text, comment, string, number, word] = m;
    if (comment) out += `<span class="t-c">${escape(text)}</span>`;
    else if (string) out += `<span class="t-s">${escape(text)}</span>`;
    else if (number) out += `<span class="t-n">${text}</span>`;
    else if (word) {
      const after = src.slice(last).match(/^\s*(\S)/)?.[1];
      // The last character before the word on its line, or a newline.
      const before = src
        .slice(Math.max(0, i - 80), i)
        .match(/([^ \t])[ \t]*$/)?.[1];
      const keyPlace =
        before === undefined ||
        before === '\n' ||
        before === '{' ||
        before === ',';
      if (KEYWORDS.has(word)) out += `<span class="t-k">${word}</span>`;
      else if (after === '(') out += `<span class="t-f">${word}</span>`;
      else if (after === ':' && keyPlace)
        out += `<span class="t-p">${word}</span>`;
      else out += word;
    }
  }
  return out + escape(src.slice(last));
}
