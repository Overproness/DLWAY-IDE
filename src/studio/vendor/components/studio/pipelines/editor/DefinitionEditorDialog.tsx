"use client";
import { useEffect, useState } from "react";
import { FileJson } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "@/components/studio/datahub/ui/hub";
import { applyDefinitionText, workingCopyText, type AppliedText, type WorkingCopy } from "@/lib/pipelines/portability/workingCopy";

interface DefinitionEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  /** The canvas as it is now. */
  working: WorkingCopy;
  /** Puts the applied text on the canvas, unsaved. */
  onApply: (applied: Extract<AppliedText, { ok: true }>) => void;
}

/** The pipeline as text — exactly what Export writes for the canvas now — and a way to edit it. Applying checks the text the way an import does
 *  (so a mistake is refused with its reason and the canvas stays as it was), then puts the result on the canvas unsaved. */
export function DefinitionEditorDialog({ open, onOpenChange, projectId, working, onApply }: DefinitionEditorDialogProps) {
  const [original, setOriginal] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Read when the dialog opens: what the canvas holds then is what the text starts as.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void workingCopyText(projectId, working)
      .then((written) => {
        if (cancelled) return;
        setOriginal(written);
        setText(written);
        setProblem(null);
        setNotes([]);
      })
      .catch((err) => {
        if (!cancelled) setProblem(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // `working` is deliberately not a dependency: editing the canvas behind an open dialog must not overwrite what is being typed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  const changed = original !== null && text !== original;

  const apply = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await applyDefinitionText(projectId, text, working);
      if (!result.ok) {
        setProblem(result.message);
        return;
      }
      onApply(result);
      setNotes(result.notes);
      if (result.notes.length === 0) onOpenChange(false);
      else setOriginal(text); // applied; the notes stay on screen so they are read
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileJson className="h-4 w-4" /> Definition
          </DialogTitle>
          <DialogDescription>
            The pipeline as it is on the canvas now, as Export would write it. Edit it and apply: the same checks as an import run first, and the canvas changes only if they pass. Nothing is saved until you save.
          </DialogDescription>
        </DialogHeader>

        {original === null && !problem && <p className="text-xs text-muted-foreground">Reading…</p>}
        {original !== null && (
          <textarea
            aria-label="Pipeline definition"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-[48vh] w-full resize-none rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-snug outline-none focus:border-primary/60"
          />
        )}
        {problem && (
          <p role="alert" className="rounded-md border border-hub-danger/40 bg-hub-danger/10 px-2.5 py-1.5 text-xs text-hub-danger" data-testid="definition-problem">
            {problem}
          </p>
        )}
        {notes.length > 0 && (
          <div className="rounded-md border border-hub-warn/40 bg-hub-warn/10 px-2.5 py-1.5 text-xs" data-testid="definition-notes">
            <p className="font-medium">Applied. Worth a look:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex items-center justify-end gap-2">
          <HubButton variant="outline" size="sm" disabled={!changed || busy} onClick={() => setText(original ?? "")}>
            Revert the text
          </HubButton>
          <HubButton variant="gradient" size="sm" busy={busy} disabled={!changed || busy} onClick={() => void apply()}>
            Apply to the canvas
          </HubButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
