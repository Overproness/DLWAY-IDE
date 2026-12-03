// dashboard/StoryPanel.tsx
// Tableau-style Story: an ordered sequence of "story points," each one an existing bookmark
// (filters/cross-filter/slicer state) plus a caption. Deliberately NOT a parallel snapshot
// system — a story point IS a bookmark, replayed via the same applyBookmark() the Bookmarks
// panel already uses, with a caption layered on top (see DashboardBookmark.caption in types.ts).
import { useState } from "react";
import { BookOpen, ChevronDown, ChevronUp, Play, Plus, Presentation, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { DashboardBookmark, DashboardStory } from "./types";

interface StoryPanelProps {
  stories: DashboardStory[];
  bookmarks: DashboardBookmark[];
  onAdd: (name: string) => void;
  onUpdate: (id: string, updater: (s: DashboardStory) => DashboardStory) => void;
  onDelete: (id: string) => void;
  onUpdateBookmarkCaption: (bookmarkId: string, caption: string) => void;
  onPlay: (storyId: string) => void;
  /** Play the steps one after another, every `seconds`, once or round and round. */
  onSlideshow?: (storyId: string, seconds: number, loop: boolean) => void;
  onStopSlideshow?: () => void;
  slideshowing?: boolean;
}

function moveItem<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function StoryEditor({
  story,
  bookmarks,
  onUpdate,
  onUpdateBookmarkCaption,
}: {
  story: DashboardStory;
  bookmarks: DashboardBookmark[];
  onUpdate: (updater: (s: DashboardStory) => DashboardStory) => void;
  onUpdateBookmarkCaption: (bookmarkId: string, caption: string) => void;
}) {
  const [addingBookmarkId, setAddingBookmarkId] = useState("");
  const stepBookmarks = story.pointBookmarkIds
    .map((id) => bookmarks.find((b) => b.id === id))
    .filter((b): b is DashboardBookmark => !!b);
  const availableToAdd = bookmarks.filter((b) => !story.pointBookmarkIds.includes(b.id));

  return (
    <div className="space-y-1.5 pl-4 border-l border-studio-border ml-1.5">
      {stepBookmarks.length === 0 && (
        <div className="text-[10px] text-muted-foreground italic">No steps yet, add a bookmark below.</div>
      )}
      {stepBookmarks.map((b, i) => (
        <div key={b.id} className="space-y-1 bg-muted/20 rounded p-1.5">
          <div className="flex items-center gap-1">
            <span className="text-[9px] text-muted-foreground w-4 shrink-0">{i + 1}.</span>
            <span className="text-[10px] font-medium flex-1 truncate">{b.name}</span>
            <button
              disabled={i === 0}
              className="disabled:opacity-20"
              onClick={() => onUpdate((s) => ({ ...s, pointBookmarkIds: moveItem(s.pointBookmarkIds, i, i - 1) }))}
            >
              <ChevronUp className="h-3 w-3" />
            </button>
            <button
              disabled={i === stepBookmarks.length - 1}
              className="disabled:opacity-20"
              onClick={() => onUpdate((s) => ({ ...s, pointBookmarkIds: moveItem(s.pointBookmarkIds, i, i + 1) }))}
            >
              <ChevronDown className="h-3 w-3" />
            </button>
            <button
              className="text-muted-foreground hover:text-destructive"
              onClick={() => onUpdate((s) => ({ ...s, pointBookmarkIds: s.pointBookmarkIds.filter((id) => id !== b.id) }))}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <Input
            className="h-6 text-[10px]"
            placeholder="Caption for this step…"
            value={b.caption ?? ""}
            onChange={(e) => onUpdateBookmarkCaption(b.id, e.target.value)}
          />
        </div>
      ))}
      {availableToAdd.length > 0 && (
        <div className="flex items-center gap-1.5 pt-1">
          <select
            className="h-7 flex-1 text-[10px] rounded border border-studio-border bg-studio-bg px-1"
            value={addingBookmarkId}
            onChange={(e) => setAddingBookmarkId(e.target.value)}
          >
            <option value="">Add a bookmark as a step…</option>
            {availableToAdd.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2"
            disabled={!addingBookmarkId}
            onClick={() => {
              onUpdate((s) => ({ ...s, pointBookmarkIds: [...s.pointBookmarkIds, addingBookmarkId] }));
              setAddingBookmarkId("");
            }}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      {availableToAdd.length === 0 && bookmarks.length === 0 && (
        <div className="text-[9px] text-muted-foreground/70 pt-1">
          Capture a bookmark first (Bookmarks panel), story steps are built from bookmarks.
        </div>
      )}
    </div>
  );
}

export function StoryPanel({ stories, bookmarks, onAdd, onUpdate, onDelete, onUpdateBookmarkCaption, onPlay, onSlideshow, onStopSlideshow, slideshowing }: StoryPanelProps) {
  const [open, setOpen] = useState(false);
  const [seconds, setSeconds] = useState(5);
  const [loop, setLoop] = useState(false);
  const [name, setName] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={BookOpen} label="Stories" hint="Tell the dashboard as a sequence of bookmarks with captions" />
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3 space-y-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Stories</div>
        <ScrollArea className="max-h-72">
          <div className="space-y-1.5">
            {stories.map((s) => (
              <div key={s.id} className="space-y-1">
                <div className="group flex items-center gap-2 px-2 py-1.5 rounded text-xs hover:bg-muted/50">
                  <button
                    className="flex items-center gap-2 flex-1 min-w-0 text-left"
                    onClick={() => setExpandedId(expandedId === s.id ? null : s.id)}
                  >
                    {expandedId === s.id ? <ChevronUp className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />}
                    <span className="truncate">{s.name}</span>
                    <span className="text-[9px] text-muted-foreground shrink-0">({s.pointBookmarkIds.length})</span>
                  </button>
                  <button
                    className="text-primary hover:opacity-70 disabled:opacity-20 disabled:pointer-events-none"
                    disabled={s.pointBookmarkIds.length === 0}
                    title="Play story"
                    onClick={() => {
                      onPlay(s.id);
                      setOpen(false);
                    }}
                  >
                    <Play className="h-3.5 w-3.5" />
                  </button>
                  {onSlideshow && (
                    <button
                      className="text-primary hover:opacity-70 disabled:opacity-20 disabled:pointer-events-none"
                      disabled={s.pointBookmarkIds.length === 0}
                      aria-label={slideshowing ? "Stop the slide show" : `Slide show of ${s.name}`}
                      title={slideshowing ? "Stop the slide show" : "Slide show: play the steps one after another"}
                      onClick={() => {
                        if (slideshowing) onStopSlideshow?.();
                        else {
                          onSlideshow(s.id, Math.max(1, seconds), loop);
                          setOpen(false);
                        }
                      }}
                    >
                      {slideshowing ? <Square className="h-3.5 w-3.5" /> : <Presentation className="h-3.5 w-3.5" />}
                    </button>
                  )}
                  <button
                    className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
                    onClick={() => onDelete(s.id)}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                {expandedId === s.id && (
                  <StoryEditor
                    story={s}
                    bookmarks={bookmarks}
                    onUpdate={(updater) => onUpdate(s.id, updater)}
                    onUpdateBookmarkCaption={onUpdateBookmarkCaption}
                  />
                )}
              </div>
            ))}
            {stories.length === 0 && (
              <div className="text-[10px] text-muted-foreground p-2 text-center">
                No stories yet, name one below, then add bookmarks as steps.
              </div>
            )}
          </div>
        </ScrollArea>
        {onSlideshow && (
          <div className="flex items-center gap-2 border-t border-studio-border pt-2 text-[10px] text-muted-foreground">
            Slide show: every
            <Input className="h-6 w-14 text-xs" type="number" min={1} aria-label="Seconds per step" value={seconds} onChange={(e) => setSeconds(Math.max(1, Number(e.target.value) || 1))} />
            s
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> round and round
            </label>
          </div>
        )}
        <div className="flex items-center gap-1.5 border-t border-studio-border pt-2">
          <Input
            className="h-7 text-xs"
            placeholder="Story name…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && name.trim()) {
                onAdd(name.trim());
                setName("");
              }
            }}
          />
          <Button
            size="sm"
            className="h-7 px-2"
            disabled={!name.trim()}
            onClick={() => {
              onAdd(name.trim());
              setName("");
            }}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
