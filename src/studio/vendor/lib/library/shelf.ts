// lib/library/shelf.ts
// Favourites, recents and collections of content: a star puts something on a short list to come back to; the things opened last are remembered; a collection is a named group (Weekly reporting, Finance) that
// holds pipelines, datasets and dashboards together. Kept in this browser for the project, per kind of content, so a list does not grow with everything ever opened.
export type ShelfKind = "pipeline" | "dataset" | "dashboard" | "model" | "step";

export interface Collection {
  id: string;
  name: string;
  /** What is in it, in the order it was added: `kind:id`. */
  items: string[];
}

export interface Shelf {
  favourites: string[];
  /** The last opened first: `kind:id`. */
  recents: { item: string; at: number }[];
  collections: Collection[];
}

export const RECENT_LIMIT = 20;
export const emptyShelf = (): Shelf => ({ favourites: [], recents: [], collections: [] });
export const itemKey = (kind: ShelfKind, id: string): string => `${kind}:${id}`;

export const isFavourite = (shelf: Shelf, kind: ShelfKind, id: string): boolean => shelf.favourites.includes(itemKey(kind, id));

export function toggleFavourite(shelf: Shelf, kind: ShelfKind, id: string): Shelf {
  const key = itemKey(kind, id);
  return { ...shelf, favourites: shelf.favourites.includes(key) ? shelf.favourites.filter((k) => k !== key) : [...shelf.favourites, key] };
}

/** Remembers that something was opened: it goes to the front, once, and the oldest drop off. */
export function touchRecent(shelf: Shelf, kind: ShelfKind, id: string, now: number): Shelf {
  const key = itemKey(kind, id);
  return { ...shelf, recents: [{ item: key, at: now }, ...shelf.recents.filter((r) => r.item !== key)].slice(0, RECENT_LIMIT) };
}

export function createCollection(shelf: Shelf, name: string, newId: () => string): Shelf {
  const trimmed = name.trim();
  if (trimmed === "") throw new Error("A collection needs a name.");
  if (shelf.collections.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) throw new Error(`There is already a collection called “${trimmed}”.`);
  return { ...shelf, collections: [...shelf.collections, { id: newId(), name: trimmed, items: [] }] };
}

export const renameCollection = (shelf: Shelf, id: string, name: string): Shelf => {
  const trimmed = name.trim();
  if (trimmed === "") throw new Error("A collection needs a name.");
  if (shelf.collections.some((c) => c.id !== id && c.name.toLowerCase() === trimmed.toLowerCase())) throw new Error(`There is already a collection called “${trimmed}”.`);
  return { ...shelf, collections: shelf.collections.map((c) => (c.id === id ? { ...c, name: trimmed } : c)) };
};

export const deleteCollection = (shelf: Shelf, id: string): Shelf => ({ ...shelf, collections: shelf.collections.filter((c) => c.id !== id) });

export function addToCollection(shelf: Shelf, collectionId: string, kind: ShelfKind, id: string): Shelf {
  if (!shelf.collections.some((c) => c.id === collectionId)) throw new Error("That collection is gone.");
  const key = itemKey(kind, id);
  return { ...shelf, collections: shelf.collections.map((c) => (c.id === collectionId && !c.items.includes(key) ? { ...c, items: [...c.items, key] } : c)) };
}

export const removeFromCollection = (shelf: Shelf, collectionId: string, kind: ShelfKind, id: string): Shelf => ({ ...shelf, collections: shelf.collections.map((c) => (c.id === collectionId ? { ...c, items: c.items.filter((k) => k !== itemKey(kind, id)) } : c)) });

/** Which collections hold something. */
export const collectionsOf = (shelf: Shelf, kind: ShelfKind, id: string): Collection[] => shelf.collections.filter((c) => c.items.includes(itemKey(kind, id)));

/** Something that is gone from the project is gone from every list. */
export function forget(shelf: Shelf, kind: ShelfKind, id: string): Shelf {
  const key = itemKey(kind, id);
  return { favourites: shelf.favourites.filter((k) => k !== key), recents: shelf.recents.filter((r) => r.item !== key), collections: shelf.collections.map((c) => ({ ...c, items: c.items.filter((k) => k !== key) })) };
}

export type ShelfFilter = { by: "all" } | { by: "favourites" } | { by: "recent" } | { by: "collection"; id: string };

/** The items of one kind that a filter lets through, in the order the filter gives: recents newest first, a collection in the order it was filled, the rest as they came. */
export function onShelf<T>(shelf: Shelf, kind: ShelfKind, items: readonly T[], idOf: (item: T) => string, filter: ShelfFilter): T[] {
  const byId = new Map(items.map((i) => [idOf(i), i]));
  const prefix = `${kind}:`;
  const resolve = (keys: string[]): T[] => keys.filter((k) => k.startsWith(prefix)).map((k) => byId.get(k.slice(prefix.length))).filter((x): x is T => x !== undefined);
  switch (filter.by) {
    case "all": return [...items];
    case "favourites": return items.filter((i) => isFavourite(shelf, kind, idOf(i)));
    case "recent": return resolve(shelf.recents.map((r) => r.item));
    case "collection": return resolve(shelf.collections.find((c) => c.id === filter.id)?.items ?? []);
  }
}

// ── keeping it ────────────────────────────────────────────────────────────────

const keyOf = (projectId: string): string => `dlway:shelf:${projectId}`;
export const SHELF_EVENT = "studio:shelfChanged";

export function loadShelf(projectId: string | null | undefined, storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): Shelf {
  if (!projectId || !storage) return emptyShelf();
  try {
    const parsed = JSON.parse(storage.getItem(keyOf(projectId)) ?? "null") as Partial<Shelf> | null;
    return { favourites: Array.isArray(parsed?.favourites) ? parsed!.favourites : [], recents: Array.isArray(parsed?.recents) ? parsed!.recents : [], collections: Array.isArray(parsed?.collections) ? parsed!.collections : [] };
  } catch {
    return emptyShelf();
  }
}

export function saveShelf(projectId: string | null | undefined, shelf: Shelf, storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  if (!projectId || !storage) return;
  try {
    storage.setItem(keyOf(projectId), JSON.stringify(shelf));
  } catch {
    /* storage that cannot be written keeps the lists as they were */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SHELF_EVENT, { detail: { projectId } }));
}
