// Favourites and recently used steps in the step palette. A star puts a step on a short list, a step that is dragged onto the canvas or added is remembered as recently used, and the palette can show all steps, the favourites
// or the recent ones. Kept in this browser for the project with the other favourites and recents (lib/library/shelf.ts), under the kind "step".
import { onShelf, toggleFavourite, touchRecent, type Shelf, type ShelfFilter } from "@/lib/library/shelf";
import { STEP_PALETTE, type PaletteStep } from "./stepPalette";

export type StepView = "all" | "favourites" | "recent";

export const toFilter = (view: StepView): ShelfFilter => ({ by: view });

/** The palette steps a view shows: all of them as listed, the starred ones, or the last used first. */
export function stepsFor(shelf: Shelf, view: StepView, palette: readonly PaletteStep[] = STEP_PALETTE): PaletteStep[] {
  return onShelf(shelf, "step", palette, (s) => s.operationId, toFilter(view));
}

/** The shelf with a step starred or unstarred. */
export const starStep = (shelf: Shelf, operationId: string): Shelf => toggleFavourite(shelf, "step", operationId);

/** The shelf after a step was used (dropped on the canvas, added by its button). */
export const useStep = (shelf: Shelf, operationId: string, now: number): Shelf => touchRecent(shelf, "step", operationId, now);
