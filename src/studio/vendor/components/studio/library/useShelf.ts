// library/useShelf.ts
// The favourites, recents and collections of a project, kept current, with the operations on them.
import { useCallback, useEffect, useState } from "react";
import { getActiveProjectId } from "@/lib/project-store";
import { addToCollection, createCollection, deleteCollection, loadShelf, removeFromCollection, saveShelf, SHELF_EVENT, toggleFavourite, touchRecent, type Shelf, type ShelfKind } from "@/lib/library/shelf";

export function useShelf(projectId: string | null | undefined = getActiveProjectId()) {
  const [shelf, setShelf] = useState<Shelf>(() => loadShelf(projectId));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the lists are read from this browser when the project changes
    setShelf(loadShelf(projectId));
    const on = () => setShelf(loadShelf(projectId));
    window.addEventListener(SHELF_EVENT, on);
    return () => window.removeEventListener(SHELF_EVENT, on);
  }, [projectId]);
  const change = useCallback((fn: (s: Shelf) => Shelf) => {
    const next = fn(loadShelf(projectId));
    saveShelf(projectId, next);
    setShelf(next);
  }, [projectId]);
  const newId = () => globalThis.crypto.randomUUID();
  return {
    shelf,
    toggleFavourite: (kind: ShelfKind, id: string) => change((s) => toggleFavourite(s, kind, id)),
    touch: (kind: ShelfKind, id: string) => change((s) => touchRecent(s, kind, id, Date.now())),
    createCollection: (name: string) => change((s) => createCollection(s, name, newId)),
    deleteCollection: (id: string) => change((s) => deleteCollection(s, id)),
    addTo: (collectionId: string, kind: ShelfKind, id: string) => change((s) => addToCollection(s, collectionId, kind, id)),
    removeFrom: (collectionId: string, kind: ShelfKind, id: string) => change((s) => removeFromCollection(s, collectionId, kind, id)),
  };
}
