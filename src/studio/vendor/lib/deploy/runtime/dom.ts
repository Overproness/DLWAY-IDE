// Building the page with DOM calls only. Text goes in as text, never as markup, so nothing a model, a field or a class is called is
// ever read as HTML.

export type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
  for (const child of children) if (child) node.append(child);
  return node;
}

let counter = 0;
/** An id that is unique on the page, for a label to point at its control. */
export function uid(prefix = "dlway"): string {
  counter += 1;
  return `${prefix}-${counter}`;
}

/** The tree a node is in: the document, or the shadow root of an embedded widget. Styles go there. */
export function styleHost(node: Node): Document | ShadowRoot {
  const root = node.getRootNode();
  return root instanceof ShadowRoot ? root : document;
}

/** Adds (or replaces) a style element with this id in the tree the node is in. */
export function setStyle(node: Node, id: string, css: string): void {
  const host = styleHost(node);
  const parent: Node = host instanceof ShadowRoot ? host : document.head;
  const existing = host instanceof ShadowRoot ? host.getElementById(id) : document.getElementById(id);
  if (existing) existing.textContent = css;
  else parent.appendChild(el("style", { id }, css));
}
