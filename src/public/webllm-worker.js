// The in-browser model for the canvas command bar (module plan M12, Route 2: experimental). A worker of its own, so loading and answering never hold up the page. It imports WebLLM
// (pinned) from jsDelivr, which fetches the model's weights from Hugging Face the first time and keeps them in the browser's cache. Nothing it is asked leaves the browser.
// An installation with its own runtime mirror (NEXT_PUBLIC_STUDIO_RUNTIME_ASSET_BASE, passed in this worker's address) takes all three from it, under hostname/path:
// the library, the weights and the compiled model (scripts/webllm-manifest.mjs lists them for scripts/mirror-runtime-assets.mjs). Nothing then comes from elsewhere.
//
//   in:  {id, type: "cached", model} | {id, type: "load", model} | {id, type: "complete", model, messages, schema, maxTokens}
//   out: {id, type: "progress", progress, text} … then {id, type: "done", result} or {id, type: "error", message}

const assetBase = new URL(self.location.href).searchParams.get("assetBase");
const mirrored = (url) => {
  if (!assetBase) return url;
  const source = new URL(url);
  // Absolute: WebLLM builds the file addresses with new URL(), which takes no relative one.
  return `${new URL(assetBase.replace(/\/$/, ""), self.location.origin).href}/${source.hostname}${source.pathname}${source.search}`;
};
// From a mirror, the package's own single-file build: jsDelivr's "+esm" form is made by jsDelivr and cannot be copied from the package.
const WEBLLM = assetBase ? mirrored("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.79/lib/index.js") : "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.79/+esm";

/** The library's model list pointed at the mirror; undefined (its own) without one. */
function appConfig(lib, model) {
  if (!assetBase) return undefined;
  const record = lib.prebuiltAppConfig.model_list.find((item) => item.model_id === model);
  if (!record) throw new Error(`The WebLLM library does not list the model ${model}.`);
  return { ...lib.prebuiltAppConfig, model_list: [{ ...record, model: mirrored(record.model), model_lib: mirrored(record.model_lib) }] };
}

let library = null;
let engine = null;
let loaded = null;

async function webllm() {
  if (!library) library = import(WEBLLM);
  try {
    return await library;
  } catch (error) {
    library = null;
    throw new Error(`The WebLLM library could not be fetched (${error && error.message ? error.message : error}). It needs the internet the first time.`);
  }
}

async function load(model, report) {
  if (engine && loaded === model) return;
  const adapter = await self.navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error("This browser gives no WebGPU adapter, which the in-browser model needs.");
  if (!adapter.features.has("shader-f16")) throw new Error("This GPU or browser lacks 16-bit shader support (shader-f16), which this model needs.");
  const lib = await webllm();
  if (engine) {
    await engine.unload();
    engine = null;
  }
  const config = appConfig(lib, model);
  engine = await lib.CreateMLCEngine(model, { ...(config ? { appConfig: config } : {}), initProgressCallback: (p) => report(p.progress, p.text) });
  loaded = model;
}

// One request at a time: the engine holds one conversation.
let queue = Promise.resolve();

self.onmessage = (event) => {
  const { id, type, model } = event.data;
  const reply = (message) => self.postMessage({ id, ...message });
  const report = (progress, text) => reply({ type: "progress", progress, text });
  queue = queue.then(async () => {
    try {
      if (type === "cached") {
        const lib = await webllm();
        return reply({ type: "done", result: await lib.hasModelInCache(model, appConfig(lib, model)) });
      }
      await load(model, report);
      if (type === "load") return reply({ type: "done", result: true });
      if (type !== "complete") throw new Error(`Unknown request "${type}".`);
      const { messages, schema, maxTokens } = event.data;
      const answer = await engine.chat.completions.create({ messages, temperature: 0, max_tokens: maxTokens, response_format: { type: "json_object", schema: JSON.stringify(schema) } });
      reply({ type: "done", result: answer.choices[0]?.message?.content ?? "" });
    } catch (error) {
      reply({ type: "error", message: error && error.message ? error.message : String(error) });
    }
  });
};
