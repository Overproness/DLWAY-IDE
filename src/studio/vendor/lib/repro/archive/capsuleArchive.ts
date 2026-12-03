// A run as a file anyone can check (M4, §5.5): `<model>.dlway-capsule.zip` holds the capsule, the script that ran, the design, the model it made and (when allowed) the rows it read, with a
// Methods paragraph and a model card. Opened in DLWAY it is imported and can be verified there with nothing else installed.
//
// Nothing in it is trusted on its face. Reading it checks the manifest's hash of every file, that the capsule is the capsule it says (its own hash), that the script is the one the capsule
// names, that the rows are the rows it hashed, and that the model's weights are the ones it hashed. A file that has been changed is refused, and the reason names what.
//
// Classic ZIP, stored entries (lib/dataHub/bundle/zip.ts): no compression tricks, no links, no absolute or `..` paths, a limit on the entries and on what any one expands to.

import { ZipWriter, crc32, entryBlob, readZipDirectory, type ZipSink } from "@/lib/dataHub/bundle/zip";
import { sha256 } from "@/lib/portable/hash";
import { isValidModelArtifactFile, type ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { matrixHash, rowMatrix, weightsHashOf } from "../capsule/capture";
import { capsuleIsIntact, hashOf } from "../capsule/hash";
import { capsuleSchema, type Capsule } from "../capsule/schema";

export const CAPSULE_ARCHIVE_VERSION = 1;
export const ARCHIVE_SUFFIX = ".dlway-capsule.zip";
/** What an archive may expand to, in all and for one file. The rows are the bulk of a large one. */
export const ARCHIVE_LIMITS = { entries: 64, totalBytes: 2 * 1024 ** 3, entryBytes: 512 * 1024 ** 2, dataBytes: 256 * 1024 ** 2 };

export interface CapsuleBundle {
  capsule: Capsule;
  /** The script that ran. */
  code: string | null;
  /** The layers and settings the run started from. */
  design: { nodes: unknown[]; connections: unknown[]; training: Record<string, unknown> } | null;
  /** The rows the run read, as a matrix in the order of `columns`. */
  rows: { columns: string[]; rows: unknown[][] } | null;
  model: ModelArtifactFile | null;
  /** Methods and the model card, as text. */
  methods?: { markdown: string; latex: string } | null;
  card?: string | null;
}

export interface PackOptions {
  includeData: boolean;
  includeModel: boolean;
  /** For a test. */
  dataLimitBytes?: number;
}

export interface PackedFile {
  path: string;
  bytes: Uint8Array;
}

export interface Packed {
  files: PackedFile[];
  /** What was left out, and why: the manifest says so, and so does the README. */
  leftOut: { path: string; reason: string }[];
}

const enc = (text: string) => new TextEncoder().encode(text);
const json = (value: unknown) => enc(`${JSON.stringify(value, null, 2)}\n`);

/** Where each part goes in the archive. */
export const PATHS = { manifest: "manifest.json", capsule: "capsule.json", readme: "README.txt", code: "code/script.js", design: "design/graph.json", rows: "data/rows.json", model: "model/model.json", methodsMd: "METHODS.md", methodsTex: "methods.tex", card: "MODEL_CARD.md" } as const;

function readme(capsule: Capsule, leftOut: Packed["leftOut"]): string {
  return [
    "A DLWAY capsule: one training run, with what it took to repeat it.",
    "",
    `Capsule hash: ${capsule.hash}`,
    `Run: ${capsule.run.kind}, ${capsule.run.status}`,
    capsule.data ? `Data: ${capsule.data.name}${capsule.data.versionNumber ? ` v${capsule.data.versionNumber}` : ""}, ${capsule.data.rows} rows, hash ${capsule.data.contentHash ?? "not recorded"}` : "Data: not recorded",
    `Seed: ${capsule.training.seed ?? "none"}`,
    capsule.environment.tfjs ? `Trained in: TensorFlow.js ${capsule.environment.tfjs.version ?? ""} (${capsule.environment.tfjs.backend ?? "backend not recorded"}), DLWAY ${capsule.environment.dlway.version}` : `Trained in: DLWAY ${capsule.environment.dlway.version}`,
    "",
    "To check it: open DLWAY (the Studio), choose Projects, then Import capsule, and pick this file. DLWAY checks that nothing in it was changed, and offers Verify, which runs the script again on the data and says whether the result comes out the same, in the same environment or within a stated tolerance in another.",
    "",
    "What is in it:",
    "  capsule.json       what the run recorded about itself",
    "  code/script.js     the script that ran",
    "  design/graph.json  the layers and settings it started from",
    "  data/rows.json     the rows it read (when they could be included)",
    "  model/model.json   the model it made (when it could be included)",
    "  METHODS.md, methods.tex, MODEL_CARD.md",
    "  manifest.json      a hash of every file here",
    ...(leftOut.length > 0 ? ["", "Left out:", ...leftOut.map((entry) => `  ${entry.path}: ${entry.reason}`)] : []),
    "",
  ].join("\n");
}

/** Lays a run out as the files of an archive. */
export async function packCapsule(bundle: CapsuleBundle, options: PackOptions): Promise<Packed> {
  const files: PackedFile[] = [];
  const leftOut: Packed["leftOut"] = [];
  const add = (path: string, bytes: Uint8Array) => files.push({ path, bytes });

  add(PATHS.capsule, json(bundle.capsule));
  if (bundle.code !== null) add(PATHS.code, enc(bundle.code));
  else leftOut.push({ path: PATHS.code, reason: "the run did not keep its script" });
  if (bundle.design) add(PATHS.design, json(bundle.design));
  else leftOut.push({ path: PATHS.design, reason: "the run did not keep its design" });

  if (!options.includeData) leftOut.push({ path: PATHS.rows, reason: "left out when the capsule was made (the data may be private)" });
  else if (!bundle.rows) leftOut.push({ path: PATHS.rows, reason: "the rows could not be read, or are no longer the rows the run read" });
  else {
    const bytes = enc(JSON.stringify(bundle.rows));
    if (bytes.byteLength > (options.dataLimitBytes ?? ARCHIVE_LIMITS.dataBytes)) leftOut.push({ path: PATHS.rows, reason: `${(bytes.byteLength / 1024 ** 2).toFixed(0)} MB is more than the ${((options.dataLimitBytes ?? ARCHIVE_LIMITS.dataBytes) / 1024 ** 2).toFixed(0)} MB a capsule carries; its source is named in the capsule` });
    else add(PATHS.rows, bytes);
  }

  if (!options.includeModel) leftOut.push({ path: PATHS.model, reason: "left out when the capsule was made" });
  else if (!bundle.model) leftOut.push({ path: PATHS.model, reason: "the model could not be read" });
  else add(PATHS.model, enc(JSON.stringify(bundle.model)));

  if (bundle.methods) {
    add(PATHS.methodsMd, enc(bundle.methods.markdown));
    add(PATHS.methodsTex, enc(bundle.methods.latex));
  }
  if (bundle.card) add(PATHS.card, enc(bundle.card));
  add(PATHS.readme, enc(readme(bundle.capsule, leftOut)));

  const hashes: Record<string, string> = {};
  for (const file of files) hashes[file.path] = await hashOf(file.bytes);
  add(PATHS.manifest, json({ format: "dlway-capsule", formatVersion: CAPSULE_ARCHIVE_VERSION, capsule: bundle.capsule.hash, files: hashes, leftOut }));
  return { files, leftOut };
}

/** Writes the files into a zip, to a sink (a stream to a file, or a collector for a test). */
export async function writeCapsuleZip(packed: Packed, sink: ZipSink): Promise<number> {
  if (packed.files.length > ARCHIVE_LIMITS.entries) throw new Error("A capsule has more files than it should.");
  const zip = new ZipWriter(sink);
  for (const file of packed.files) await zip.addBytes(file.path, file.bytes);
  await zip.finish();
  return zip.bytesWritten;
}

export type Unpacked = { ok: true; bundle: CapsuleBundle; leftOut: Packed["leftOut"] } | { ok: false; reason: string };

const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const KNOWN = new Set<string>(Object.values(PATHS));

/** The files of a zip, with every limit enforced before anything is expanded. */
export async function readCapsuleZip(file: Blob): Promise<{ ok: true; files: Map<string, Uint8Array> } | { ok: false; reason: string }> {
  let directory;
  try {
    directory = await readZipDirectory(file);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "This file is not a zip archive." };
  }
  if (directory.length > ARCHIVE_LIMITS.entries) return { ok: false, reason: `This archive has ${directory.length} files; a capsule has at most ${ARCHIVE_LIMITS.entries}.` };
  const seen = new Set<string>();
  let total = 0;
  for (const entry of directory) {
    if (!SAFE_PATH.test(entry.name) || entry.name.split("/").some((part) => part === "." || part === "..")) return { ok: false, reason: `This archive holds a path that is not allowed in a capsule: ${JSON.stringify(entry.name.slice(0, 80))}.` };
    if (!KNOWN.has(entry.name)) return { ok: false, reason: `This archive holds a file a capsule does not have: ${entry.name}.` };
    if (seen.has(entry.name)) return { ok: false, reason: `This archive lists ${entry.name} twice.` };
    seen.add(entry.name);
    if (entry.size > ARCHIVE_LIMITS.entryBytes) return { ok: false, reason: `${entry.name} is larger than a capsule allows.` };
    total += entry.size;
    if (total > ARCHIVE_LIMITS.totalBytes) return { ok: false, reason: "This archive is larger than a capsule allows." };
  }
  const files = new Map<string, Uint8Array>();
  for (const entry of directory) {
    try {
      const bytes = new Uint8Array(await (await entryBlob(file, entry)).arrayBuffer());
      if (bytes.byteLength !== entry.size || crc32(bytes) !== entry.crc) return { ok: false, reason: `${entry.name} is damaged (its checksum does not match).` };
      files.set(entry.name, bytes);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : `${entry.name} could not be read.` };
    }
  }
  return { ok: true, files };
}

const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Checks the files of an archive against each other, and returns what is in it. A file that was changed after the capsule was made is refused with the reason. */
export async function unpackCapsule(files: Map<string, Uint8Array>): Promise<Unpacked> {
  const fail = (reason: string): Unpacked => ({ ok: false, reason });
  const manifestBytes = files.get(PATHS.manifest);
  if (!manifestBytes) return fail("This is not a capsule: it has no manifest.");
  let manifest: { format?: unknown; formatVersion?: unknown; capsule?: unknown; files?: Record<string, string>; leftOut?: Packed["leftOut"] };
  try {
    manifest = JSON.parse(dec(manifestBytes));
  } catch {
    return fail("The manifest of this capsule cannot be read.");
  }
  if (manifest.format !== "dlway-capsule") return fail("This is not a DLWAY capsule.");
  if (typeof manifest.formatVersion !== "number" || manifest.formatVersion > CAPSULE_ARCHIVE_VERSION) return fail("This capsule was made by a newer DLWAY. Update DLWAY to open it.");
  const listed = manifest.files ?? {};
  for (const [path, bytes] of files) {
    if (path === PATHS.manifest) continue;
    if (listed[path] === undefined) return fail(`${path} is in the archive but not in its manifest.`);
    if ((await hashOf(bytes)) !== listed[path]) return fail(`${path} was changed after the capsule was made (its hash is not the one the manifest lists).`);
  }
  for (const path of Object.keys(listed)) if (!files.has(path)) return fail(`${path} is listed in the manifest but missing from the archive.`);

  const capsuleBytes = files.get(PATHS.capsule);
  if (!capsuleBytes) return fail("The capsule's own record (capsule.json) is missing.");
  let parsed: ReturnType<typeof capsuleSchema.safeParse>;
  try {
    parsed = capsuleSchema.safeParse(JSON.parse(dec(capsuleBytes)));
  } catch {
    return fail("capsule.json cannot be read.");
  }
  if (!parsed.success) return fail(`capsule.json is not a capsule this DLWAY understands (${parsed.error.issues[0]?.message ?? "it does not match"}).`);
  const capsule = parsed.data;
  if (!(await capsuleIsIntact(capsule))) return fail("capsule.json does not match its own hash: a number in it was changed.");
  if (manifest.capsule !== capsule.hash) return fail("The manifest names another capsule than the one in the archive.");

  const codeBytes = files.get(PATHS.code);
  const code = codeBytes ? dec(codeBytes) : null;
  if (capsule.code && code !== null && (await hashOf(code)) !== capsule.code.hash) return fail("The script in the archive is not the script the capsule says ran (its hash differs).");

  let design: CapsuleBundle["design"] = null;
  const designBytes = files.get(PATHS.design);
  if (designBytes) {
    try {
      const value = JSON.parse(dec(designBytes)) as { nodes?: unknown; connections?: unknown; training?: unknown };
      if (!Array.isArray(value.nodes) || !Array.isArray(value.connections)) return fail("design/graph.json is not a design.");
      design = { nodes: value.nodes, connections: value.connections, training: (value.training && typeof value.training === "object" ? value.training : {}) as Record<string, unknown> };
    } catch {
      return fail("design/graph.json cannot be read.");
    }
    if (capsule.design) {
      const { graphHash } = await import("../capsule/capture");
      if ((await graphHash(design.nodes, design.connections)) !== capsule.design.graphHash) return fail("The design in the archive is not the design the capsule says the run started from (its hash differs).");
    }
  }

  let rows: CapsuleBundle["rows"] = null;
  const rowBytes = files.get(PATHS.rows);
  if (rowBytes) {
    try {
      const value = JSON.parse(dec(rowBytes)) as { columns?: unknown; rows?: unknown };
      if (!Array.isArray(value.columns) || !Array.isArray(value.rows) || value.rows.some((row) => !Array.isArray(row))) return fail("data/rows.json is not a table.");
      rows = { columns: value.columns as string[], rows: value.rows as unknown[][] };
    } catch {
      return fail("data/rows.json cannot be read.");
    }
    if (capsule.data?.contentHash && (await matrixHash(rows.columns, rows.rows)) !== capsule.data.contentHash) return fail("The rows in the archive are not the rows the capsule says the run read (their hash differs).");
  }

  let model: ModelArtifactFile | null = null;
  const modelBytes = files.get(PATHS.model);
  if (modelBytes) {
    let value: unknown;
    try {
      value = JSON.parse(dec(modelBytes));
    } catch {
      return fail("model/model.json cannot be read.");
    }
    if (!isValidModelArtifactFile(value)) return fail("model/model.json is not a model DLWAY can read.");
    const expected = capsule.artifacts.model?.weightsHash;
    if (expected && (await weightsHashOf(value)) !== expected) return fail("The model in the archive is not the model the capsule says the run made (its weights' hash differs).");
    model = value;
  }

  const methodsMd = files.get(PATHS.methodsMd);
  const methodsTex = files.get(PATHS.methodsTex);
  const card = files.get(PATHS.card);
  return {
    ok: true,
    leftOut: Array.isArray(manifest.leftOut) ? manifest.leftOut : [],
    bundle: { capsule, code, design, rows, model, methods: methodsMd && methodsTex ? { markdown: dec(methodsMd), latex: dec(methodsTex) } : null, card: card ? dec(card) : null },
  };
}

/** The bytes of an archive, from its pieces, for a download in a browser that cannot stream to a file. */
export async function capsuleZipBlob(packed: Packed): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  await writeCapsuleZip(packed, async (chunk) => {
    chunks.push(chunk.slice());
  });
  return new Blob(chunks as BlobPart[], { type: "application/zip" });
}

/** A file name for a capsule: the model's name and the day, without anything a file system minds. */
export function archiveName(modelName: string, at: number): string {
  const safe = modelName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "run";
  return `${safe}-${new Date(at).toISOString().slice(0, 10)}${ARCHIVE_SUFFIX}`;
}

/** For a test and for a check of an archive's own hash. */
export async function archiveHash(files: PackedFile[]): Promise<string> {
  return `sha256:${await sha256(files.map((f) => f.path).sort().join("\n"))}`;
}

export { rowMatrix };
