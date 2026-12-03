// The page of a Hub model: drawn from the app description (`app.json`) and the hub manifest (`hub.json`), with plain DOM calls throughout, like a trained model's page, and
// asking for what the task needs: a text, labels, a question and a passage, a picture, a sound, a language, a conversation. The model runs in a worker (worker.ts); this
// file is the page around it.
//
// `update()` redraws the page from a new description without loading the model again, and keeps what the visitor has entered.

import { APP_PATH, blockShown, fillString, resolveAppSpec, safeImageUrl, type AppExample, type AppSpec, type BlockId } from "../../app/spec";
import { cameraAvailable, captureFromCamera } from "../../runtime/capture";
import { pictureControl, type PictureControl } from "../../runtime/controls";
import { el, setStyle, uid } from "../../runtime/dom";
import { fetchSource, memorySource, type FileSource, type MemoryFile } from "../../runtime/files";
import { renderMarkdown } from "../../runtime/markdown";
import { styleSheetText } from "../../runtime/styles";
import { defaultHubAppSpec, HUB_HIDDEN_BLOCKS } from "../app";
import { translationLanguages, spokenLanguages } from "../languages";
import { HUB_FORMAT_VERSION, HUB_MANIFEST_PATH, HUB_MODEL_DIR, parseLabels, readHubSource, resolveHubStrings, type HubManifest } from "../source";
import { hubTask, type HubOptionDef, type HubOptionValue, type HubTask } from "../tasks";
import { decodeAudio, recordingAvailable, sampleSound, samplePicture, startRecording, type Recording } from "./audio";
import { createEngine, type Engine, type Loaded, type WorkerLike } from "./engine";
import type { HubOutput, ProgressMessage, RunInput, WorkerConfig } from "./protocol";
import { describeOutput, renderOutput } from "./render";
import { HUB_CSS } from "./styles";
import { canExplainHub, hubWhyPanel, WHY_TOP_K } from "./why";

/** The worker's file in a bundle. */
export const HUB_WORKER_PATH = "runtime/dlway-hub-worker.js";

/** Above this a model is loaded when the visitor asks, not when the page opens: a phone on a mobile plan should choose. */
export const AUTO_LOAD_BYTES = 40 * 1024 * 1024;

export interface HubMountOptions {
  /** Where the bundle's files are fetched from. Defaults to the page's own address. */
  base?: string;
  /** The files themselves, by path, for a page that carries them (a single-file page, the Studio's preview). */
  files?: Record<string, MemoryFile>;
  source?: FileSource;
  /** An app description to draw instead of the bundle's `app.json`. */
  spec?: unknown;
  /** The worker's address. Defaults to the one in the bundle: next to the page, or made from the bundle's own file when the files are in memory. */
  workerUrl?: string;
  /** Takes a photo or a recording for a page that cannot ask for the camera or microphone itself (the Studio's preview frame). */
  capture?: (kind: "image" | "audio") => Promise<Blob | null>;
  /** Whether the browser's cache may be used for the model. A sandboxed frame has none. Defaults to yes. */
  browserCache?: boolean;
  /** Load the model when the page opens, whatever its size. Defaults to doing so for a small one. */
  autoLoad?: boolean;
  fullPage?: boolean;
  reportHeight?: boolean;
  /** Makes the worker, given its address. A test gives one of its own. */
  createWorker?: (url: string) => WorkerLike;
  onLoaded?: (info: { backend: string; loadMs: number; parameterCount: number }) => void;
  onPredict?: (info: { ms: number; backend: string }) => void;
}

export interface SelfTestReport {
  ok: boolean;
  ms: number;
  device: string;
  summary: string;
  error?: string;
}

export interface HubHandle {
  readonly spec: AppSpec;
  readonly manifest: HubManifest;
  update(spec: unknown): void;
  /** What is in the form now, by what it is for: `text`, `labels`, `question`, `context`. The builder turns it into an example. */
  entered(): { values: Record<string, string | number | boolean>; text: string };
  /** Loads the model if it is not loaded. */
  load(): Promise<void>;
  /** Asks the model a question of its own and says whether it answered. */
  selfTest(): Promise<SelfTestReport>;
  destroy(): void;
}

/** The sentence a worker's error is told to the visitor in. The library's own are for developers. */
export function explainError(message: string, modelId: string): string {
  if (/401|403|unauthorized|gated|forbidden/i.test(message)) return `${modelId} needs a Hugging Face login to download, so this page cannot load it.`;
  if (/404|could not locate|not found|file was not found/i.test(message)) return `A file of ${modelId} could not be found. The model may have been moved or deleted, or may not have been converted for use in a browser.`;
  if (/unsupported model type|not supported|unknown model/i.test(message)) return `transformers.js does not support this kind of model yet (${message}).`;
  if (/out of memory|allocation|oom|memory access/i.test(message)) return "The model needs more memory than this device has. Try a smaller model, or another device.";
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "The model could not be downloaded. Check the connection and try again.";
  return message;
}

async function readManifest(source: FileSource): Promise<HubManifest> {
  let raw: unknown;
  try {
    raw = JSON.parse(await source.readText(HUB_MANIFEST_PATH));
  } catch (error) {
    throw new Error(`This page has no ${HUB_MANIFEST_PATH} beside it, or it cannot be read (${error instanceof Error ? error.message : String(error)}).`);
  }
  const record = raw as Partial<HubManifest> | null;
  if (!record || record.kind !== "dlway-hub-bundle" || record.formatVersion !== HUB_FORMAT_VERSION) throw new Error(`${HUB_MANIFEST_PATH} is not a Hub page's manifest.`);
  const hub = readHubSource(record.hub);
  if (!hub) throw new Error(`${HUB_MANIFEST_PATH} does not say which model and task the page is for.`);
  return { ...(record as HubManifest), hub, strings: resolveHubStrings(record.strings), files: Array.isArray(record.files) ? record.files : [] };
}

async function readSpecFile(source: FileSource): Promise<unknown> {
  try {
    return JSON.parse(await source.readText(APP_PATH));
  } catch {
    return undefined;
  }
}

const sizeText = (bytes: number | null) => (bytes === null ? "size unknown" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`);

interface Message {
  role: "user" | "assistant";
  content: string;
}

/** Everything the visitor has entered and been shown, kept across a redraw. */
interface Kept {
  text: string;
  labels: string;
  question: string;
  context: string;
  picture: Blob | null;
  sound: Blob | null;
  settings: Record<string, HubOptionValue>;
  messages: Message[];
  output: HubOutput | null;
  outputPicture: Blob | null;
  /** What was asked for the answer shown, for "Why?". */
  asked: { input: RunInput; settings: Record<string, HubOptionValue> } | null;
  error: string;
  warning: string;
}

export async function mountHub(root: HTMLElement, options: HubMountOptions = {}): Promise<HubHandle> {
  root.classList.add("dlway-app");
  root.textContent = "";
  const inShadow = root.getRootNode() instanceof ShadowRoot;
  const fullPage = options.fullPage ?? !inShadow;
  const source = options.source ?? (options.files ? memorySource(options.files) : fetchSource(options.base ?? "./"));

  let manifest: HubManifest;
  try {
    manifest = await readManifest(source);
  } catch (error) {
    root.append(el("div", { class: "page" }, el("p", { class: "error", role: "alert" }, error instanceof Error ? error.message : String(error))));
    throw error;
  }
  const { hub } = manifest;
  const strings = manifest.strings;
  const task = hubTask(hub.task) as HubTask;
  const base = defaultHubAppSpec(hub, manifest.name, manifest.model.license ?? "");
  let spec = resolveAppSpec(options.spec ?? (await readSpecFile(source)), base);
  spec = { ...spec, blocks: spec.blocks.filter((block) => !HUB_HIDDEN_BLOCKS.includes(block.id)) };

  // ── The model's worker ──
  const blobUrls: string[] = [];
  const blobUrl = (bytes: BlobPart, type: string) => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    blobUrls.push(url);
    return url;
  };
  const workerUrl = async (): Promise<string> => {
    if (options.workerUrl) return options.workerUrl;
    if (options.files) return blobUrl(await source.read(HUB_WORKER_PATH), "text/javascript");
    return new URL(HUB_WORKER_PATH, new URL(options.base ?? "./", document.baseURI)).href;
  };
  let engine: Engine | null = null;
  /** Set once the runtime has refused the model's files as they are: every load after that is asked for with its rewriting of quantized graphs off. */
  let safe = false;
  const getEngine = async (): Promise<Engine> => {
    if (engine) return engine;
    const url = await workerUrl();
    const worker = options.createWorker ? options.createWorker(url) : (new Worker(url) as unknown as WorkerLike);
    engine = createEngine(worker, { onLoaded: (loaded) => showReady(loaded) });
    return engine;
  };

  const workerConfig = async (): Promise<WorkerConfig> => {
    let memory: Record<string, string> | null = null;
    if (hub.weights === "bundle" && options.files) {
      memory = {};
      for (const entry of manifest.files) {
        if (entry.path.startsWith(HUB_MODEL_DIR)) memory[entry.path.slice(HUB_MODEL_DIR.length)] = blobUrl(await source.read(entry.path), "application/octet-stream");
      }
    }
    return {
      task: hub.task,
      modelId: hub.modelId,
      revision: hub.revision,
      dtype: hub.dtype,
      device: hub.device,
      library: manifest.runtime.library.url,
      // A path on the page's own site, not an address: the library only looks for files in a folder it is given as a path.
      local: hub.weights === "bundle" && !options.files ? { path: new URL(HUB_MODEL_DIR, new URL(options.base ?? "./", document.baseURI)).pathname } : null,
      memory,
      browserCache: options.browserCache ?? true,
      ...(safe ? { safe } : {}),
    };
  };

  // ── State that outlives a redraw ──
  const kept: Kept = {
    text: "",
    labels: typeof hub.options.labels === "string" ? hub.options.labels : "",
    question: "",
    context: "",
    picture: null,
    sound: null,
    settings: { ...hub.options },
    messages: [],
    output: null,
    outputPicture: null,
    asked: null,
    error: "",
    warning: "",
  };
  let loadedInfo: Loaded | null = null;
  let loadFailure = "";
  let loadStarted = 0;
  let loadingNow: Promise<void> | null = null;
  const files = new Map<string, { loaded: number; total: number }>();
  let fraction: number | null = null;
  let progressText = "";
  let busy = false;
  let recording: Recording | null = null;
  // The page as it is drawn now. A redraw (the Studio's preview sends one when the page's description changes, and when the model has loaded) can come in the middle of an answer, and
  // the answer then belongs to the page as it is drawn when it arrives, not to the one the question was asked on.
  let rendered: {
    destroy(): void;
    snapshot(): void;
    fill(example: AppExample): void;
    refresh(): void;
    /** Shows the button, the answer and the notes as they stand. */
    result(): void;
    /** Shows the conversation's last answer as it is written. */
    streamChat(content: string): void;
    /** Shows a text as it is written. */
    streamText(content: string): void;
  } | null = null;

  const deviceName = (device: string) => (device === "webgpu" ? "WebGPU" : "WebAssembly");
  function showReady(loaded: Loaded): void {
    loadedInfo = loaded;
    fraction = null;
    progressText = fillString(strings.modelReady, { device: deviceName(loaded.device) }) + (loaded.note ? ` ${loaded.note}` : "");
    rendered?.refresh();
  }

  const onProgress = (message: ProgressMessage) => {
    if (message.file && message.total) files.set(message.file, { loaded: message.loaded ?? 0, total: message.total });
    else if (message.file && !files.has(message.file)) files.set(message.file, { loaded: 0, total: 0 });
    const totals = [...files.values()];
    const total = totals.reduce((n, f) => n + f.total, 0);
    fraction = total > 0 && totals.every((f) => f.total > 0) ? totals.reduce((n, f) => n + f.loaded, 0) / total : null;
    progressText = message.file ? fillString(strings.loading, { file: message.file.split("/").pop() ?? message.file }) : strings.loadingModel;
    rendered?.refresh();
  };

  /** Loads the model once; every caller waits for the same load. */
  const ensureLoaded = (): Promise<void> => {
    if (loadedInfo) return Promise.resolve();
    if (!loadingNow) {
      loadFailure = "";
      loadStarted = performance.now();
      progressText = strings.loadingModel;
      rendered?.refresh();
      loadingNow = (async () => {
        let loaded: Loaded;
        try {
          loaded = await (await getEngine()).load(await workerConfig(), onProgress);
        } catch (error) {
          // The runtime refuses some files as they are, and cannot be asked again after it has: a new worker is started, and asked to load without the rewriting that fails.
          if (safe || !/can'?t create a session/i.test(error instanceof Error ? error.message : String(error))) throw error;
          safe = true;
          engine?.dispose();
          engine = null;
          files.clear();
          loaded = await (await getEngine()).load(await workerConfig(), onProgress);
        }
        showReady(loaded);
        options.onLoaded?.({ backend: loaded.device, loadMs: performance.now() - loadStarted, parameterCount: 0 });
      })().catch((error) => {
        loadFailure = explainError(error instanceof Error ? error.message : String(error), hub.modelId);
        loadingNow = null;
        rendered?.refresh();
        throw new Error(loadFailure);
      });
    }
    return loadingNow;
  };

  const render = () => {
    rendered?.snapshot();
    rendered?.destroy();
    root.textContent = "";
    root.dataset.theme = spec.look.theme;
    if (fullPage) {
      document.title = spec.page.title;
      document.documentElement.lang = spec.page.language;
    }
    setStyle(root, "dlway-app-styles", styleSheetText({ ...spec, look: { ...spec.look, customCss: `${HUB_CSS}\n${spec.look.customCss}` } }, { fullPage }));

    const page = el("div", { class: "page" });
    const cleanup: (() => void)[] = [];
    const maskToken = () => loadedInfo?.maskToken ?? "[MASK]";

    // ── Status of the model ──
    const statusText = el("span", { role: "status" });
    const progress = el("progress", { max: "1" });
    const loadButton = el("button", { type: "button", class: "secondary", "data-action": "load" }, fillString(strings.loadModel, { size: sizeText(manifest.download.bytes) }));
    const status = el("div", { class: "status" }, statusText, progress, loadButton);
    loadButton.addEventListener("click", () => void ensureLoaded().catch(() => undefined));
    const refreshStatus = () => {
      const loading = !!loadingNow && !loadedInfo;
      statusText.textContent = loadFailure ? loadFailure : loadedInfo ? progressText : loading ? progressText : "";
      statusText.className = loadFailure ? "error" : "";
      progress.hidden = !(loading && fraction !== null);
      if (fraction !== null) progress.value = fraction;
      loadButton.hidden = !!loadedInfo || loading;
      loadButton.textContent = loadFailure ? strings.retry : fillString(strings.loadModel, { size: sizeText(manifest.download.bytes) });
      status.hidden = !loadFailure && !loading && !loadedInfo && !!(options.autoLoad ?? (manifest.download.bytes ?? 0) <= AUTO_LOAD_BYTES);
    };

    // ── Inputs ──
    const inputsNode = el("div");
    const fieldFor = (id: string, label: string, control: HTMLElement, help?: string) => el("div", {}, el("label", { class: "field", for: id }, label, help ? el("span", { class: "help" }, help) : null), control);

    let textBox: HTMLTextAreaElement | null = null;
    let labelsBox: HTMLInputElement | null = null;
    let questionBox: HTMLInputElement | null = null;
    let contextBox: HTMLTextAreaElement | null = null;
    let picture: PictureControl | null = null;
    let soundNode: { destroy(): void } | null = null;
    let composer: HTMLTextAreaElement | null = null;

    const chat = task.id === "text-generation" && kept.settings.mode !== "complete";
    const wantsText = task.needs.includes("text") || (task.id === "text-generation" && !chat);
    const textarea = (id: string, placeholder: string, value: string, onInput: (v: string) => void) => {
      const box = el("textarea", { id, placeholder, "aria-label": placeholder, "data-input": id });
      box.value = value;
      box.addEventListener("input", () => onInput(box.value));
      return box;
    };
    const lineInput = (id: string, placeholder: string, value: string, onInput: (v: string) => void) => {
      const box = el("input", { type: "text", id, placeholder, "data-input": id });
      box.value = value;
      box.addEventListener("input", () => onInput(box.value));
      return box;
    };
    const languageSelect = (id: string, list: { code: string; name: string }[], key: string, blank: string | null) => {
      const select = el("select", { id, "data-input": id });
      if (blank !== null) select.append(el("option", { value: "" }, blank));
      for (const language of list) select.append(el("option", { value: language.code }, language.name));
      const current = String(kept.settings[key] ?? "");
      if (list.some((language) => language.code === current) || blank !== null) select.value = current;
      else {
        // A model that needs both languages is never asked without them: start from English and French.
        const preferred = list.find((language) => language.name === (key === "src_lang" ? "English" : "French")) ?? list[0];
        select.value = preferred.code;
        kept.settings[key] = preferred.code;
      }
      select.addEventListener("change", () => (kept.settings[key] = select.value));
      return select;
    };

    if (wantsText) {
      const id = uid("text");
      const placeholder = task.id === "fill-mask" ? fillString(strings.mask, { mask: maskToken() }) : task.id === "text-generation" ? strings.completePlaceholder : spec.strings.enterText;
      textBox = textarea(id, placeholder, kept.text, (v) => (kept.text = v));
      inputsNode.append(textBox);
      if (task.id === "fill-mask") inputsNode.append(el("p", { class: "hint" }, fillString(strings.mask, { mask: maskToken() })));
    }
    if (task.needs.includes("question")) {
      const id = uid("question");
      questionBox = lineInput(id, strings.question, kept.question, (v) => (kept.question = v));
      inputsNode.append(fieldFor(id, strings.question, questionBox));
    }
    if (task.needs.includes("context")) {
      const id = uid("context");
      contextBox = textarea(id, strings.passage, kept.context, (v) => (kept.context = v));
      inputsNode.append(fieldFor(id, strings.passage, contextBox));
    }
    if (task.needs.includes("languages") && manifest.translation) {
      const list = translationLanguages(manifest.translation);
      const from = uid("from");
      const to = uid("to");
      inputsNode.append(el("div", { class: "pair" }, fieldFor(from, strings.from, languageSelect(from, list, "src_lang", null)), fieldFor(to, strings.to, languageSelect(to, list, "tgt_lang", null))));
    }
    if (task.needs.includes("image")) {
      picture = pictureControl({
        strings: spec.strings,
        capture: options.capture ? () => options.capture!("image") : undefined,
        captureHere: () => captureFromCamera(root, spec.strings),
        cameraAvailable: cameraAvailable(),
      });
      if (kept.picture) picture.write(kept.picture);
      inputsNode.append(picture.node);
    }
    if (task.needs.includes("audio")) {
      const control = soundControl();
      soundNode = control;
      inputsNode.append(control.node);
      if (manifest.speech.manyLanguages) {
        const id = uid("spoken");
        inputsNode.append(fieldFor(id, strings.languageSpoken, languageSelect(id, spokenLanguages(), "language", strings.autoDetect)));
      }
    }
    if (task.needs.includes("labels")) {
      const id = uid("labels");
      labelsBox = lineInput(id, strings.labels, kept.labels, (v) => (kept.labels = v));
      inputsNode.append(fieldFor(id, strings.labels, labelsBox, strings.labelsHelp));
    }
    if (chat) {
      composer = textarea(uid("message"), strings.chatPlaceholder, "", () => undefined);
      composer.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          void ask();
        }
      });
      inputsNode.append(el("div", { class: "composer" }, composer));
    }

    // The sound control: a file, or the microphone.
    function soundControl() {
      const file = el("input", { type: "file", accept: "audio/*", class: "visually-hidden", "aria-label": strings.chooseAudio, "data-input": "sound", tabindex: "-1" });
      const player = el("audio", { controls: "" });
      player.hidden = true;
      let url: string | null = null;
      const note = el("p", { class: "error" });
      note.hidden = true;
      const set = (blob: Blob | null) => {
        kept.sound = blob;
        note.hidden = true;
        if (url) URL.revokeObjectURL(url);
        url = blob ? URL.createObjectURL(blob) : null;
        player.hidden = !blob;
        if (url) player.src = url;
      };
      if (kept.sound) set(kept.sound);
      const choose = el("button", { type: "button", class: "secondary" }, strings.chooseAudio);
      choose.addEventListener("click", () => file.click());
      file.addEventListener("change", () => file.files?.[0] && set(file.files[0]));
      const buttons: HTMLElement[] = [choose];
      if (recordingAvailable() || options.capture) {
        const record = el("button", { type: "button", class: "secondary", "data-action": "record" }, strings.record);
        const fail = (error: unknown) => {
          note.textContent = fillString(strings.micRefused, { reason: error instanceof Error ? error.message : String(error) });
          note.hidden = false;
        };
        record.addEventListener("click", async () => {
          try {
            if (recording) {
              const clip = await recording.stop();
              recording = null;
              record.textContent = strings.record;
              record.classList.remove("recording");
              set(clip);
              return;
            }
            if (options.capture) {
              const clip = await options.capture("audio");
              if (clip) set(clip);
              return;
            }
            recording = await startRecording();
            record.textContent = strings.stopRecording;
            record.classList.add("recording");
          } catch (error) {
            recording = null;
            record.textContent = strings.record;
            fail(error);
          }
        });
        buttons.push(record);
      }
      const node = el("div", {}, el("div", { class: "sound" }, strings.dropAudio, el("br"), ...buttons, file, player), note);
      return {
        node,
        destroy: () => {
          recording?.cancel();
          recording = null;
          if (url) URL.revokeObjectURL(url);
        },
      };
    }

    // ── What the visitor can adjust ──
    const settingsDefs = task.options.filter((option) => option.visitor);
    let settingsNode: HTMLElement | null = null;
    if (settingsDefs.length > 0) {
      settingsNode = el("details", { class: "settings" }, el("summary", {}, strings.settings));
      for (const def of settingsDefs) settingsNode.append(settingControl(def));
    }
    function settingControl(def: HubOptionDef): HTMLElement {
      const id = uid("setting");
      const value = kept.settings[def.key] ?? def.default;
      const label = el("label", { class: "field", for: id }, def.label, def.help ? el("span", { class: "help" }, def.help) : null);
      if (def.type === "boolean") {
        const box = el("input", { type: "checkbox", id, role: "switch", "data-setting": def.key });
        box.checked = value === true;
        box.addEventListener("change", () => (kept.settings[def.key] = box.checked));
        return el("div", {}, label, el("div", { class: "switch" }, box));
      }
      if (def.type === "select") {
        const select = el("select", { id, "data-setting": def.key });
        for (const choice of def.choices ?? []) select.append(el("option", { value: choice.value }, choice.label));
        select.value = String(value);
        select.addEventListener("change", () => (kept.settings[def.key] = select.value));
        return el("div", {}, label, select);
      }
      if (def.type === "number" && def.min !== undefined && def.max !== undefined) {
        const range = el("input", { type: "range", id, min: String(def.min), max: String(def.max), step: String(def.step ?? 1), "data-setting": def.key });
        range.value = String(value);
        const output = el("output", { for: id }, range.value);
        range.addEventListener("input", () => {
          kept.settings[def.key] = Number(range.value);
          output.textContent = range.value;
        });
        return el("div", {}, label, el("div", { class: "slider" }, range, output));
      }
      const box = el("input", { type: def.type === "number" ? "number" : "text", id, "data-setting": def.key });
      box.value = String(value);
      box.addEventListener("input", () => (kept.settings[def.key] = def.type === "number" ? Number(box.value) : box.value));
      return el("div", {}, label, box);
    }

    // ── The answer ──
    const resultsNode = el("div", { "aria-live": "polite", "data-results": "" });
    const notesNode = el("div", { "data-notes": "" });
    const showAnswer = () => {
      resultsNode.textContent = "";
      if (chat) {
        const conversation = el("div", { class: "chat", "data-chat": "" });
        for (const message of kept.messages) conversation.append(el("div", { class: `bubble ${message.role}` }, message.content));
        resultsNode.append(kept.messages.length > 0 ? conversation : el("div", { class: "empty" }, spec.strings.noAnswer));
        return;
      }
      if (kept.output) {
        resultsNode.append(renderOutput(kept.output, spec, strings, kept.outputPicture));
        if (spec.explain && kept.asked && canExplainHub(task.id, kept.output) && kept.output.kind === "classes") {
          const asked = kept.asked;
          const top = kept.output.items[0];
          resultsNode.append(hubWhyPanel({ task: task.id, input: asked.input, label: top.label, score: top.score, run: async (input) => (await (await getEngine()).run(input, { ...asked.settings, top_k: WHY_TOP_K })).output }, spec));
        }
      }
      else resultsNode.append(el("div", { class: "empty" }, spec.strings.noAnswer));
    };
    const setNotes = () => {
      notesNode.textContent = "";
      if (kept.warning) notesNode.append(el("p", { class: "warn", role: "note" }, kept.warning));
      if (kept.error) notesNode.append(el("p", { class: "error", role: "alert" }, kept.error));
    };

    const run = el("button", { type: "button", "data-action": "run" }, chat ? strings.send : spec.strings.run);
    const stop = el("button", { type: "button", class: "secondary", "data-action": "stop" }, strings.stop);
    stop.hidden = true;
    const clear = el("button", { type: "button", class: "secondary", "data-action": "clear" }, spec.strings.clear);
    const setBusy = (value: boolean) => {
      busy = value;
      run.disabled = value;
      run.textContent = value ? spec.strings.running : chat ? strings.send : spec.strings.run;
      stop.hidden = !(value && task.output === "stream");
    };

    /** The input as the model takes it. Throws a sentence a visitor can act on. */
    async function read(): Promise<RunInput> {
      const need = (value: string, message: string) => {
        if (!value.trim()) throw new Error(message);
        return value;
      };
      const input: RunInput = {};
      if (chat) {
        const message = need(composer?.value ?? "", strings.needText).trim();
        const system = typeof kept.settings.system === "string" ? kept.settings.system.trim() : "";
        input.messages = [...(system ? [{ role: "system" as const, content: system }] : []), ...kept.messages.map((m) => ({ role: m.role, content: m.content })), { role: "user", content: message }];
        return input;
      }
      if (wantsText) input.text = need(kept.text, strings.needText).replace(/\{mask\}/g, maskToken());
      if (task.needs.includes("question")) input.question = need(kept.question, strings.needQuestion);
      if (task.needs.includes("context")) input.context = need(kept.context, strings.needPassage);
      if (task.needs.includes("labels")) {
        const labels = parseLabels(kept.labels);
        if (labels.length < 2) throw new Error(strings.needLabels);
        input.labels = labels;
      }
      if (task.needs.includes("image")) input.image = picture!.read();
      if (task.needs.includes("audio")) {
        if (!kept.sound) throw new Error(strings.needSound);
        input.audio = await decodeAudio(kept.sound, loadedInfo?.samplingRate ?? 16000);
      }
      return input;
    }

    async function ask(): Promise<void> {
      if (busy) return;
      kept.error = "";
      kept.warning = "";
      setBusy(true);
      try {
        const input = await read();
        await ensureLoaded();
        const running = await getEngine();
        const settings = { ...kept.settings };
        const t0 = performance.now();
        if (chat) {
          // The visitor's message and the answer as it is written.
          const asked = input.messages![input.messages!.length - 1].content;
          kept.messages.push({ role: "user", content: asked }, { role: "assistant", content: "" });
          if (composer) composer.value = "";
          rendered?.result();
          const reply = kept.messages[kept.messages.length - 1];
          const answer = await running.run(input, settings, (piece) => {
            reply.content += piece;
            rendered?.streamChat(reply.content);
          });
          if (answer.output.kind === "text") reply.content = answer.output.text;
          options.onPredict?.({ ms: performance.now() - t0, backend: loadedInfo?.device ?? "" });
        } else {
          kept.outputPicture = input.image ?? null;
          let streamed = "";
          const answer = await running.run(
            input,
            settings,
            task.output === "stream"
              ? (piece) => {
                  streamed += piece;
                  rendered?.streamText(streamed);
                }
              : undefined,
          );
          kept.output = answer.output;
          kept.asked = { input, settings };
          options.onPredict?.({ ms: performance.now() - t0, backend: loadedInfo?.device ?? "" });
        }
      } catch (error) {
        kept.error = explainError(error instanceof Error ? error.message : String(error), hub.modelId);
        const last = kept.messages[kept.messages.length - 1];
        if (chat && last?.role === "assistant" && last.content === "") {
          // The question goes back in the box, to be sent again.
          kept.messages.pop();
          const asked = kept.messages.pop();
          if (asked && composer) composer.value = asked.content;
        }
      } finally {
        busy = false;
        (rendered ?? { result: refreshResult }).result();
      }
    }
    /** The button, the answer and the notes, as they stand, on the page as it is drawn. */
    function refreshResult(): void {
      setBusy(busy);
      showAnswer();
      setNotes();
    }
    run.addEventListener("click", () => void ask());
    stop.addEventListener("click", () => engine?.stop());
    clear.addEventListener("click", () => {
      rendered?.destroy();
      rendered = null;
      kept.output = null;
      kept.outputPicture = null;
      kept.asked = null;
      kept.error = "";
      kept.warning = "";
      kept.text = "";
      kept.question = "";
      kept.context = "";
      kept.picture = null;
      kept.sound = null;
      kept.messages = [];
      render();
    });

    const fill = (example: AppExample) => {
      const values = example.values ?? {};
      const mask = maskToken();
      if (typeof values.text === "string") {
        kept.text = values.text.replace(/\{mask\}/g, mask);
        if (textBox) textBox.value = kept.text;
        if (composer) composer.value = kept.text;
      }
      if (typeof values.labels === "string" && labelsBox) labelsBox.value = kept.labels = values.labels;
      if (typeof values.question === "string" && questionBox) questionBox.value = kept.question = values.question;
      if (typeof values.context === "string" && contextBox) contextBox.value = kept.context = values.context;
    };

    const blockNode = (id: BlockId): HTMLElement | null => {
      switch (id) {
        case "header":
          return null;
        case "description":
          return spec.page.description.trim() ? el("section", { class: "block prose" }, renderMarkdown(spec.page.description)) : null;
        case "inputs": {
          const actions = el("div", { class: "actions" }, run, stop, clear);
          return el("section", { class: "block", "aria-label": "Inputs" }, status, inputsNode, ...(settingsNode ? [settingsNode] : []), actions, notesNode);
        }
        case "results":
          return el("section", { class: "block", "aria-label": "Results" }, resultsNode);
        case "examples": {
          const usable = spec.examples.filter((example) => !!example.values);
          if (usable.length === 0 || chat) return null;
          const chips = el("div", { class: "chips" });
          for (const example of usable) {
            const chip = el("button", { type: "button", class: "chip", "data-example": example.label }, example.label);
            chip.addEventListener("click", () => {
              fill(example);
              void ask();
            });
            chips.append(chip);
          }
          return el("section", { class: "block", "aria-label": spec.strings.examples }, el("h2", { class: "title" }, spec.strings.examples), chips);
        }
        case "batch":
          return null;
        case "details": {
          const about = el("dl");
          const row = (term: string, detail: string | Node) => about.append(el("dt", {}, term), el("dd", {}, detail));
          const link = el("a", { href: `https://huggingface.co/${hub.modelId}`, target: "_blank", rel: "noopener noreferrer" }, hub.modelId);
          row("Model", link);
          row("Task", task.label);
          row("Hardware", loadedInfo ? fillString(spec.strings.hardware, { backend: deviceName(loadedInfo.device) }) : "Chosen when the model loads");
          if (loadedInfo) row("Precision", loadedInfo.dtype);
          if (manifest.download.bytes !== null) row("Download", sizeText(manifest.download.bytes));
          if (spec.card.license.trim()) row("Licence", spec.card.license);
          const card = el("div", { class: "prose" });
          const part = (title: string, body: string) => {
            if (body.trim()) card.append(el("h3", {}, title), renderMarkdown(body));
          };
          part("What it is", spec.card.summary);
          part("Intended use", spec.card.intendedUse);
          part("Limits", spec.card.limits);
          return el("section", { class: "block", "aria-label": spec.strings.details }, el("h2", { class: "title" }, spec.strings.details), about, card);
        }
        case "disclaimer":
          return spec.disclaimer.trim() ? el("section", { class: "block disclaimer" }, renderMarkdown(spec.disclaimer)) : null;
      }
    };

    if (blockShown(spec, "header")) {
      const logo = safeImageUrl(spec.page.logo);
      page.append(el("div", { class: "brand" }, logo ? el("img", { src: logo, alt: "" }) : null, el("h1", {}, spec.page.title)));
      if (spec.page.tagline) page.append(el("p", { class: "tagline" }, spec.page.tagline));
    }
    page.append(el("p", { class: "privacy" }, spec.strings.privacy));
    for (const { id, enabled } of spec.blocks) {
      if (!enabled) continue;
      const node = blockNode(id);
      if (node) page.append(node);
    }
    if (spec.footer.trim()) page.append(el("footer", {}, spec.footer));
    root.append(page);
    showAnswer();
    setNotes();
    refreshStatus();
    setBusy(busy);

    rendered = {
      snapshot: () => {
        if (picture) {
          try {
            kept.picture = picture.read();
          } catch {
            kept.picture = null;
          }
        }
      },
      fill,
      refresh: refreshStatus,
      result: refreshResult,
      streamChat: (content) => {
        const bubble = resultsNode.querySelector(".bubble.assistant:last-child");
        if (bubble) bubble.textContent = content;
      },
      streamText: (content) => {
        resultsNode.textContent = "";
        resultsNode.append(renderOutput({ kind: "text", text: content }, spec, strings, null));
      },
      destroy: () => {
        picture?.destroy();
        soundNode?.destroy();
        cleanup.forEach((fn) => fn());
      },
    };
  };

  render();
  if (options.autoLoad ?? (manifest.download.bytes ?? 0) <= AUTO_LOAD_BYTES) void ensureLoaded().catch(() => undefined);

  // A page inside another page (an iframe embed) tells it how tall it is, so the embedding page can fit it.
  const framed = typeof window !== "undefined" && window.parent !== window;
  const observers: ResizeObserver[] = [];
  if ((options.reportHeight ?? framed) && typeof ResizeObserver !== "undefined") {
    const tell = () => window.parent.postMessage({ dlway: "resize", height: Math.ceil(root.scrollHeight) }, "*");
    const observer = new ResizeObserver(tell);
    observer.observe(root);
    observers.push(observer);
    tell();
  }

  const handle: HubHandle = {
    get spec() {
      return spec;
    },
    manifest,
    update(next) {
      spec = resolveAppSpec(next, base);
      spec = { ...spec, blocks: spec.blocks.filter((block) => !HUB_HIDDEN_BLOCKS.includes(block.id)) };
      render();
    },
    entered() {
      const values: Record<string, string | number | boolean> = {};
      if (kept.text) values.text = kept.text;
      if (kept.labels) values.labels = kept.labels;
      if (kept.question) values.question = kept.question;
      if (kept.context) values.context = kept.context;
      return { values, text: kept.text };
    },
    load: ensureLoaded,
    async selfTest() {
      const started = performance.now();
      try {
        await ensureLoaded();
        const running = await getEngine();
        const info = loadedInfo as Loaded | null;
        const input: RunInput = {};
        if (task.needs.includes("text") || task.id === "text-generation") input.text = task.id === "fill-mask" ? `Paris is the ${info?.maskToken ?? "[MASK]"} of France.` : "The weather is lovely today, and the town is quiet.";
        if (task.needs.includes("chat")) input.messages = [{ role: "user", content: "Say hello." }];
        if (task.needs.includes("labels")) input.labels = ["weather", "sport", "music"];
        if (task.needs.includes("question")) input.question = "Where is the tower?";
        if (task.needs.includes("context")) input.context = "The tower is in Paris, near the river.";
        if (task.needs.includes("image")) input.image = await samplePicture();
        if (task.needs.includes("audio")) input.audio = sampleSound(info?.samplingRate ?? 16000);
        const answer = await running.run(input, { ...hub.options, max_new_tokens: 16 });
        return { ok: true, ms: answer.ms, device: info?.device ?? "", summary: describeOutput(answer.output) };
      } catch (error) {
        return { ok: false, ms: performance.now() - started, device: loadedInfo?.device ?? "", summary: "", error: error instanceof Error ? error.message : String(error) };
      }
    },
    destroy() {
      rendered?.destroy();
      observers.forEach((o) => o.disconnect());
      engine?.dispose();
      engine = null;
      blobUrls.forEach((url) => URL.revokeObjectURL(url));
    },
  };
  (globalThis as { dlwayHubApp?: HubHandle }).dlwayHubApp = handle;
  return handle;
}
