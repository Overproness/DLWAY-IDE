// Making the spaces in a cell visible, for cleaning text: a trailing space, two spaces in a row, a tab or a line break are invisible in a grid and are
// why two values that look the same are not. Pure, so it can be tested; DataGrid draws the marks in a quieter colour.

/** What each kind of invisible character is drawn as. */
export const WHITESPACE_MARKS = { space: "·", tab: "→", lineBreak: "↵", nonBreaking: "⍽" } as const;

export interface WhitespaceSegment {
  text: string;
  /** True for a drawn mark (a character that stands for whitespace), false for the cell's own text. */
  mark: boolean;
}

/** The text of a cell as segments, with the whitespace that is easy to miss marked: spaces at either end, two or more spaces in a row, tabs, line breaks and
 *  non-breaking spaces. A single space between words is left as it is, so ordinary text still reads as text. */
export function whitespaceSegments(text: string): WhitespaceSegment[] {
  const out: WhitespaceSegment[] = [];
  const push = (value: string, mark: boolean) => {
    if (!value) return;
    const last = out[out.length - 1];
    if (last && last.mark === mark) last.text += value;
    else out.push({ text: value, mark });
  };
  const length = text.length;
  let i = 0;
  while (i < length) {
    const ch = text[i];
    if (ch === "\t") {
      push(WHITESPACE_MARKS.tab, true);
      i++;
    } else if (ch === "\n" || ch === "\r") {
      // A CRLF is one line break.
      push(WHITESPACE_MARKS.lineBreak, true);
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else if (ch === " ") {
      push(WHITESPACE_MARKS.nonBreaking, true);
      i++;
    } else if (ch === " ") {
      let j = i;
      while (j < length && text[j] === " ") j++;
      const run = j - i;
      // A run of spaces is marked when it is at either end of the text or longer than one.
      const marked = run > 1 || i === 0 || j === length;
      push(marked ? WHITESPACE_MARKS.space.repeat(run) : " ", marked);
      i = j;
    } else {
      let j = i;
      while (j < length && !/[\t\n\r  ]/.test(text[j])) j++;
      push(text.slice(i, j), false);
      i = j;
    }
  }
  return out;
}

/** Whether the text has any whitespace worth marking (so a plain cell is drawn as plain text). */
export function hasHiddenWhitespace(text: string): boolean {
  return /^ | $|  |[\t\n\r ]/.test(text);
}
