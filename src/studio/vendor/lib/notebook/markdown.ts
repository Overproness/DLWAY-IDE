// Markdown and HTML from a notebook file are someone else's content: everything is sanitised before it is shown.

import DOMPurify from "dompurify";
import { marked } from "marked";

// No <style>: a stylesheet in one cell's output would restyle the whole application. No forms: output cannot collect input.
const FORBID_TAGS = ["style", "form", "input", "button", "textarea", "select", "iframe", "object", "embed", "link", "meta", "base"];

export const sanitizeHtml = (html: string): string => DOMPurify.sanitize(html, { FORBID_TAGS, FORBID_ATTR: ["srcset", "formaction"] });
export const sanitizeSvg = (svg: string): string => DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS });
export const renderMarkdown = (source: string): string => sanitizeHtml(marked.parse(source, { async: false, gfm: true, breaks: false }) as string);
