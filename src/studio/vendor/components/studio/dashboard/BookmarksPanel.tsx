// dashboard/BookmarksPanel.tsx
// Power BI-style Bookmarks pane: capture the current page's filter/slicer/selection state — and which visuals are hidden and what the parameters say, so a bookmark can bring back a chart
// instead of a table — under a name (and a group), then click to replay it later. A bookmark can be the viewer's own: it is kept in their browser and is not part of the dashboard.
import { useState } from "react";
import { Bookmark as BookmarkIcon, Plus, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { DashboardBookmark } from "./types";
import { groupBookmarks } from "./interactions";

interface BookmarksPanelProps {
  bookmarks: DashboardBookmark[];
  onApply: (bookmark: DashboardBookmark) => void;
  onCapture: (name: string, options?: { group?: string; personal?: boolean }) => void;
  onDelete: (id: string) => void;
}

export function BookmarksPanel({ bookmarks, onApply, onCapture, onDelete }: BookmarksPanelProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [group, setGroup] = useState("");
  const [personal, setPersonal] = useState(false);
  const groups = groupBookmarks(bookmarks);
  const capture = () => {
    if (!name.trim()) return;
    onCapture(name.trim(), { group: group.trim() || undefined, personal });
    setName("");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={BookmarkIcon} label="Bookmarks" hint="Keep the filters and picks as a bookmark and come back to it" />
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3 space-y-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Bookmarks</div>
        <ScrollArea className="max-h-56">
          <div className="space-y-1.5">
            {groups.map((g) => (
              <div key={g.group || "(none)"} className="space-y-0.5">
                {g.group && <div className="px-2 pt-1 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/70">{g.group}</div>}
                {g.bookmarks.map((b) => (
                  <div
                    key={b.id}
                    className="group flex items-center gap-2 px-2 py-1.5 rounded text-xs cursor-pointer hover:bg-muted/50"
                    onClick={() => {
                      onApply(b);
                      setOpen(false);
                    }}
                  >
                    {b.personal ? <User className="h-3 w-3 text-primary shrink-0" aria-label="Yours only" /> : <BookmarkIcon className="h-3 w-3 text-muted-foreground shrink-0" />}
                    <span className="truncate flex-1">{b.name}</span>
                    <button
                      className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                      aria-label={`Delete ${b.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(b.id);
                      }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            ))}
            {bookmarks.length === 0 && (
              <div className="text-[10px] text-muted-foreground p-2 text-center">
                No bookmarks yet, capture the current filters/slicers below.
              </div>
            )}
          </div>
        </ScrollArea>
        <div className="space-y-1.5 border-t border-studio-border pt-2">
          <Input
            className="h-7 text-xs"
            placeholder="Bookmark name…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") capture();
            }}
          />
          <div className="flex items-center gap-1.5">
            <Input className="h-7 text-xs" placeholder="Group (optional)" list="bookmark-groups" value={group} onChange={(e) => setGroup(e.target.value)} />
            <datalist id="bookmark-groups">
              {groups.filter((g) => g.group).map((g) => (
                <option key={g.group} value={g.group} />
              ))}
            </datalist>
            <Button size="sm" className="h-7 px-2" aria-label="Capture the bookmark" disabled={!name.trim()} onClick={capture}>
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} /> Mine only (kept in this browser, not in the dashboard)
          </label>
        </div>
      </PopoverContent>
    </Popover>
  );
}
