import { html } from '../../src/index.ts';

// What the tests drive with page.evaluate(): html's tree for a template,
// and the tree this browser's own parser builds of markup in a <template>.

const NAMESPACES: Record<string, string> = {
  'http://www.w3.org/1999/xhtml': '',
  'http://www.w3.org/2000/svg': 'svg:',
  'http://www.w3.org/1998/Math/MathML': 'math:',
};
const ATTRIBUTE_NAMESPACES: Record<string, string> = {
  'http://www.w3.org/1999/xlink': 'xlink|',
  'http://www.w3.org/XML/1998/namespace': 'xml|',
  'http://www.w3.org/2000/xmlns/': 'xmlns|',
};

/**
 * A node as a string, as the unit tests' nsTree() writes one: text as a
 * JSON string, a comment as #comment("…"), an element as its namespace
 * (svg: or math:, none for HTML), its prefix and a |, if it has one, and
 * its local name, then its attributes in braces, in their order, and its
 * children in brackets, a <template>'s content as its children. Adjacent
 * text is one node and empty text none, as a parse makes it, where html
 * makes a value a text node of its own.
 */
function tree(node: Node): string {
  if (node instanceof CDATASection) {
    return `#cdata(${JSON.stringify(node.data)})`;
  }
  if (node instanceof Text) return JSON.stringify(node.data);
  if (node instanceof Comment) return `#comment(${JSON.stringify(node.data)})`;
  if (node instanceof ProcessingInstruction) {
    return `#pi(${node.target},${JSON.stringify(node.data)})`;
  }
  if (!(node instanceof Element)) return `#${node.nodeName}`;
  const ns = node.namespaceURI ?? '';
  const name = `${NAMESPACES[ns] ?? `{${ns}}`}${node.prefix === null ? '' : `${node.prefix}|`}${node.localName}`;
  const attributes = [...node.attributes].map(
    (a) =>
      `${a.namespaceURI ? (ATTRIBUTE_NAMESPACES[a.namespaceURI] ?? `{${a.namespaceURI}}`) : ''}${a.prefix === null ? '' : `${a.prefix}:`}${a.localName}=${JSON.stringify(a.value)}`
  );
  const kids =
    node instanceof HTMLTemplateElement
      ? node.content.childNodes
      : node.childNodes;
  return `${name}${attributes.length ? `{${attributes.join(' ')}}` : ''}[${list([...kids])}]`;
}

/** Nodes as tree() writes them, comma-separated, adjacent text joined. */
function list(nodes: Node[]): string {
  const out: string[] = [];
  let text: string | undefined;
  for (const node of nodes) {
    if (node instanceof Text && !(node instanceof CDATASection)) {
      text = (text ?? '') + node.data;
      continue;
    }
    if (text) out.push(JSON.stringify(text));
    text = undefined;
    out.push(tree(node));
  }
  if (text) out.push(JSON.stringify(text));
  return out.join(',');
}

const harness = {
  /** html's tree for the template, or the message it throws. */
  build(
    strings: string[],
    values: unknown[]
  ): { tree: string } | { error: string } {
    const template = Object.assign([...strings], { raw: [...strings] });
    try {
      return { tree: tree(html(template, ...values)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  },
  /**
   * The nodes this browser's parser makes of `markup` in a <template>'s
   * content, or in an <svg> or <math> in it. With `root`, the whitespace
   * around them isn't a node, as around an html template's root.
   */
  parse(markup: string, within: '' | 'svg' | 'math', root: boolean): string {
    const template = document.createElement('template');
    template.innerHTML = within ? `<${within}>${markup}` : markup;
    const parent = within ? template.content.firstChild! : template.content;
    const nodes = [...parent.childNodes];
    if (root) {
      const blank = (node: Node | undefined) =>
        node instanceof Text && /^[\t\n\f\r ]*$/.test(node.data);
      while (blank(nodes[0])) nodes.shift();
      while (blank(nodes.at(-1))) nodes.pop();
    }
    return list(nodes);
  },
};

export type Harness = typeof harness;

Object.assign(window, { harness });
