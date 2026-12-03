// library/ShelfButtons.tsx
// A star and an "add to a collection" menu on a piece of content in a library: the star puts it on the favourites; the menu puts it in (or takes it out of) a collection.
import { useState } from "react";
import { FolderPlus, Star } from "lucide-react";
import { collectionsOf, isFavourite, type ShelfKind } from "@/lib/library/shelf";
import type { useShelf } from "./useShelf";

export function ShelfButtons({ library, kind, id, name }: { library: ReturnType<typeof useShelf>; kind: ShelfKind; id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const fav = isFavourite(library.shelf, kind, id);
  const inside = new Set(collectionsOf(library.shelf, kind, id).map((c) => c.id));
  return (
    <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-0.5">
      <button type="button" className={`rounded p-1 hover:bg-muted ${fav ? "text-amber-500" : "text-muted-foreground/60"}`} aria-pressed={fav} aria-label={fav ? `Remove ${name} from favourites` : `Add ${name} to favourites`} onClick={(e) => { e.stopPropagation(); library.toggleFavourite(kind, id); }}>
        <Star className="h-3.5 w-3.5" fill={fav ? "currentColor" : "none"} />
      </button>
      {library.shelf.collections.length > 0 && (
        <div className="relative">
          <button type="button" className="rounded p-1 text-muted-foreground/60 hover:bg-muted" aria-label={`Collections for ${name}`} aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          {open && (
            <div className="absolute right-0 top-6 w-44 rounded-md border border-border bg-popover p-1 text-xs shadow-lg" role="menu">
              {library.shelf.collections.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 hover:bg-muted">
                  <input type="checkbox" checked={inside.has(c.id)} onChange={(e) => (e.target.checked ? library.addTo(c.id, kind, id) : library.removeFrom(c.id, kind, id))} /> {c.name}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
