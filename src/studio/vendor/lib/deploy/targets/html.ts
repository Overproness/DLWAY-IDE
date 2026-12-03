// Text placed in a page. A model's name, a column's name and a class's name are all chosen by a person, so none of them is
// ever put into markup or into a script as it is.

/** Text placed in HTML markup. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// The line and paragraph separators are legal in JSON and not in a JavaScript string literal of an older engine. Built from their
// code points, so that no tool that rewrites escape sequences in source can turn them into the characters themselves.
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), "g");
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), "g");
const BACKSLASH = String.fromCharCode(92);

/** JSON safe to place inside a <script> element: a "</script>" (or "<!--") inside a class or feature name must not end the script. */
export function embedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, `${BACKSLASH}u003c`)
    .replace(LINE_SEPARATOR, `${BACKSLASH}u2028`)
    .replace(PARAGRAPH_SEPARATOR, `${BACKSLASH}u2029`);
}

/** A script's own text, safe to place inside a <script> element. */
export function embedScript(code: string): string {
  return code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

export function safeFileName(name: string): string {
  return (name || "dlway-model").replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "") || "dlway-model";
}
