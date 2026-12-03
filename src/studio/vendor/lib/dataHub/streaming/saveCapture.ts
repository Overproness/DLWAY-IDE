import { useDatasetStore } from "../store/datasetStore";
import { buildDataFrameVersionInput } from "@/lib/pipelines/assets/publishDataFrameAsVersion";
import { dfFromRecords } from "@/lib/ml/preprocessing/types";
import { getActiveProjectId } from "@/lib/project-store";
import type { StreamRecord } from "./records";

/** Each checkpoint is a complete dataset version, directly readable by pipeline Read Dataset. */
export async function saveCapture(projectId: string, name: string, rows: StreamRecord[], datasetId?: string): Promise<string> {
  const checkProject = () => {
    if (getActiveProjectId() !== projectId || useDatasetStore.getState().projectId !== projectId) throw new Error("The project changed. Return to the capture’s project before saving.");
  };
  checkProject();
  if (!rows.length) throw new Error("No records to save yet.");
  const version = await buildDataFrameVersionInput({ projectId, df: dfFromRecords(rows), createdBy: "import", label: `Stream capture · ${rows.length.toLocaleString()} records` });
  checkProject();
  if (datasetId) {
    await useDatasetStore.getState().addVersion(datasetId, version);
    return datasetId;
  }
  const dataset = await useDatasetStore.getState().addDataset({ name: name.trim() || "Stream capture", kind: "tabular", origin: "data_hub", tags: ["stream-capture"], initialVersion: version });
  return dataset.id;
}
