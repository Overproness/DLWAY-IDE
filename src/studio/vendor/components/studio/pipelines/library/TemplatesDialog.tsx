"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { LayoutTemplate } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton, hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { candidatesFor } from "@/lib/pipelines/assets/references";
import { listDefinitionsByProject, saveDraft } from "@/lib/pipelines/definitions/revisionStore";
import { dashboardDatasetIds } from "@/lib/pipelines/report/dashboardBindings";
import { buildTemplate, PIPELINE_TEMPLATES, type PipelineTemplate } from "@/lib/pipelines/templates/templates";

interface TemplatesButtonProps {
  projectId: string;
  /** Opens the pipeline just made in the editor. */
  onOpen: (definitionId: string) => void;
}

/** "From a template": a starting point wired up from assets you pick. It makes a draft — nothing runs until you open it, look it over and run it. */
export function TemplatesButton({ projectId, onOpen }: TemplatesButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground">
        <LayoutTemplate className="h-3 w-3" /> Templates
      </button>
      <TemplatesDialog open={open} onOpenChange={setOpen} projectId={projectId} onCreated={onOpen} />
    </>
  );
}

function uniqueName(taken: string[], base: string): string {
  const lower = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!lower.has(base.trim().toLowerCase())) return base;
  for (let n = 2; ; n++) if (!lower.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
}

export function TemplatesDialog({ open, onOpenChange, projectId, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; projectId: string; onCreated: (definitionId: string) => void }) {
  const [templateId, setTemplateId] = useState(PIPELINE_TEMPLATES[0].id);
  const [picks, setPicks] = useState<Record<string, Record<string, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const template = PIPELINE_TEMPLATES.find((t) => t.id === templateId) as PipelineTemplate;
  const chosen = picks[templateId] ?? {};

  // What each slot can take, from the project as it is when the dialog is open. The dashboard's own datasets come first for the dashboard slot.
  const options = useMemo(() => {
    if (!open) return {};
    const dashboardFirst = dashboardDatasetIds(projectId);
    return Object.fromEntries(
      template.slots.map((slot) => {
        const found = candidatesFor(projectId, slot.types, slot.accepts);
        return [slot.id, slot.id === "dashboard" ? [...found].sort((a, b) => Number(dashboardFirst.includes(b.id)) - Number(dashboardFirst.includes(a.id))) : found];
      }),
    );
  }, [open, projectId, template]);

  const missingRequired = template.slots.filter((slot) => !slot.optional && !chosen[slot.id]);

  const create = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const names = Object.fromEntries(template.slots.flatMap((slot) => (chosen[slot.id] ? [[slot.id, options[slot.id]?.find((o) => o.id === chosen[slot.id])?.name ?? ""]] : [])));
      const built = await buildTemplate(projectId, templateId, chosen, names);
      if (!built.ok) {
        setProblem(built.message);
        return;
      }
      const taken = (await listDefinitionsByProject(projectId)).filter((d) => !d.archived).map((d) => d.name);
      const definition = await saveDraft({ projectId, name: uniqueName(taken, built.name), nodes: built.nodes, edges: built.edges, layout: built.layout, description: template.description });
      toast.success(`Created "${definition.name}" as a draft. Look it over, then run it.`);
      onOpenChange(false);
      onCreated(definition.id);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Start from a template</DialogTitle>
          <DialogDescription>Pick what it should use from this project. You get a draft pipeline with the steps already connected; nothing runs until you run it.</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-[18rem] grid-cols-[15rem_1fr] gap-4">
          <ul className="space-y-1" aria-label="Templates">
            {PIPELINE_TEMPLATES.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={t.id === templateId}
                  onClick={() => {
                    setTemplateId(t.id);
                    setProblem(null);
                  }}
                  className={`w-full rounded-md border px-2.5 py-2 text-left text-xs ${t.id === templateId ? "border-primary bg-primary/10" : "border-border hover:bg-muted"}`}
                >
                  <span className="font-medium">{t.name}</span>
                </button>
              </li>
            ))}
          </ul>

          <div className="min-w-0 space-y-3">
            <p className="text-xs leading-snug text-muted-foreground">{template.description}</p>
            <ol className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground" aria-label="Steps">
              {template.outline.map((step, i) => (
                <li key={step} className="flex items-center gap-1">
                  {i > 0 && <span aria-hidden>→</span>}
                  <span className="rounded bg-foreground/[0.07] px-1.5 py-0.5">{step}</span>
                </li>
              ))}
            </ol>
            {template.slots.map((slot) => {
              const available = options[slot.id] ?? [];
              return (
                <label key={slot.id} className="block text-xs">
                  <span className="font-medium">
                    {slot.label}
                    {slot.optional && <span className="font-normal text-muted-foreground"> (optional)</span>}
                  </span>
                  <span className="block text-[10px] text-muted-foreground">{slot.help}</span>
                  <select
                    aria-label={slot.label}
                    className={`${hubSelectClass} mt-1 w-full`}
                    value={chosen[slot.id] ?? ""}
                    onChange={(e) => setPicks((prev) => ({ ...prev, [templateId]: { ...(prev[templateId] ?? {}), [slot.id]: e.target.value } }))}
                  >
                    <option value="">{slot.optional ? "None, skip this step" : available.length === 0 ? "Nothing of this kind in the project yet" : "Choose…"}</option>
                    {available.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
            {problem && (
              <p role="alert" className="rounded-md border border-hub-danger/40 bg-hub-danger/10 px-2.5 py-1.5 text-xs text-hub-danger">
                {problem}
              </p>
            )}
            <HubButton variant="gradient" size="md" busy={busy} disabled={busy || missingRequired.length > 0} onClick={() => void create()}>
              Create the pipeline
            </HubButton>
            {missingRequired.length > 0 && <p className="text-[10px] text-muted-foreground">Still to choose: {missingRequired.map((s) => s.label.toLowerCase()).join(", ")}.</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
