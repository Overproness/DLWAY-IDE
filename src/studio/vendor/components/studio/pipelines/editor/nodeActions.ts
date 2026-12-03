"use client";
import { createContext, useContext } from "react";

/** What a step on the canvas can ask the editor to do, so its own buttons (not only a double-click) can do it. */
export interface NodeActions {
  openSettings: (nodeId: string) => void;
}

export const NodeActionsContext = createContext<NodeActions | null>(null);

export function useNodeActions(): NodeActions | null {
  return useContext(NodeActionsContext);
}
