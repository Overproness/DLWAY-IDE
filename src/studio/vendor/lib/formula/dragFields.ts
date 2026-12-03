// Dragging a field into a formula. A field dragged from a list or a column header carries its name under its own data type (so a formula box knows it is a field, not some text) and, for everything else, as the text
// "[name]". A formula box that receives it puts [name] at the caret, with a space before it when the one before would run into it. Several fields dragged together (a selection of columns) are put in, separated by commas.
export const FIELD_DRAG_TYPE = "application/x-dlway-fields";

/** The part of a DataTransfer this needs, so it can be tested without a browser. */
export interface DragData {
  types: readonly string[] | { length: number; [i: number]: string };
  getData(type: string): string;
  setData?(type: string, value: string): void;
  effectAllowed?: string;
  dropEffect?: string;
}

/** A name as a formula writes it. A name with a closing bracket in it is written with the bracket doubled. */
export const fieldReference = (name: string): string => `[${name.replace(/]/g, "]]")}]`;

/** Puts the fields on a drag: under the field type as a list, and as text for anything that only reads text. */
export function setFieldDrag(data: Pick<DragData, "setData"> & { effectAllowed?: string }, names: readonly string[]): void {
  data.setData?.(FIELD_DRAG_TYPE, JSON.stringify(names));
  data.setData?.("text/plain", names.map(fieldReference).join(", "));
  data.effectAllowed = "copyMove";
}

const typesOf = (data: DragData): string[] => Array.from(data.types as ArrayLike<string>);

/** Whether the drag carries fields. */
export const isFieldDrag = (data: DragData): boolean => typesOf(data).includes(FIELD_DRAG_TYPE);

/** The names a drag carries; null when it carries none. */
export function fieldsFromDrag(data: DragData): string[] | null {
  if (!isFieldDrag(data)) return null;
  try {
    const parsed = JSON.parse(data.getData(FIELD_DRAG_TYPE)) as unknown;
    const names = Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string" && n !== "") : [];
    return names.length > 0 ? names : null;
  } catch {
    return null;
  }
}

/** The formula with the fields put in at the caret (or over the selection), a space ahead of them when the character before is part of a name or a closing bracket. Gives the new text and where the caret goes. */
export function insertFields(value: string, from: number, to: number, names: readonly string[]): { text: string; caret: number } {
  const before = value.slice(0, from);
  const after = value.slice(to);
  const reference = names.map(fieldReference).join(", ");
  const needsSpace = before !== "" && /[\w\])"'.]$/.test(before);
  const insert = `${needsSpace ? " " : ""}${reference}`;
  return { text: before + insert + after, caret: before.length + insert.length };
}
