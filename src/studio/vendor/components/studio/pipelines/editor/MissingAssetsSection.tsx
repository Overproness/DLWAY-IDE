"use client";
import { Callout, HubButton, hubSelectClass, SectionLabel } from "@/components/studio/datahub/ui/hub";
import { candidatesFor, type Unresolved } from "@/lib/pipelines/assets/references";

interface MissingAssetsSectionProps {
  projectId: string;
  missing: Unresolved[];
  /** Display names of the steps, by id. */
  names: Map<string, string>;
  /** A replacement was chosen (`choice` is the asset's id); for a missing dataset version there is none. */
  onReplace: (missing: Unresolved, choice?: string) => void;
  disabled?: boolean;
}

/** Steps that point at assets this project doesn't have — typically after importing a pipeline or
 *  copying one from another project — each with a way to choose what to use instead. Nothing is guessed. */
export function MissingAssetsSection({ projectId, missing, names, onReplace, disabled }: MissingAssetsSectionProps) {
  if (missing.length === 0) return null;

  return (
    <div>
      <SectionLabel>Missing assets</SectionLabel>
      <div className="mt-2">
        <Callout tone="warn">
          <p className="mb-1.5">
            {missing.length === 1 ? "A step points at something" : `${missing.length} steps' settings point at things`} this project doesn&rsquo;t have. Choose what to use instead; the pipeline can&rsquo;t run until you do.
          </p>
          <ul className="space-y-2.5">
            {missing.map((m) => {
              const step = names.get(m.nodeId) ?? m.nodeId;
              const options = m.kind === "asset" ? candidatesFor(projectId, m.types) : [];
              return (
                <li key={`${m.nodeId}:${m.path}`}>
                  <p className="text-[11px] font-medium">
                    {step}: {m.label.toLowerCase()}
                    {m.currentId && <span className="font-mono font-normal text-muted-foreground"> ({m.currentId.length > 18 ? `${m.currentId.slice(0, 17)}…` : m.currentId})</span>}
                  </p>
                  {m.kind === "pin" ? (
                    <div className="mt-1 flex items-center gap-2">
                      <span className="text-[10px] text-muted-foreground">The version it was pinned to isn&rsquo;t in this project.</span>
                      <HubButton variant="outline" size="sm" disabled={disabled} onClick={() => onReplace(m)}>
                        Use the latest version
                      </HubButton>
                    </div>
                  ) : options.length === 0 ? (
                    <p className="mt-0.5 text-[10px] text-muted-foreground">There is nothing of that kind in this project yet, add one first.</p>
                  ) : (
                    <select
                      aria-label={`Replace ${m.label.toLowerCase()} for ${step}`}
                      className={`${hubSelectClass} mt-1 w-full`}
                      value=""
                      disabled={disabled}
                      onChange={(e) => e.target.value && onReplace(m, e.target.value)}
                    >
                      <option value="">Choose a {m.label.toLowerCase()}…</option>
                      {options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  )}
                </li>
              );
            })}
          </ul>
        </Callout>
      </div>
    </div>
  );
}
