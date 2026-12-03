// Reads saved models/checkpoints directly off disk via the File System Access
// API — there is intentionally no separate persisted index. "Does this project
// have a trained, saved model" is answered by listing <project>/models/, so
// the answer can never drift out of sync with what's actually on disk.
//
// Directory handles are typed `any` to match the existing convention in
// CodeEditor.tsx (`rootDirHandleRef = useRef<any>(null)`) — the File System
// Access API isn't fully covered by this project's TS DOM lib version.

import {
  isValidModelArtifactFile,
  type ModelArtifactFile,
  type ModelArtifactModality,
  type ModelEncoderRef,
} from "./modelArtifact";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirHandle = any;

export const MODELS_DIR = "models";
export const CHECKPOINTS_DIR = "checkpoints";

export interface ModelRegistryEntry {
  /** The model's own name (ModelArtifactFile.modelName), not the file name. */
  name: string;
  /** Project-relative path, e.g. "models/my-model.json". */
  path: string;
  kind: "model" | "checkpoint";
  modality: ModelArtifactModality;
  framework: "tfjs";
  savedAt: string;
  sizeBytes: number;
  trainingState?: ModelArtifactFile["trainingState"];
  /** Where the model lives. Absent means a file under the project folder's models/ directory. */
  storage?: "disk" | "browser";
  /** The project asset of a browser-stored model (its `path` is `browser:<assetId>`). */
  assetId?: string;
  /** Set when the model is a head on a pretrained encoder: its input is that encoder's vector, not a table's columns or raw pixels. */
  encoder?: ModelEncoderRef;
}

async function readArtifactEntry(
  dirHandle: DirHandle,
  filename: string,
): Promise<{ file: ModelArtifactFile; sizeBytes: number } | null> {
  try {
    const fileHandle = await dirHandle.getFileHandle(filename);
    const file = await fileHandle.getFile();
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!isValidModelArtifactFile(parsed)) return null;
    return { file: parsed, sizeBytes: file.size };
  } catch {
    return null;
  }
}

function toEntry(
  path: string,
  file: ModelArtifactFile,
  sizeBytes: number,
): ModelRegistryEntry {
  return {
    name: file.modelName,
    path,
    kind: file.kind,
    modality: file.modality,
    framework: file.framework,
    savedAt: file.savedAt,
    sizeBytes,
    trainingState: file.trainingState,
    encoder: file.encoder,
  };
}

/** Lists all fully-trained models saved under <project>/models/*.json. */
export async function listSavedModels(
  rootDirHandle: DirHandle,
): Promise<ModelRegistryEntry[]> {
  if (!rootDirHandle) return [];
  const entries: ModelRegistryEntry[] = [];
  try {
    const modelsDir = await rootDirHandle.getDirectoryHandle(MODELS_DIR);
    for await (const [name, handle] of modelsDir.entries()) {
      if (handle.kind !== "file" || !name.endsWith(".json")) continue;
      const result = await readArtifactEntry(modelsDir, name);
      if (result && result.file.kind === "model") {
        entries.push(
          toEntry(`${MODELS_DIR}/${name}`, result.file, result.sizeBytes),
        );
      }
    }
  } catch {
    // models/ doesn't exist yet for this project — no saved models.
  }
  return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Lists checkpoints for a given model name under <project>/checkpoints/<modelName>/. */
export async function listCheckpoints(
  rootDirHandle: DirHandle,
  modelName: string,
): Promise<ModelRegistryEntry[]> {
  if (!rootDirHandle || !modelName) return [];
  const entries: ModelRegistryEntry[] = [];
  try {
    const checkpointsDir = await rootDirHandle.getDirectoryHandle(
      CHECKPOINTS_DIR,
    );
    const modelDir = await checkpointsDir.getDirectoryHandle(modelName);
    for await (const [name, handle] of modelDir.entries()) {
      if (handle.kind !== "file" || !name.endsWith(".json")) continue;
      const result = await readArtifactEntry(modelDir, name);
      if (result && result.file.kind === "checkpoint") {
        entries.push(
          toEntry(
            `${CHECKPOINTS_DIR}/${modelName}/${name}`,
            result.file,
            result.sizeBytes,
          ),
        );
      }
    }
  } catch {
    // No checkpoints for this model yet.
  }
  return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Reads a full model artifact (including weight data) at a project-relative path. */
export async function readModelArtifact(
  rootDirHandle: DirHandle,
  path: string,
): Promise<ModelArtifactFile | null> {
  if (!rootDirHandle) return null;
  try {
    const parts = path.split("/");
    let dir = rootDirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i]);
    }
    const fileHandle = await dir.getFileHandle(parts[parts.length - 1]);
    const file = await fileHandle.getFile();
    const text = await file.text();
    const parsed = JSON.parse(text);
    return isValidModelArtifactFile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** True once at least one fully-trained model has been saved to disk for this project. */
export async function hasSavedModel(rootDirHandle: DirHandle): Promise<boolean> {
  const models = await listSavedModels(rootDirHandle);
  return models.length > 0;
}
