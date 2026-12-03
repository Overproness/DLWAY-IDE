"use client";
import { useEffect, useState } from "react";
import { HardDrive } from "lucide-react";
import { toast } from "sonner";
import { importDiskModel, isImportedFromDisk } from "@/lib/ml/browserModels";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { subscribeProject } from "@/lib/project-store";
import { getSavedModels, requestModelArtifact, requestSavedModels, subscribeModelArtifact, subscribeSavedModels } from "@/lib/workspace-store";

/** Models saved as files under the project folder. A pipeline reads models from browser storage, so
 *  each has to be imported once — after that it appears above as a draggable trained model. */
export function DiskModelsSection({ projectId }: { projectId: string }) {
  const [models, setModels] = useState<ModelRegistryEntry[]>(() => getSavedModels());
  const [importing, setImporting] = useState<string | null>(null);
  // Imported state derives from the project's assets, which change when an import finishes.
  const [, setRevision] = useState(0);

  useEffect(() => {
    requestSavedModels();
    const unsubscribeModels = subscribeSavedModels(setModels);
    const unsubscribeProject = subscribeProject(() => setRevision((r) => r + 1));
    return () => {
      unsubscribeModels();
      unsubscribeProject();
    };
  }, []);

  const diskModels = models.filter((m) => m.storage !== "browser");
  if (diskModels.length === 0) return null;

  const handleImport = (entry: ModelRegistryEntry) => {
    setImporting(entry.path);
    requestModelArtifact(entry.path);
    const unsubscribe = subscribeModelArtifact((snapshot) => {
      if (snapshot?.path !== entry.path) return;
      unsubscribe();
      if (!snapshot.file) {
        setImporting(null);
        toast.error(`Couldn't read ${entry.path} from the project folder.`);
        return;
      }
      void importDiskModel(projectId, entry, snapshot.file)
        .then((registered) => {
          if (registered) toast.success(`Imported "${entry.name}", drag it from Trained model.`);
          else toast.error(`Couldn't register "${entry.name}" in the project.`);
        })
        .finally(() => setImporting(null));
    });
  };

  return (
    <div className="mt-2 border-t border-studio-border pt-2">
      <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Saved on disk</p>
      {diskModels.map((entry) => {
        const imported = isImportedFromDisk(projectId, entry);
        return (
          <div key={entry.path} className="flex items-center gap-2 rounded-sm px-2 py-1.5">
            <HardDrive className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs" title={entry.path}>
                {entry.name}
              </p>
              <p className="truncate text-[10px] text-muted-foreground">{entry.path}</p>
            </div>
            <button
              type="button"
              disabled={imported || importing === entry.path}
              onClick={() => handleImport(entry)}
              className="shrink-0 rounded border border-studio-border px-1.5 py-0.5 text-[10px] font-medium hover:bg-muted/50 disabled:cursor-default disabled:opacity-50"
            >
              {imported ? "Imported" : importing === entry.path ? "Importing…" : "Import"}
            </button>
          </div>
        );
      })}
    </div>
  );
}
