"use client";

// Copy, cut and paste for a canvas, through the browser's own clipboard events. Those need no
// clipboard permission, and they are the events a text field uses too — so a canvas only answers
// when it is on screen, nothing is being typed, no dialog is open, and no text is selected on the
// page (selected text is what the person means to copy).
//
// What goes on the clipboard is text, each editor's own JSON: a copy can be pasted into another
// project, kept in a file, or sent to someone.

import { useEffect, useRef } from "react";
import { isTypingTarget } from "./canvasTool";

export interface CanvasClipboard {
  /** The text a copy puts on the clipboard. Null when there is nothing to copy; the browser's own
   *  copy then goes ahead. */
  copy: () => string | null;
  /** As `copy`, and removes what was copied. */
  cut: () => string | null;
  /** Clipboard text to set down. `at` is the pointer's place on the screen while it is over the
   *  canvas, and null otherwise. */
  paste: (text: string, at: { x: number; y: number } | null) => void;
}

export function useCanvasClipboard(element: HTMLElement | null, clipboard: CanvasClipboard): void {
  // The handlers close over the editor's latest state; the listeners below stay registered.
  const latest = useRef(clipboard);
  useEffect(() => {
    latest.current = clipboard;
  });

  useEffect(() => {
    if (!element) return;
    let pointer: { x: number; y: number } | null = null;
    const onPointerMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    const onPointerLeave = () => {
      pointer = null;
    };
    // A view stays mounted while another is shown; only a canvas on screen answers.
    const forCanvas = (event: ClipboardEvent) =>
      !!event.clipboardData && element.offsetParent !== null && !isTypingTarget(event.target) && !document.querySelector('[role="dialog"][data-state="open"]');
    const onCopy = (event: ClipboardEvent) => {
      if (!forCanvas(event)) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      const text = event.type === "cut" ? latest.current.cut() : latest.current.copy();
      if (text === null) return;
      event.clipboardData!.setData("text/plain", text);
      event.preventDefault();
    };
    const onPaste = (event: ClipboardEvent) => {
      if (!forCanvas(event)) return;
      const text = event.clipboardData!.getData("text/plain");
      if (!text.trim()) return;
      event.preventDefault();
      latest.current.paste(text, pointer);
    };
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [element]);
}

/** Puts text on the clipboard from a button press, for people who do not use the keyboard. False
 *  when the browser refused. */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
