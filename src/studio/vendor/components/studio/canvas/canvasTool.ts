"use client";

// The pointer tool shared by the Studio's graph editors — Model Builder, PrepFlow, Pipelines.
//
//   Select  Dragging on empty canvas draws a box and selects what it touches, as on a desktop.
//           The canvas itself moves with the middle mouse button, or any drag while Space is held.
//   Pan     Dragging on empty canvas moves it. Shift-drag still draws a selection box.
//
// It is one choice for every canvas, remembered in this browser: whoever picks the hand in
// PrepFlow finds the hand in the Model Builder too.

import { useCallback, useEffect, useSyncExternalStore, type MouseEvent } from "react";
import { SelectionMode, useStoreApi, type Node, type ReactFlowProps } from "@xyflow/react";

export type CanvasTool = "select" | "pan";

const STORAGE_KEY = "dlway:canvas:tool";
const DEFAULT_TOOL: CanvasTool = "select";

let current: CanvasTool | null = null;
const listeners = new Set<() => void>();

function readTool(): CanvasTool {
  if (current === null) {
    current = DEFAULT_TOOL;
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === "select" || stored === "pan") current = stored;
    } catch {
      // Storage is unavailable; the default stands.
    }
  }
  return current;
}

export function setCanvasTool(tool: CanvasTool): void {
  if (readTool() === tool) return;
  current = tool;
  try {
    window.localStorage.setItem(STORAGE_KEY, tool);
  } catch {
    // Not remembered this time; the choice still applies for the session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const serverTool = (): CanvasTool => DEFAULT_TOOL;

export function useCanvasTool(): CanvasTool {
  return useSyncExternalStore(subscribe, readTool, serverTool);
}

type ToolProps = Pick<ReactFlowProps, "selectionOnDrag" | "panOnDrag" | "selectionMode" | "paneClickDistance" | "multiSelectionKeyCode">;

/** How far the pointer may travel and the press still be a click — a box (or a pan) starts beyond it. */
const CLICK_DISTANCE = 4;

// Clicking with one of these held adds a node to the selection, or takes it out: the platform's
// command key, as React Flow has it, and Shift, as a desktop has it.
const MULTI_SELECT_KEYS = [typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control", "Shift"];

const SHARED_PROPS: ToolProps = { selectionMode: SelectionMode.Partial, paneClickDistance: CLICK_DISTANCE, multiSelectionKeyCode: MULTI_SELECT_KEYS };
// With the select tool the middle button pans; the right one keeps its context menu.
const SELECT_PROPS: ToolProps = { ...SHARED_PROPS, selectionOnDrag: true, panOnDrag: [1] };
const PAN_PROPS: ToolProps = { ...SHARED_PROPS, selectionOnDrag: false, panOnDrag: true };

/** What a tool means to React Flow, to spread onto `<ReactFlow>`. The same object every time for a
 *  tool, so a canvas that re-renders does not hand React Flow new settings. */
export function canvasToolProps(tool: CanvasTool): ToolProps {
  return tool === "select" ? SELECT_PROPS : PAN_PROPS;
}

/** Whether a key press or a clipboard event belongs to a text field, a grid, a code editor or a
 *  dialog rather than to a canvas. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || !!target.closest("input, textarea, select, [contenteditable='true'], [role='textbox'], [role='grid'], [role='dialog'], [role='alertdialog'], .monaco-editor");
}

/** V picks the select tool and H the hand, while `element` — a canvas, or the view around it — is
 *  on screen and nothing is being typed. */
export function useCanvasToolShortcuts(element: HTMLElement | null): void {
  useEffect(() => {
    if (!element) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key !== "v" && key !== "h") return;
      // A view stays mounted while another is shown; only a canvas on screen answers.
      if (element.offsetParent === null) return;
      if (isTypingTarget(event.target) || document.querySelector('[role="dialog"][data-state="open"]')) return;
      setCanvasTool(key === "v" ? "select" : "pan");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [element]);
}

/** An `onNodeClick` for a canvas with box selection. A plain click on one of several selected nodes
 *  narrows the selection to that node, as in a file manager; React Flow on its own leaves the group
 *  as it is, and the node cannot be picked out of it. With a modifier held the click adds to the
 *  selection or takes from it, which React Flow has already done. A drag is not a click: dragging
 *  one of the group still moves them all. */
export function useNarrowSelectionOnClick(): (event: MouseEvent, node: Node) => void {
  const store = useStoreApi();
  return useCallback(
    (event, node) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      const { nodeLookup, edgeLookup, addSelectedNodes } = store.getState();
      if (!nodeLookup.get(node.id)?.selected) return;
      let others = false;
      for (const [id, other] of nodeLookup) {
        if (other.selected && id !== node.id) {
          others = true;
          break;
        }
      }
      for (const edge of edgeLookup.values()) {
        if (others) break;
        others = !!edge.selected;
      }
      // Selects this node alone: the other nodes, and any connections, are let go.
      if (others) addSelectedNodes([node.id]);
    },
    [store],
  );
}
