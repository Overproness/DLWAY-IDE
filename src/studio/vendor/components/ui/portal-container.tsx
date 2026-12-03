"use client";

import { createContext, useContext } from "react";

// Where the menus, popovers and dialogs under a subtree are mounted. They are portalled to <body>
// by default, outside whatever their trigger sits in; a part of the page that carries its own
// design tokens (the Explorer under a colour theme) names an element that carries them too, so what
// it opens matches it.
const PortalContainerContext = createContext<HTMLElement | null>(null);

export const PortalContainerProvider = PortalContainerContext.Provider;

/** The element to portal into, or undefined for the default (<body>). */
export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined;
}
