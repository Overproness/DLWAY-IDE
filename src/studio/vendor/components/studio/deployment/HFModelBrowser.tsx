"use client";

import { useCallback, useState } from "react";
import { Loader2, Search, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAccountStore } from "@/lib/account-store";
import { searchHubModels, type HubModelSummary } from "@/lib/fineTune/hubSearch";
import { HF_TASK_OPTIONS, type HFModelSelection } from "@/lib/ml/huggingFacePipeline";

type HFModelSummary = HubModelSummary;

interface HFModelBrowserProps {
  /** Reused by both Deployment (inference) and the Fine-Tune view (base-model picker). The second
   *  argument is the task the Hub itself lists for the model, which may be none DLWAY knows —
   *  `selection.task` is then only a default. */
  onSelect: (selection: HFModelSelection, pipelineTag?: string | null) => void;
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/** Falls back to the current HF_TASK_OPTIONS default when a model's pipeline_tag isn't one we know. */
function resolveTask(pipelineTag: string | null): string {
  return HF_TASK_OPTIONS.some((t) => t.value === pipelineTag) ? (pipelineTag as string) : HF_TASK_OPTIONS[0].value;
}

export function HFModelBrowser({ onSelect }: HFModelBrowserProps) {
  const getValidToken = useAccountStore((state) => state.getValidToken);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<HFModelSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSearch = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setError(null);
    try {
      // The Hub's search is public: a lapsed DLWAY session only means it is asked directly.
      const token = await getValidToken().catch(() => null);
      const models = await searchHubModels(trimmed, { token });
      setResults(models);
      if (models.length === 0) setError("No models found for that search.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResults([]);
    } finally {
      setSearching(false);
    }
  }, [query, getValidToken]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input
          placeholder="Search Hugging Face models…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !searching) handleSearch();
          }}
          className="h-8 flex-1 rounded-md border border-studio-border bg-studio-bg px-3 text-xs outline-none focus:ring-1 focus:ring-primary"
        />
        <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={handleSearch} disabled={searching || !query.trim()}>
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          Search
        </Button>
      </div>
      {error && <p className="text-[11px] text-destructive">{error}</p>}
      {results.length > 0 && (
        <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto">
          {results.map((model) => (
            <button
              key={model.modelId}
              onClick={() => onSelect({ modelId: model.modelId, task: resolveTask(model.pipelineTag) }, model.pipelineTag)}
              className="flex items-center justify-between gap-2 rounded-md border border-studio-border p-2 text-left hover:bg-muted/40"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium">{model.modelId}</p>
                <p className="truncate text-[10px] text-muted-foreground">
                  {model.pipelineTag ?? "unknown task"} · {formatCount(model.downloads)} downloads · {formatCount(model.likes)} likes
                </p>
              </div>
              {model.gated && <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
