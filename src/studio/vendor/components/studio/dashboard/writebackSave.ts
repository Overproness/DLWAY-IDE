// dashboard/writebackSave.ts
// Saves a viewer's write-back as a new version of the dataset the dashboard reads. The edits were made on a version the viewer was looking at; if someone saved a newer one since, nothing is written and
// the viewer is told to reload (their edits are not silently laid over a table that has moved). The person, the roles and what changed go to the activity log.
import { createEngine } from "@/lib/dataHub/engine";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { recordActivity } from "@/lib/governance/activity";
import { loadVersionFrame } from "@/lib/pipelines/assets/loadVersionFrame";
import { publishDataFrameAsVersion } from "@/lib/pipelines/assets/publishDataFrameAsVersion";
import { resolveDatasetVersion } from "@/lib/pipelines/assets/resolveDatasetVersion";
import { describeChanges, mayWriteBack, planWriteback, type WritebackChange, type WritebackConfig, type WritebackEdit } from "./writeback";

export type WritebackResult =
  | { ok: true; version: DatasetVersion; changes: WritebackChange[]; message: string }
  | { ok: false; message: string; conflict?: boolean; problems?: string[] };

export async function saveWriteback(input: {
  projectId: string;
  datasetId: string;
  /** The version the viewer was editing. */
  baseVersionId: string;
  config: WritebackConfig;
  edits: readonly WritebackEdit[];
  newRows?: readonly Record<string, unknown>[];
  person: string;
  roles?: readonly string[];
  engine?: EngineHandle;
  datasetName?: string;
}): Promise<WritebackResult> {
  const { projectId, datasetId, config } = input;
  if (!mayWriteBack(config, input.person, input.roles ?? [])) return { ok: false, message: `${input.person || "This person"} is not allowed to save changes to this table.` };
  if (input.edits.length === 0 && (input.newRows ?? []).length === 0) return { ok: false, message: "There is nothing to save." };

  const current = await resolveDatasetVersion(projectId, datasetId, { policy: "latestReady" });
  if (!current.ok) return { ok: false, message: current.message };
  if (current.version.id !== input.baseVersionId) {
    return { ok: false, conflict: true, message: `Someone saved a newer version (v${current.version.versionNumber}) while you were editing. Reload the table and make your changes again.` };
  }

  const engine = input.engine ?? (await createEngine());
  try {
    const loaded = await loadVersionFrame({
      projectId,
      ref: { kind: "Dataset", projectId, assetId: datasetId, versionId: current.version.id },
      engine,
      tableName: `writeback-${crypto.randomUUID()}`,
      label: "The table being edited",
    });
    if (!loaded.ok) return { ok: false, message: loaded.message };
    const plan = planWriteback(loaded.df, config, input.edits, input.newRows ?? []);
    if (!plan.ok) return { ok: false, message: plan.message, problems: plan.problems };
    if (plan.changes.length === 0) return { ok: false, message: "Nothing is different from what the table already has." };

    const summary = describeChanges(plan.changes);
    const version = await publishDataFrameAsVersion({
      projectId,
      datasetId,
      df: plan.df,
      engine,
      createdBy: "manual",
      label: `Write-back by ${input.person || "a viewer"}: ${summary}`,
      inputVersionIds: [current.version.id],
    });
    await recordActivity(projectId, {
      kind: "edit",
      action: `Wrote back to ${input.datasetName ?? "a table"} (${summary})`,
      target: datasetId,
      detail: plan.changes
        .slice(0, 50)
        .map((c) => (c.kind === "cell" ? `${Object.values(c.key).join("/")} ${c.column}: ${c.from ?? ""} → ${c.to ?? ""}` : `new row ${Object.values(c.key).join("/")}`))
        .join("; "),
      by: input.person || undefined,
    });
    return { ok: true, version, changes: plan.changes, message: `Saved as v${version.versionNumber}: ${summary}.` };
  } finally {
    if (!input.engine) await engine.close();
  }
}
