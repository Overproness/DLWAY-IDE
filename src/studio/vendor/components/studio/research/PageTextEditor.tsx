"use client";

// Correcting the text of one page by hand. Each block of the page is a field of its own, so what is
// changed stays tied to where it is on the page; a block that is emptied is removed, and a paragraph
// can be added. What is saved becomes blocks of supplied text on this same page.

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { applyPageEdit, editsFromPage, isUnchanged, MAX_BLOCK_CHARS, type BlockEdit } from "@/lib/research/ingestion/pageText";
import type { PaperPage } from "@/lib/research/types";
import { HubButton, IconButton } from "../datahub/ui/hub";
import { inputClass } from "./kit";
import { cn } from "@/lib/utils";

export function PageTextEditor({ page, busy, onSave, onCancel }: { page: PaperPage; busy: boolean; onSave: (edits: BlockEdit[]) => void; onCancel: () => void }) {
  const [edits, setEdits] = useState<BlockEdit[]>(() => (page.blocks.length ? editsFromPage(page) : [{ id: null, text: "" }]));
  const original = new Map(page.blocks.map((block) => [block.id, block.text]));
  const unchanged = isUnchanged(page, edits.filter((edit) => edit.id || edit.text.trim()));
  const tooLong = edits.some((edit) => edit.text.length > MAX_BLOCK_CHARS);
  // The same rules that will be applied when it is saved, so what cannot be saved is said before it is tried.
  let problem = tooLong ? `A block of text is limited to ${MAX_BLOCK_CHARS.toLocaleString()} characters.` : "";
  if (!problem && !unchanged) {
    try {
      applyPageEdit(page, edits, 0);
    } catch (error) {
      problem = error instanceof Error ? error.message : "This page cannot be saved as it is.";
    }
  }

  const change = (index: number, text: string) => setEdits((current) => current.map((edit, at) => (at === index ? { ...edit, text } : edit)));

  return (
    <div className="space-y-2.5">
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        Fix what was read wrongly, or type a page&apos;s text. Corrected blocks stay on page {page.page} and are quoted as supplied text. Empty a block to remove it.
      </p>
      <ul className="space-y-2">
        {edits.map((edit, index) => {
          const was = edit.id ? original.get(edit.id) : undefined;
          const touched = edit.id === null || was !== edit.text;
          return (
            <li key={edit.id ?? `new-${index}`} className={cn("rounded-[9px] border bg-background p-1.5", touched ? "border-primary/50" : "border-border")}>
              <textarea
                aria-label={edit.id ? `Text of block ${index + 1}` : "New paragraph"}
                value={edit.text}
                rows={Math.min(10, Math.max(2, Math.ceil(edit.text.length / 52) + edit.text.split("\n").length - 1))}
                onChange={(event) => change(index, event.target.value)}
                className={cn(inputClass, "h-auto min-h-0 resize-y border-transparent bg-transparent py-1 text-[12.5px] leading-relaxed")}
              />
              <div className="flex items-center gap-1.5 px-1 pb-0.5">
                <span className="font-mono text-[10px] text-muted-foreground">{edit.id === null ? "new paragraph" : touched ? "changed" : edit.id}</span>
                <span className="flex-1" />
                {touched && edit.id && (
                  <button type="button" onClick={() => change(index, was ?? "")} className="text-[11px] font-medium text-primary hover:underline">
                    Revert
                  </button>
                )}
                <IconButton aria-label={`Remove block ${index + 1}`} title="Remove this block" onClick={() => setEdits((current) => current.filter((_, at) => at !== index))}>
                  <Trash2 className="h-3 w-3" />
                </IconButton>
              </div>
            </li>
          );
        })}
      </ul>
      {problem && (
        <p role="alert" className="text-[12px] text-hub-danger">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <HubButton size="sm" variant="outline" onClick={() => setEdits((current) => [...current, { id: null, text: "" }])}>
          <Plus aria-hidden className="h-3 w-3" />
          Add paragraph
        </HubButton>
        <span className="flex-1" />
        <HubButton size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </HubButton>
        <HubButton size="sm" variant="solid" disabled={busy || unchanged || !!problem} onClick={() => onSave(edits)}>
          Save page text
        </HubButton>
      </div>
    </div>
  );
}
