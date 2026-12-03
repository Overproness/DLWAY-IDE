// A small Markdown renderer for the page description: paragraphs, headings, lists, bold, italic, code and links. It builds DOM nodes
// from text and never reads anything as markup, so a description (or a model card) cannot put script or HTML into a page.

import { safeLinkUrl } from "../app/spec";

const INLINE = /\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

function inline(text: string, into: Node): void {
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) into.appendChild(document.createTextNode(text.slice(last, start)));
    const [, bold, italicStar, italicUnderscore, code, linkText, linkUrl] = match;
    if (bold !== undefined) {
      const el = document.createElement("strong");
      el.textContent = bold;
      into.appendChild(el);
    } else if (italicStar !== undefined || italicUnderscore !== undefined) {
      const el = document.createElement("em");
      el.textContent = italicStar ?? italicUnderscore;
      into.appendChild(el);
    } else if (code !== undefined) {
      const el = document.createElement("code");
      el.textContent = code;
      into.appendChild(el);
    } else {
      const href = safeLinkUrl(linkUrl);
      if (href) {
        const el = document.createElement("a");
        el.href = href;
        el.textContent = linkText;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        into.appendChild(el);
      } else {
        // An address that is not a web or mail address is shown as the text it was written as, not as a link.
        into.appendChild(document.createTextNode(match[0]));
      }
    }
    last = start + match[0].length;
  }
  if (last < text.length) into.appendChild(document.createTextNode(text.slice(last)));
}

/** Markdown as DOM nodes, in a fragment. */
export function renderMarkdown(source: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const blocks = source.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/);
  for (const block of blocks) {
    if (block.trim() === "") continue;
    const lines = block.split("\n");
    const heading = /^(#{1,3})\s+(.*)$/.exec(lines[0]);
    if (heading && lines.length === 1) {
      const el = document.createElement(`h${heading[1].length + 1}` as "h2" | "h3" | "h4");
      inline(heading[2], el);
      fragment.appendChild(el);
    } else if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      const list = document.createElement("ul");
      for (const line of lines) {
        const item = document.createElement("li");
        inline(line.replace(/^\s*[-*]\s+/, ""), item);
        list.appendChild(item);
      }
      fragment.appendChild(list);
    } else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
      const list = document.createElement("ol");
      for (const line of lines) {
        const item = document.createElement("li");
        inline(line.replace(/^\s*\d+[.)]\s+/, ""), item);
        list.appendChild(item);
      }
      fragment.appendChild(list);
    } else {
      const p = document.createElement("p");
      lines.forEach((line, i) => {
        if (i > 0) p.appendChild(document.createElement("br"));
        inline(line, p);
      });
      fragment.appendChild(p);
    }
  }
  return fragment;
}
