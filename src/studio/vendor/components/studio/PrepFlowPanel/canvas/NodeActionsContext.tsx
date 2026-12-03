"use client";
import { createContext, useContext } from "react";
export const NodeActionsContext = createContext<{
  openSettings: (id: string) => void;
}>({ openSettings: () => {} });
export const useNodeActions = () => useContext(NodeActionsContext);
