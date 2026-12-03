"use client";
import { useState } from "react";
import { Info, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MAX_DESCRIPTION_LENGTH, MAX_TAG_LENGTH, MAX_TAGS, normalizeTags } from "@/lib/pipelines/definitions/revisionStore";

interface PipelineDetailsPopoverProps {
  description: string;
  tags: string[];
  onChange: (details: { description: string; tags: string[] }) => void;
  disabled?: boolean;
}

/** What a pipeline is for, and labels for finding it in the library. Saved with the pipeline (the Save button), like everything else on the canvas. */
export function PipelineDetailsPopover({ description, tags, onChange, disabled }: PipelineDetailsPopoverProps) {
  const [draftTag, setDraftTag] = useState("");
  const filled = description.trim() !== "" || tags.length > 0;

  const addTags = (raw: string) => {
    const merged = normalizeTags([...tags, ...raw.split(",")]) ?? [];
    onChange({ description, tags: merged });
    setDraftTag("");
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title="Description and tags"
          aria-label="Description and tags"
          className={`rounded-md p-1.5 hover:bg-foreground/[0.08] disabled:opacity-50 ${filled ? "text-primary" : "text-muted-foreground hover:text-foreground"}`}
        >
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 p-3" data-testid="pipeline-details">
        <label className="block text-[11px] font-medium text-muted-foreground">
          Description
          <textarea
            value={description}
            maxLength={MAX_DESCRIPTION_LENGTH}
            rows={3}
            onChange={(e) => onChange({ description: e.target.value, tags })}
            placeholder="What this pipeline is for, and anything someone running it should know"
            className="mt-1 w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs font-normal text-foreground outline-none focus:border-primary/60"
          />
          <span className="block text-right text-[10px] font-normal">
            {description.length}/{MAX_DESCRIPTION_LENGTH}
          </span>
        </label>

        <div>
          <p className="text-[11px] font-medium text-muted-foreground">
            Tags <span className="font-normal">({tags.length}/{MAX_TAGS})</span>
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            {tags.map((tag) => (
              <span key={tag} className="inline-flex items-center gap-1 rounded bg-foreground/[0.08] px-1.5 py-0.5 text-[11px]">
                {tag}
                <button type="button" aria-label={`Remove tag ${tag}`} className="text-muted-foreground hover:text-foreground" onClick={() => onChange({ description, tags: tags.filter((t) => t !== tag) })}>
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>
          <input
            value={draftTag}
            maxLength={MAX_TAG_LENGTH * 3}
            disabled={tags.length >= MAX_TAGS}
            placeholder={tags.length >= MAX_TAGS ? "That's the most tags" : "Add a tag: Enter or comma"}
            aria-label="Add a tag"
            onChange={(e) => (e.target.value.includes(",") ? addTags(e.target.value) : setDraftTag(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && draftTag.trim() !== "") {
                e.preventDefault();
                addTags(draftTag);
              }
            }}
            onBlur={() => draftTag.trim() !== "" && addTags(draftTag)}
            className="mt-1.5 w-full rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/60 disabled:opacity-60"
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
