// Runtime mirrors are configured by the worker URL, never by generated code. Without a mirror, `own=1` says this site serves its own
// pinned copies of some libraries (lib/net/ownCopies.ts); their CDN bases are read once from /runtime-assets/own-copies.js.
let studioOwnCopyBases = null;
function studioRuntimeAsset(url) {
  const params = typeof URL !== "undefined" && self.location?.href ? new URL(self.location.href).searchParams : null;
  const base = params ? params.get("assetBase") : null;
  if (!base) {
    if (!params || params.get("own") !== "1") return url;
    if (studioOwnCopyBases === null) {
      try {
        importScripts("/runtime-assets/own-copies.js");
        studioOwnCopyBases = Array.isArray(self.DLWAY_OWN_COPY_BASES) ? self.DLWAY_OWN_COPY_BASES : [];
      } catch {
        studioOwnCopyBases = [];
      }
    }
    if (!studioOwnCopyBases.some((b) => url.startsWith(b) || url + "/" === b)) return url;
    const own = new URL(url);
    return "/runtime-assets/" + own.hostname + own.pathname + own.search;
  }
  if (!base.startsWith("/") && !base.startsWith("https://")) throw new Error("Invalid runtime asset mirror.");
  const source = new URL(url);
  return base.replace(/\/$/, "") + "/" + source.hostname + source.pathname + source.search;
}
// TF.js Web Worker — loads TensorFlow.js from CDN, TypeScript transpiler,
// sets up WebGPU/WebGL/WASM backend, and runs user code.

let tfReady = false;
let tsReady = false;
let backendName = "cpu";
let activeRunId = null;
let resourceInterval = null;
// What the worker knows of the GPU it was given (WebGPU only: the adapter's own description), reported with each run.
let adapterDescription = null;

// @@seed-random begin
// A seeded run (generated code calls dlway.seedRandom(seed), lib/repro/seed.ts): TensorFlow.js draws its starting weights, its dropout masks and the shuffle of the
// rows from Math.random, so for the length of the run Math.random is this generator (mulberry32, the same numbers as lib/repro/seed.ts). It is put back when the run ends.
let realMathRandom = null;
let seededWith = null;
function seedMathRandom(seed) {
  let a = Number(seed) >>> 0;
  if (!realMathRandom) realMathRandom = Math.random;
  seededWith = a;
  Math.random = function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function restoreMathRandom() {
  if (realMathRandom) Math.random = realMathRandom;
  realMathRandom = null;
  seededWith = null;
}
// @@seed-random end

// What a run ran on, said at the start of each run (and again when it seeds): the page keeps it with the run (lib/repro/capsule).
function postRunInfo(id, extra) {
  try {
    const flags = {};
    for (const name of ["WEBGL_VERSION", "WEBGL_PACK", "WEBGL_FORCE_F16_TEXTURES", "WEBGL_RENDER_FLOAT32_CAPABLE", "WEBGL_CPU_FORWARD", "WEBGPU_CPU_FORWARD"]) {
      try {
        const value = tf.env().get(name);
        if (value !== undefined && value !== null) flags[name] = value;
      } catch (e) {
        // a flag this backend does not have
      }
    }
    self.postMessage({ type: "run-info", id, info: { backend: tf.getBackend(), tfjs: tf.version.tfjs, flags, ...(adapterDescription ? { adapter: adapterDescription } : null), ...(extra || null) } });
  } catch (e) {
    // the run goes on without saying
  }
}

// Directory handles for on-disk model/checkpoint persistence, transferred in
// from the main thread at run-start (see "dlway namespace" below). These are
// FileSystemDirectoryHandle objects — structured-cloneable since Chromium
// ~86 — pointing at <project>/models and <project>/checkpoints. Null when no
// project folder is open on the main thread.
let modelsDirHandle = null;
let checkpointsDirHandle = null;
let checkpointsToPage = false;

// Data handed to one run alongside its code (dlway.payload) — the Pipelines module passes training
// rows this way instead of inlining them in the script text, which the import-stripping regexes
// below would otherwise rewrite. Cleared when the run ends.
let runPayload = null;

// The Code editor's table rows for one run, packed by column (lib/ml/packedRows.ts, packRows): the script reads them as
// hubData (globalThis.__dlwayHubData). Unpacked here, off the page's thread. Cleared when the run ends.
// dlwayUnpackRows:start
function dlwayUnpackRows(packed) {
  const length = packed.length;
  const keys = packed.keys;
  const columns = packed.columns;
  const records = new Array(length);
  for (let row = 0; row < length; row++) {
    const record = {};
    for (let index = 0; index < keys.length; index++) {
      const column = columns[index];
      const how = column.missing ? column.missing[row] : 0;
      if (how === 2) continue;
      record[keys[index]] = how === 1 ? null : column.values[row];
    }
    records[row] = record;
  }
  return records;
}
// dlwayUnpackRows:end
// When set, dlway.saveModel also posts the serialized model back to the main thread
// ("model-artifact"), so a caller with no project folder can store it in browser storage.
let captureModelArtifacts = false;
// Set once a run has said that checkpoints need a project folder, so it is said once, not every epoch.
let checkpointNoted = false;
// Questions this run has put to the page that started it (dlway.pull), waiting for their answers.
const pendingPulls = new Map();
let pullCounter = 0;

// ── Resource stats reporting ───────────────────────────────────────────────
function startResourceReporting(id) {
  stopResourceReporting();
  resourceInterval = setInterval(() => {
    if (typeof tf !== "undefined") {
      try {
        const mem = tf.memory();
        self.postMessage({
          type: "resource-stats",
          id,
          data: {
            numTensors: mem.numTensors,
            numBytes: mem.numBytes,
            numDataBuffers: mem.numDataBuffers,
            numBytesInGPU: mem.numBytesInGPU || 0,
            numBytesInGPUAllocated: mem.numBytesInGPUAllocated || 0,
            numBytesInGPUFree: mem.numBytesInGPUFree || 0,
            backend: tf.getBackend(),
            unreliable: mem.unreliable || false,
          },
        });
      } catch (e) {
        // ignore
      }
    }
  }, 1000);
}

function stopResourceReporting() {
  if (resourceInterval) {
    clearInterval(resourceInterval);
    resourceInterval = null;
  }
}

// ── Intercept console in the worker scope ──────────────────────────────────
const originalConsole = {
  log: self.console.log.bind(self.console),
  error: self.console.error.bind(self.console),
  warn: self.console.warn.bind(self.console),
  info: self.console.info.bind(self.console),
};

function postOutput(text, level = "log") {
  self.postMessage({ type: "output", text: String(text), level, id: activeRunId });
}

// Override global console so TF.js internal calls (model.summary, fit progress) are captured
self.console = {
  log: (...args) => {
    const text = args.map(a => (typeof a === "object" ? JSON.stringify(a, null, 2) : String(a))).join(" ");
    self.postMessage({ type: "output", text, id: activeRunId });
    originalConsole.log(...args);
  },
  error: (...args) => {
    const text = "[error] " + args.map(String).join(" ");
    self.postMessage({ type: "output", text, id: activeRunId, level: "error" });
    originalConsole.error(...args);
  },
  warn: (...args) => {
    const text = "[warn] " + args.map(String).join(" ");
    self.postMessage({ type: "output", text, id: activeRunId, level: "warn" });
    originalConsole.warn(...args);
  },
  info: (...args) => {
    const text = "[info] " + args.map(String).join(" ");
    self.postMessage({ type: "output", text, id: activeRunId, level: "info" });
    originalConsole.info(...args);
  },
  group: (...args) => self.console.log(...args),
  groupEnd: () => {},
  time: (label) => self.console.log(`timer: ${label}`),
  timeEnd: (label) => self.console.log(`timer end: ${label}`),
  table: (data) => self.console.log(JSON.stringify(data, null, 2)),
};

// ── Load dependencies ──────────────────────────────────────────────────────
const TFJS_VERSION = "4.22.0";

async function init() {
  try {
    self.postMessage({ type: "status", text: "Loading TensorFlow.js…" });
    importScripts(studioRuntimeAsset(`https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@${TFJS_VERSION}/dist/tf.min.js`));
    self.postMessage({ type: "status", text: "TensorFlow.js loaded. Setting up backend…" });

    // Try WebGPU → WebGL → WASM → CPU
    let backendSet = false;

    // The core tf.min.js bundle only ships the webgl/cpu backends. WebGPU lives
    // in a separate package that must be loaded to register the backend —
    // otherwise tf.setBackend("webgpu") throws "not found in registry" even on
    // browsers with full WebGPU support.
    if (typeof navigator !== "undefined" && navigator.gpu) {
      try {
        // Verify a real adapter is available before pulling in the backend.
        const adapter = await navigator.gpu.requestAdapter({
          powerPreference: "high-performance",
        });
        if (!adapter) throw new Error("navigator.gpu present but no GPU adapter available");

        importScripts(studioRuntimeAsset(`https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-webgpu@${TFJS_VERSION}/dist/tf-backend-webgpu.min.js`));
        const ok = await tf.setBackend("webgpu");
        if (!ok) throw new Error("WebGPU backend failed to initialize");
        await tf.ready();
        backendName = "webgpu";
        backendSet = true;
        // Running out of the GPU's memory loses the device: nothing after it works in this worker, so the page is told and starts a new one.
        const device = tf.backend() && tf.backend().device;
        if (device && device.lost) device.lost.then((info) => self.postMessage({ type: "device-lost", message: (info && (info.message || info.reason)) || "" }));
        let info = adapter.info || {};
        try {
          if ((!info || Object.keys(info).length === 0) && adapter.requestAdapterInfo) {
            info = await adapter.requestAdapterInfo();
          }
        } catch (infoError) {
          originalConsole.warn("Unable to read WebGPU adapter info:", infoError);
        }
        adapterDescription = { vendor: info.vendor || null, architecture: info.architecture || null, device: info.device || null, description: info.description || null };
        const gpuDesc = [info.vendor, info.architecture].filter(Boolean).join(" / ");
        self.postMessage({
          type: "output",
          text: `✓ WebGPU backend initialized: GPU acceleration active${gpuDesc ? ` (${gpuDesc})` : ""}`,
          level: "info",
        });
      } catch (e) {
        originalConsole.warn("WebGPU unavailable:", e);
        self.postMessage({
          type: "output",
          text: `[warn] WebGPU initialization failed (${e && e.message ? e.message : e}), falling back to WebGL.`,
          level: "warn",
        });
      }
    } else {
      self.postMessage({
        type: "output",
        text: [
          "┌─ WebGPU Not Available ──────────────────────────────────────┐",
          "│ Your browser does not expose WebGPU to Web Workers.         │",
          "│ DLWAY runs training in a Worker, so main-window WebGPU alone│",
          "│ is not enough for GPU acceleration in the Studio terminal.  │",
          "│  Chrome/Edge 113+: enabled by default; older versions:      │",
          "│    chrome://flags/#enable-unsafe-webgpu                      │",
          "│  Firefox:      about:config → dom.webgpu.enabled = true     │",
          "│  Safari 18+:   Develop → Feature Flags → WebGPU             │",
          "│ Falling back to next available backend.                     │",
          "└──────────────────────────────────────────────────────────────┘"
        ].join("\n"),
        level: "warn"
      });
    }

    if (!backendSet) {
      try {
        const ok = await tf.setBackend("webgl");
        if (!ok) throw new Error("WebGL backend failed to initialize");
        await tf.ready();
        const canvas = tf.backend() && tf.backend().gpgpu && tf.backend().gpgpu.gl && tf.backend().gpgpu.gl.canvas;
        if (canvas && canvas.addEventListener) canvas.addEventListener("webglcontextlost", () => self.postMessage({ type: "device-lost", message: "webglcontextlost" }));
        backendName = "webgl";
        backendSet = true;
        self.postMessage({ type: "output", text: "WebGPU not available, using WebGL backend", level: "warn" });
      } catch (e) {
        originalConsole.warn("WebGL unavailable:", e);
      }
    }

    if (!backendSet) {
      try {
        // The WASM backend is also a separate package; load + point it at its .wasm binaries.
        importScripts(studioRuntimeAsset(`https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@${TFJS_VERSION}/dist/tf-backend-wasm.min.js`));
        tf.wasm.setWasmPaths(studioRuntimeAsset(`https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@${TFJS_VERSION}/dist/`));
        const ok = await tf.setBackend("wasm");
        if (!ok) throw new Error("WASM backend failed to initialize");
        await tf.ready();
        backendName = "wasm";
        backendSet = true;
        self.postMessage({ type: "output", text: "WebGL not available, using WASM backend", level: "warn" });
      } catch (e) {
        originalConsole.warn("WASM unavailable:", e);
      }
    }

    if (!backendSet) {
      await tf.setBackend("cpu");
      await tf.ready();
      backendName = "cpu";
      self.postMessage({ type: "output", text: "Using CPU backend (no GPU acceleration)", level: "warn" });
    }

    tfReady = true;
    self.postMessage({ type: "output", text: `TensorFlow.js ${tf.version.tfjs} ready. Backend: ${tf.getBackend()}`, level: "info" });

    // Load TypeScript transpiler
    self.postMessage({ type: "status", text: "Loading TypeScript compiler…" });
    try {
      importScripts(studioRuntimeAsset("https://cdn.jsdelivr.net/npm/typescript@5.4.5/lib/typescript.js"));
      tsReady = true;
      self.postMessage({ type: "status", text: "TypeScript compiler ready." });
    } catch (e) {
      self.postMessage({ type: "status", text: "TypeScript compiler unavailable (JS only)." });
    }

    self.postMessage({ type: "ready" });
  } catch (err) {
    self.postMessage({ type: "error", text: "Failed to initialize worker: " + String(err) });
    self.postMessage({ type: "init-error" });
  }
}

// ── Disk-backed model save/checkpoint/resume ("dlway" sandbox namespace) ───
// Hand-ported from lib/ml/modelArtifact.ts — this worker loads tf.js via
// importScripts from a CDN (not the Next.js ES module graph), so it can't
// `import` that module directly. Keep the artifact format in sync with it:
// a single text-safe JSON file with base64-encoded weights (no binary *.bin
// shards), since CodeEditor's folder scan reads every project file as UTF-8
// text and would mangle raw weight bytes.

const DLWAY_ARTIFACT_FORMAT_VERSION = 1;
const DLWAY_BASE64_CHUNK_SIZE = 0x8000;
const DLWAY_LARGE_ARTIFACT_WARNING_BYTES = 150 * 1024 * 1024;

function dlwayArrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += DLWAY_BASE64_CHUNK_SIZE) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + DLWAY_BASE64_CHUNK_SIZE));
  }
  return btoa(binary);
}

function dlwayBase64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function dlwayConcatWeightData(weightData) {
  if (!weightData) return new ArrayBuffer(0);
  if (!Array.isArray(weightData)) return weightData;
  const total = weightData.reduce((sum, b) => sum + b.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const buf of weightData) {
    out.set(new Uint8Array(buf), offset);
    offset += buf.byteLength;
  }
  return out.buffer;
}

async function dlwaySerializeModel(model, meta) {
  let captured = null;
  await model.save(tf.io.withSaveHandler(async (artifacts) => {
    captured = artifacts;
    return { modelArtifactsInfo: { dateSaved: new Date(), modelTopologyType: "JSON" } };
  }));
  if (!captured) throw new Error("Failed to capture model artifacts while saving");
  const weightData = dlwayConcatWeightData(captured.weightData);
  const fallbackShape = (model.inputs[0] && model.inputs[0].shape) || [];
  const inputShape = meta.inputShape || fallbackShape.filter((d) => typeof d === "number");
  return {
    formatVersion: DLWAY_ARTIFACT_FORMAT_VERSION,
    kind: meta.kind,
    modelName: meta.modelName,
    savedAt: new Date().toISOString(),
    framework: "tfjs",
    modality: meta.modality || { input: "unknown", output: "unknown" },
    inputShape,
    classNames: meta.classNames,
    featureNames: meta.featureNames,
    heads: meta.heads,
    tokenizer: meta.tokenizer,
    encoder: meta.encoder,
    topology: captured.modelTopology,
    weightSpecs: captured.weightSpecs || [],
    weightDataBase64: dlwayArrayBufferToBase64(weightData),
    trainingState: meta.trainingState,
    prepFlow: meta.prepFlow,
  };
}

async function dlwayDeserializeModel(artifactFile) {
  const weightData = dlwayBase64ToArrayBuffer(artifactFile.weightDataBase64);
  return tf.loadLayersModel(tf.io.fromMemory(artifactFile.topology, artifactFile.weightSpecs, weightData));
}

async function dlwayWriteArtifact(dirHandle, filename, artifact) {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const text = JSON.stringify(artifact);
  if (typeof fileHandle.createWritable === "function") {
    // Written to a swap file and swapped in on close(), so a power cut leaves the earlier file, not half of the new one.
    const writable = await fileHandle.createWritable();
    await writable.write(text);
    await writable.close();
    return;
  }
  // A browser whose private file storage has no createWritable (Firefox, older Safari) writes through a sync access handle, which only a worker may open. Not atomic.
  if (typeof fileHandle.createSyncAccessHandle === "function") {
    const access = await fileHandle.createSyncAccessHandle();
    try {
      access.truncate(0);
      access.write(new TextEncoder().encode(text), { at: 0 });
      access.flush();
    } finally {
      access.close();
    }
    return;
  }
  throw new Error("This browser cannot write files here.");
}

async function dlwayReadArtifact(dirHandle, filename) {
  const fileHandle = await dirHandle.getFileHandle(filename);
  const file = await fileHandle.getFile();
  return JSON.parse(await file.text());
}

// ── Image tensor loading (dlway.loadImageTensor) ───────────────────────────
// Mirrors lib/dataHub/storage.ts's OPFS layout exactly (ROOT_DIR = "dlway-datasets") so a
// manifest row's media_ref key (written by DataHub.tsx's buildMediaManifestRow when an image
// folder is imported) resolves here too — OPFS is an origin-scoped store available in both
// window and Worker contexts, so this worker can read it directly without any main-thread
// blob-transfer plumbing.
const DLWAY_MEDIA_ROOT_DIR = "dlway-datasets";

async function dlwayLoadMediaBlob(key) {
  const opfsRoot = await navigator.storage.getDirectory();
  const dir = await opfsRoot.getDirectoryHandle(DLWAY_MEDIA_ROOT_DIR);
  const handle = await dir.getFileHandle(key);
  return handle.getFile();
}

// ── Per-project content-hash resolution (ingest Stage 4, 2026-09-09) ───────────────────────
// DataHub.tsx's ingest now stores media blobs via chunk 3's putBlob (lib/dataHub/storage/opfs.ts)
// — a real, per-project content hash under dlway/projects/<projectId>/blobs/<uuid>, tracked in
// the shared "dlway-studio" IndexedDB database's `blobs` store (keyPath [projectId, hash]) —
// instead of the flat dlway-datasets/<key> layout above. This worker can't import that TS
// module (classic Workers can't import app source), so this is a deliberate, minimal, read-only
// hand-port of opfs.ts's own resolveRow/getBlobByHash: same two lookups (a tracked per-project
// row, or a "legacy-<opfsKey>" placeholder), same fall-through-to-flat-key behavior for anything
// that matches neither shape (media_ref values written before this wiring existed). Keep this in
// sync with opfs.ts's resolveRow if that logic ever changes; it deliberately never creates the
// database or its stores (onupgradeneeded is a no-op) — the main thread owns that schema.
const DLWAY_STUDIO_DB_NAME = "dlway-studio";
const DLWAY_LEGACY_BLOB_HASH_PREFIX = "legacy-";

function dlwayOpenStudioDbReadOnly() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DLWAY_STUDIO_DB_NAME);
    req.onupgradeneeded = () => {
      // Reaching here means the real database (owned by the main thread's lib/idb/schema.ts)
      // doesn't exist yet — nothing to resolve, and this worker must never define its own
      // stores. Left empty; the lookup below fails closed to the legacy flat-key path instead.
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dlwayGetBlobRow(projectId, hash) {
  const db = await dlwayOpenStudioDbReadOnly();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("blobs", "readonly");
      const req = tx.objectStore("blobs").get([projectId, hash]);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Resolves a media_ref that may be a real per-project content hash, a "legacy-<opfsKey>"
 *  placeholder, or (for anything ingested before this wiring) a raw flat OPFS key matching
 *  neither shape — mirroring cursor.ts's own "try the per-project resolver, fall back to the
 *  flat one" pattern for the identical reason: every shape stays readable, nothing needs
 *  migrating. self.__dlwayProjectId is set by CodeEditor.tsx's runTFJSCode preamble, the same
 *  mechanism __dlwayDataSourceToken already uses to reach this worker. */
async function dlwayResolveMediaBlob(ref) {
  const projectId = self.__dlwayProjectId;
  if (projectId) {
    try {
      const row = await dlwayGetBlobRow(projectId, ref);
      if (row) {
        if (row.legacy) {
          return dlwayLoadMediaBlob(row.opfsKey);
        }
        const opfsRoot = await navigator.storage.getDirectory();
        const dlwayDir = await opfsRoot.getDirectoryHandle("dlway");
        const projectsDir = await dlwayDir.getDirectoryHandle("projects");
        const projectDir = await projectsDir.getDirectoryHandle(projectId);
        const blobsDir = await projectDir.getDirectoryHandle("blobs");
        const handle = await blobsDir.getFileHandle(row.opfsKey);
        return await handle.getFile();
      }
    } catch {
      // Falls through to the legacy flat lookup below.
    }
  }
  const legacyKey = ref.startsWith(DLWAY_LEGACY_BLOB_HASH_PREFIX)
    ? ref.slice(DLWAY_LEGACY_BLOB_HASH_PREFIX.length)
    : ref;
  return dlwayLoadMediaBlob(legacyKey);
}

/** Decodes a manifest row's media_ref into a [height, width, channels] float32 tensor in [0,1],
 *  ready to tf.stack() into a training batch. createImageBitmap/OffscreenCanvas are available in
 *  this classic Worker the same as on the main thread — no DOM/document access needed. */
async function dlwayLoadImageTensor(mediaKey, height, width, channels) {
  const file = await dlwayResolveMediaBlob(mediaKey);
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  return tf.tidy(() => {
    const pixels = tf.browser.fromPixels(imageData, channels);
    const resized = tf.image.resizeBilinear(pixels, [height, width]);
    return resized.toFloat().div(255);
  });
}

// Exposed to eval'd user/generated code as the `dlway` sandbox global,
// alongside `console`/`tf`/`process` (see the AsyncFunction call below).
const dlway = {
  /** Decodes+resizes a manifest row's media_ref (an OPFS key, see DataHub.tsx) into a
   *  ready-to-batch tensor — used by generateTFJSCode's image-dataset training loop. */
  async loadImageTensor(mediaKey, height, width, channels = 3) {
    return dlwayLoadImageTensor(mediaKey, height, width, channels);
  },

  /** Reads one query-backed Data Hub batch through the server-side database proxy. */
  async datasetBatch(options = {}) {
    const token = options.token || self.__dlwayDataSourceToken || "";
    if (!token) {
      return { headers: [], records: [], rows: [], nextOffset: null };
    }
    const limit = Math.max(1, Math.min(5000, Number(options.limit || 1000)));
    const offset = Math.max(0, Number(options.offset || 0));
    const response = await fetch("/api/studio/database/datasets/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, limit, offset, format: "json" }),
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    return response.json();
  },

  /** Convenience helper that returns records from one query-backed batch. */
  async loadDatasetRows(options = {}) {
    const batch = await this.datasetBatch(options);
    return batch.records || [];
  },

  /** Async iterator over query-backed Data Hub batches. */
  async *datasetBatches(options = {}) {
    let offset = Math.max(0, Number(options.offset || 0));
    const limit = Math.max(1, Math.min(5000, Number(options.limit || 1000)));
    while (true) {
      const batch = await this.datasetBatch({ ...options, limit, offset });
      yield batch;
      if (batch.nextOffset == null || !batch.records || batch.records.length === 0) break;
      offset = Number(batch.nextOffset);
    }
  },
  /** The data passed with this run (TfjsClient.run's `payload`), or null. */
  get payload() {
    return runPayload;
  },

  /** Asks the page that started this run for something and waits for its answer — what a run that must not hold a whole table does to read
   *  it a page at a time (TfjsClient's `onPull` on the page answers; typed arrays arrive as they were sent). Rejects with the page's error. */
  pull(request) {
    return new Promise((resolve, reject) => {
      const requestId = ++pullCounter;
      pendingPulls.set(requestId, { resolve, reject });
      try {
        self.postMessage({ type: "pull", id: activeRunId, requestId, request });
      } catch (e) {
        pendingPulls.delete(requestId);
        reject(e);
      }
    });
  },

  /** Saves a fully-trained model to <project>/models/<name>.json, and/or hands it back to the main
   *  thread when the run asked for artifacts. No-ops with a warning if neither applies. `meta` may
   *  carry { featureNames, classNames, inputShape, heads, encoder, tokenizer, prepFlow } for the artifact (prepFlow: the fitted preprocessing the model was trained behind, so that Deployment can ask for the raw values). */
  async saveModel(model, name, modality, meta) {
    if (!modelsDirHandle && !captureModelArtifacts) {
      self.console.warn(`dlway.saveModel("${name}") skipped, no project folder open. Open a folder to persist trained models.`);
      return null;
    }
    try {
      const extra = meta || {};
      const artifact = await dlwaySerializeModel(model, {
        modelName: name,
        kind: "model",
        modality,
        featureNames: extra.featureNames,
        classNames: extra.classNames,
        heads: extra.heads,
        inputShape: extra.inputShape,
        encoder: extra.encoder,
        tokenizer: extra.tokenizer,
        prepFlow: extra.prepFlow,
      });
      if (captureModelArtifacts) {
        self.postMessage({ type: "model-artifact", id: activeRunId, name, artifact });
        self.console.log(`✓ Model captured: ${name}`);
      }
      if (!modelsDirHandle) return true;
      await dlwayWriteArtifact(modelsDirHandle, `${name}.json`, artifact);
      const sizeBytes = Math.ceil(artifact.weightDataBase64.length * 0.75);
      if (sizeBytes > DLWAY_LARGE_ARTIFACT_WARNING_BYTES) {
        self.console.warn(`Model "${name}" is ~${Math.round(sizeBytes / 1024 / 1024)}MB on disk, large project files may slow Source Control diffs.`);
      }
      self.console.log(`✓ Model saved: models/${name}.json`);
      self.postMessage({ type: "model-saved", id: activeRunId, path: `models/${name}.json`, kind: "model", name });
      return true;
    } catch (e) {
      self.console.error(`Failed to save model "${name}": ${e && e.message ? e.message : e}`);
      return null;
    }
  },

  /** Writes a single rolling checkpoint to <project>/checkpoints/<name>/latest.json (overwritten each call). */
  async saveCheckpoint(model, name, epoch, totalEpochs, metrics) {
    if (!checkpointsDirHandle && checkpointsToPage) {
      try {
        const artifact = await dlwaySerializeModel(model, {
          modelName: name,
          kind: "checkpoint",
          trainingState: { epoch, totalEpochs, metrics: metrics || {}, optimizerNote: "weights-and-topology-only" },
        });
        self.postMessage({ type: "checkpoint-artifact", id: activeRunId, name, epoch, artifact });
        return true;
      } catch (e) {
        self.console.error(`Failed to save checkpoint "${name}": ${e && e.message ? e.message : e}`);
        return null;
      }
    }
    if (!checkpointsDirHandle) {
      if (!checkpointNoted) {
        checkpointNoted = true;
        // The desktop app's worker (studio-tfjs-worker.js) says it is one: there, "this browser" is DLWAY itself.
        self.console.warn(self.__dlwayDesktop === true
          ? "No checkpoints are saved for this run: no project folder is open. Open one (File → Open Folder) to keep checkpoints in its checkpoints folder. The trained model is still kept in DLWAY."
          : "No checkpoints are saved for this run: there is no project folder, and saving progress in this browser is off or not available here (Training → Save progress in this browser). The trained model itself is still kept in this browser.");
      }
      return null;
    }
    try {
      const modelDir = await checkpointsDirHandle.getDirectoryHandle(name, { create: true });
      const artifact = await dlwaySerializeModel(model, {
        modelName: name,
        kind: "checkpoint",
        trainingState: {
          epoch,
          totalEpochs,
          metrics: metrics || {},
          optimizerNote: "weights-and-topology-only",
        },
      });
      await dlwayWriteArtifact(modelDir, "latest.json", artifact);
      self.console.log(`✓ Checkpoint saved: checkpoints/${name}/latest.json (epoch ${epoch})`);
      self.postMessage({ type: "model-saved", id: activeRunId, path: `checkpoints/${name}/latest.json`, kind: "checkpoint", name });
      return true;
    } catch (e) {
      self.console.error(`Failed to save checkpoint "${name}": ${e && e.message ? e.message : e}`);
      return null;
    }
  },

  /** Structured training-result payload — classical-ML generated code (classicalCodeGenerator.ts)
   *  calls this once at the end of a run to hand back metrics/coefficients/loss history/etc. as
   *  data rather than only console text, so the Model Builder UI can render them (confusion
   *  matrix, loss curve, ...) instead of the caller having to scrape the terminal output. No-ops
   *  (with a warning, not a throw) if the payload isn't at least plain-JSON-serializable, since
   *  this crosses a postMessage structured-clone boundary. */
  reportMetrics(payload) {
    try {
      self.postMessage({ type: "metrics", id: activeRunId, metrics: payload });
    } catch (e) {
      self.console.warn(`dlway.reportMetrics() payload could not be sent: ${e && e.message ? e.message : e}`);
    }
  },

  /** The model's answers on the rows held out for validation, kept with the run's record so a repeat can be compared row by row (lib/repro). */
  reportHeldOut(values) {
    if (Array.isArray(values)) postRunInfo(activeRunId, { ...(seededWith !== null ? { seed: seededWith } : null), heldOut: values.slice(0, 20000) });
  },

  /** Seeds the run (generated code calls this first): Math.random becomes a seeded generator until the run ends, so the same code on the same data trains the same way. */
  seedRandom(seed) {
    seedMathRandom(seed);
    postRunInfo(activeRunId, { seed: seededWith });
  },

  /** Rebuilds a model from a serialized artifact (the object saveModel captured) — no folder needed. */
  async loadModelArtifact(artifact) {
    return dlwayDeserializeModel(artifact);
  },

  /** Loads the latest checkpoint for a model name, or null if none exists / no folder is open. */
  async loadCheckpoint(name) {
    if (!checkpointsDirHandle) return null;
    try {
      const modelDir = await checkpointsDirHandle.getDirectoryHandle(name);
      const artifact = await dlwayReadArtifact(modelDir, "latest.json");
      const model = await dlwayDeserializeModel(artifact);
      const state = artifact.trainingState || { epoch: 0, totalEpochs: 0, metrics: {} };
      self.console.log(`✓ Loaded checkpoint "${name}" from epoch ${state.epoch}`);
      return { model, epoch: state.epoch, totalEpochs: state.totalEpochs, metrics: state.metrics };
    } catch (e) {
      return null;
    }
  },
};

// ── Run user code ──────────────────────────────────────────────────────────
async function runUserCode(code, id, isTypeScript, filename) {
  activeRunId = id;
  startResourceReporting(id);
  postRunInfo(id);

  let jsCode = code;

  // Transpile TypeScript if needed
  if (isTypeScript && tsReady && typeof ts !== "undefined") {
    try {
      const result = ts.transpileModule(code, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2020,
          module: ts.ModuleKind.None,
          experimentalDecorators: true,
          emitDecoratorMetadata: false,
          strict: false,
        },
        fileName: filename || "script.ts",
      });
      jsCode = result.outputText;
    } catch (e) {
      self.postMessage({ type: "output", text: `TypeScript error: ${e.message}`, id, level: "error" });
      self.postMessage({ type: "run-error", id, text: `TypeScript error: ${e.message}` });
      self.postMessage({ type: "done", id });
      stopResourceReporting();
      runPayload = null;
      globalThis.__dlwayHubData = null;
      captureModelArtifacts = false;
      activeRunId = null;
      return;
    }
  }

  // Rewrite ES module imports to work in eval context
  // NOTE: We do NOT strip generic require() calls — the bundled code provides its own require function
  jsCode = jsCode
    .replace(/(?:const|let|var)\s+(\w+)\s*=\s*require\(['"](?:@tensorflow\/tfjs|@tensorflow\/tfjs-core)['"]\)\s*;?/gm, "$1 = globalThis.tf;")
    .replace(/import\s+\*\s+as\s+(\w+)\s+from\s+['"]@tensorflow\/tfjs['"]/g, "const $1 = tf;")
    .replace(/import\s+\*\s+as\s+(\w+)\s+from\s+['"]@tensorflow\/tfjs-core['"]/g, "const $1 = tf;")
    .replace(/import\s+\{([^}]+)\}\s+from\s+['"]@tensorflow\/tfjs['"]/g, (_, imports) => {
      const names = imports.split(",").map(s => s.trim());
      return names.map(n => {
        const parts = n.split(/\s+as\s+/);
        return `const ${parts[1] || parts[0]} = tf.${parts[0].trim()};`;
      }).join("\n");
    })
    .replace(/import\s+.*?\s+from\s+['"][^'"]+['"]\s*;?/g, "// import removed (not available in worker sandbox)")
    .replace(/export\s+(default\s+)?/g, "");

  const wrapped = jsCode;

  try {
    const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
    const fn = new AsyncFunction(
      "console", "tf", "dlway", "process", "__filename", "__dirname", "module", "exports",
      wrapped
    );
    const moduleStub = { exports: {} };
    await fn(
      self.console,
      typeof tf !== "undefined" ? tf : undefined,
      dlway,
      { env: { NODE_ENV: "development" }, argv: ["node", filename || "script.js"], exit: () => {} },
      filename || "script.js",
      "/workspace",
      moduleStub,
      moduleStub.exports
    );
    self.postMessage({ type: "done", id });
  } catch (e) {
    self.postMessage({ type: "output", text: String(e), id, level: "error" });
    // Typed failure for callers that need to tell a crashed script from a finished one; the
    // output line above (and "done" below) are what the Code editor's terminal has always shown.
    self.postMessage({ type: "run-error", id, text: String(e) });
    self.postMessage({ type: "done", id });
  } finally {
    stopResourceReporting();
    restoreMathRandom();
    checkpointsToPage = false;
    runPayload = null;
    globalThis.__dlwayHubData = null;
    captureModelArtifacts = false;
    activeRunId = null;
    for (const pending of pendingPulls.values()) pending.reject(new Error("The run ended before the page answered."));
    pendingPulls.clear();
  }
}

// ── Message handler ────────────────────────────────────────────────────────
self.onmessage = async (e) => {
  const { type, code, id, isTypeScript, filename } = e.data;

  // The page's answer to a dlway.pull(): the run that asked is awaiting it, so this is handled while the run goes on.
  if (type === "pull-result") {
    const pending = pendingPulls.get(e.data.requestId);
    if (!pending) return;
    pendingPulls.delete(e.data.requestId);
    if (typeof e.data.error === "string") pending.reject(new Error(e.data.error));
    else pending.resolve(e.data.value);
    return;
  }

  if (type === "run") {
    if (!tfReady) {
      self.postMessage({ type: "output", text: "Worker not ready yet, please wait…", id, level: "warn" });
      self.postMessage({ type: "done", id });
      return;
    }
    // Directory handles (if a project folder is open) must be set before
    // runUserCode starts evaluating code — they ride in this same initial
    // message since eval'd code may call dlway.saveCheckpoint on its very
    // first epoch, before any later postMessage could arrive.
    modelsDirHandle = e.data.modelsDirHandle || null;
    checkpointsDirHandle = e.data.checkpointsDirHandle || null;
    // The page writes checkpoints itself (the desktop app: its folders are not reachable from a worker).
    checkpointsToPage = e.data.checkpointsToPage === true;
    runPayload = e.data.payload === undefined ? null : e.data.payload;
    globalThis.__dlwayHubData = e.data.hubRows ? dlwayUnpackRows(e.data.hubRows) : null;
    captureModelArtifacts = e.data.captureModelArtifacts === true;
    checkpointNoted = false;
    await runUserCode(code, id, isTypeScript, filename);
  }
};

// Start init immediately
init();

