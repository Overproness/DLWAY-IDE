// The controls a page asks a visitor's input with: one per tabular field (a number box or a slider, a drop-down, a switch, a date), a
// text box, and a picture control that takes a dropped file, a chosen one, a pasted one or a photo from the camera.

import type { ControlKind } from "../app/spec";
import { fillString, type AppSpec } from "../app/spec";
import type { SignatureField } from "../signature/types";
import { el, uid } from "./dom";

export type ControlValue = number | string | boolean | undefined;

export interface FieldControl {
  node: HTMLElement;
  read(): ControlValue;
  write(value: unknown): void;
}

/** What `auto` means for a field. */
export function controlFor(field: SignatureField, wanted: ControlKind): Exclude<ControlKind, "auto"> {
  const numeric = field.type === "number" || field.type === "integer";
  const ranged = field.min !== undefined && field.max !== undefined && field.max > field.min;
  if (wanted === "slider") return numeric && ranged ? "slider" : numeric ? "number" : controlFor(field, "auto");
  if (wanted === "select") return field.options && field.options.length > 0 ? "select" : controlFor(field, "auto");
  if (wanted === "switch") return field.type === "boolean" ? "switch" : controlFor(field, "auto");
  if (wanted === "number") return numeric ? "number" : controlFor(field, "auto");
  if (wanted === "text") return "text";
  if (field.type === "boolean") return "switch";
  if (field.options && field.options.length > 0) return "select";
  if (field.type === "date") return "text";
  if (field.type === "text") return "text";
  return "number";
}

/** A step for a slider over [min, max]: a whole number for a whole-number field, else a round number about a hundredth of the range. */
export function sliderStep(field: SignatureField): number {
  if (field.type === "integer") return 1;
  const range = (field.max ?? 1) - (field.min ?? 0);
  const raw = range / 100;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  return raw / power >= 5 ? power * 5 : raw / power >= 2 ? power * 2 : power;
}

function labelText(field: SignatureField): HTMLElement[] {
  const parts = [el("span", {}, field.label)];
  if (field.unit) parts.push(el("span", { class: "unit" }, ` (${field.unit})`));
  if (field.help) parts.push(el("span", { class: "help" }, field.help));
  return parts;
}

/** The control for one tabular field, and how to read and set its value. */
export function fieldControl(field: SignatureField, wanted: ControlKind): FieldControl {
  const kind = controlFor(field, wanted);
  const id = uid("field");
  const label = el("label", { class: "field", for: id }, ...labelText(field));

  if (kind === "switch") {
    const box = el("input", { type: "checkbox", id, role: "switch", "data-field": field.name });
    box.checked = field.default === true;
    const wrap = el("div", { class: "switch" }, box);
    return {
      node: el("div", {}, label, wrap),
      read: () => box.checked,
      write: (value) => (box.checked = value === true || value === "true" || value === 1 || value === "1"),
    };
  }

  if (kind === "select") {
    const select = el("select", { id, "data-field": field.name });
    if (field.default === undefined) select.append(el("option", { value: "" }, "Choose…"));
    for (const option of field.options ?? []) select.append(el("option", { value: option }, option));
    if (field.default !== undefined) select.value = String(field.default);
    return { node: el("div", {}, label, select), read: () => (select.value === "" ? undefined : select.value), write: (value) => (select.value = String(value)) };
  }

  if (kind === "slider") {
    const range = el("input", { type: "range", id, "data-field": field.name, min: String(field.min), max: String(field.max), step: String(sliderStep(field)) });
    const output = el("output", { for: id });
    const start = typeof field.default === "number" ? field.default : ((field.min ?? 0) + (field.max ?? 1)) / 2;
    range.value = String(start);
    const show = () => (output.textContent = range.value);
    range.addEventListener("input", show);
    show();
    return {
      node: el("div", {}, label, el("div", { class: "slider" }, range, output)),
      read: () => range.value,
      write: (value) => {
        range.value = String(value);
        show();
      },
    };
  }

  if (kind === "text") {
    // A date is chosen from the browser's own date control, which gives it as 2021-03-05: the way the prep program reads one.
    const input = el("input", { type: field.type === "date" ? "date" : "text", id, "data-field": field.name });
    if (field.default !== undefined) input.value = String(field.default);
    return { node: el("div", {}, label, input), read: () => (input.value === "" ? undefined : input.value), write: (value) => (input.value = String(value)) };
  }

  const input = el("input", { type: "number", id, step: field.type === "integer" ? "1" : "any", inputmode: "decimal", "data-field": field.name });
  if (field.min !== undefined && field.max !== undefined) input.placeholder = `${field.min} to ${field.max}`;
  if (field.default !== undefined) input.value = String(field.default);
  return { node: el("div", {}, label, input), read: () => (input.value === "" ? undefined : input.value), write: (value) => (input.value = String(value)) };
}

export interface TextControl {
  node: HTMLElement;
  read(): string;
  write(value: string): void;
}

export function textControl(strings: AppSpec["strings"]): TextControl {
  const id = uid("text");
  const box = el("textarea", { id, placeholder: strings.enterText, "aria-label": strings.enterText, "data-input": "text" });
  return { node: box, read: () => box.value, write: (value) => (box.value = value) };
}

export interface PictureControl {
  node: HTMLElement;
  read(): Blob;
  write(blob: Blob): void;
  /** Stops listening for pasted pictures. */
  destroy(): void;
}

export interface PictureOptions {
  strings: AppSpec["strings"];
  /** A way to take a photo that the page cannot take itself (the Studio's preview, whose frame has no camera). Absent: the page asks for the camera. */
  capture?: () => Promise<Blob | null>;
  /** The page's own camera dialog. */
  captureHere: () => Promise<Blob | null>;
  cameraAvailable: boolean;
}

export function pictureControl({ strings, capture, captureHere, cameraAvailable }: PictureOptions): PictureControl {
  let chosen: Blob | null = null;
  let previewUrl: string | null = null;
  const preview = el("img", { class: "preview", alt: "The picture you chose" });
  preview.hidden = true;
  const file = el("input", { type: "file", accept: "image/*", class: "visually-hidden", "aria-label": strings.choosePicture, "data-input": "picture", tabindex: "-1" });
  const note = el("p", { class: "error" });
  note.hidden = true;

  const set = (blob: Blob) => {
    chosen = blob;
    note.hidden = true;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(blob);
    preview.src = previewUrl;
    preview.hidden = false;
  };

  const choose = el("button", { type: "button", class: "secondary" }, strings.choosePicture);
  choose.addEventListener("click", () => file.click());
  file.addEventListener("change", () => {
    const picked = file.files?.[0];
    if (picked) set(picked);
  });
  const buttons: HTMLElement[] = [choose];
  if (cameraAvailable || capture) {
    const camera = el("button", { type: "button", class: "secondary" }, strings.useCamera);
    camera.addEventListener("click", async () => {
      try {
        const photo = await (capture ?? captureHere)();
        if (photo) set(photo);
      } catch (error) {
        note.textContent = fillString(strings.cameraRefused, { reason: error instanceof Error ? error.message : String(error) });
        note.hidden = false;
      }
    });
    buttons.push(camera);
  }

  const drop = el("div", { class: "drop" }, strings.dropPicture, el("br"), ...buttons, file);
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("over");
    const dropped = event.dataTransfer?.files?.[0];
    if (dropped && dropped.type.startsWith("image/")) set(dropped);
  });

  const onPaste = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
    const item = Array.from((event as ClipboardEvent).clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
    const blob = item?.getAsFile();
    if (blob) set(blob);
  };
  document.addEventListener("paste", onPaste);

  return {
    node: el("div", {}, drop, note, preview),
    read: () => {
      if (!chosen) throw new Error(`${strings.choosePicture}.`);
      return chosen;
    },
    write: set,
    destroy: () => {
      document.removeEventListener("paste", onPaste);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
  };
}
