// GLM-OCR in the browser (OCR plan P4, experimental): a worker of its own, so loading and reading never hold up the page. It imports transformers.js (pinned) from jsDelivr, which fetches
// the model's files from Hugging Face the first time and keeps them in the browser's cache. The page pictures it reads stay in the browser.
//
//   in:  {id, type: "read", model, image: data: URL}
//   out: {id, type: "progress", text} … then {id, type: "done", result} or {id, type: "error", message}

const TRANSFORMERS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0";
const PROMPT = "Text Recognition:";
// a page of tables can need a few thousand tokens
const MAX_NEW_TOKENS = 4000;
// A page picture of 1,800 pixels ran this laptop's browser out of memory in the vision encoder; 1,280 on the long side read it (OCR plan §11.14).
const LONG_SIDE = 1280;
const PARTS = { vision_encoder: "q4f16", embed_tokens: "q4f16", decoder_model_merged: "q4f16" };

let parts = null;

async function load(id, model) {
  if (parts && parts.model === model) return parts;
  const adapter = await self.navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error("This browser gives no WebGPU adapter, which GLM-OCR needs.");
  if (!adapter.features.has("shader-f16")) throw new Error("This GPU or browser lacks 16-bit shader support (shader-f16), which GLM-OCR needs.");
  let library;
  try {
    library = await import(TRANSFORMERS);
  } catch (error) {
    throw new Error(`The library that runs GLM-OCR could not be fetched (${error && error.message ? error.message : error}). It needs the internet the first time.`);
  }
  const { AutoProcessor, AutoModelForImageTextToText, RawImage } = library;
  let last = 0;
  const processor = await AutoProcessor.from_pretrained(model);
  const net = await AutoModelForImageTextToText.from_pretrained(model, {
    dtype: PARTS,
    device: "webgpu",
    // the weights sit in .onnx_data files beside each part; without this they are not loaded
    use_external_data_format: true,
    progress_callback: (p) => {
      if (p.status === "progress" && (p.progress - last >= 10 || p.progress < last)) {
        last = p.progress;
        self.postMessage({ id, type: "progress", text: `Downloading GLM-OCR · ${p.file.split("/").pop()} ${Math.round(p.progress)}%` });
      }
    },
  });
  parts = { model, processor, net, RawImage };
  return parts;
}

// The page arrives as a data: URL. Fetching it would need data: in this worker's connect-src, so it is decoded here instead.
function blobOf(dataUrl) {
  const comma = dataUrl.indexOf(",");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: dataUrl.slice(5, dataUrl.indexOf(";")) });
}

// One page at a time: the model holds one answer.
let queue = Promise.resolve();

self.onmessage = (event) => {
  const { id, type, model, image } = event.data;
  const reply = (message) => self.postMessage({ id, ...message });
  queue = queue.then(async () => {
    try {
      if (type !== "read") throw new Error(`Unknown request "${type}".`);
      const { processor, net, RawImage } = await load(id, model);
      reply({ type: "progress", text: "GLM-OCR is reading the page" });
      let picture = (await RawImage.fromBlob(blobOf(image))).rgb();
      const long = Math.max(picture.width, picture.height);
      if (long > LONG_SIDE) picture = await picture.resize(Math.round((picture.width * LONG_SIDE) / long), Math.round((picture.height * LONG_SIDE) / long));
      const prompt = processor.apply_chat_template([{ role: "user", content: [{ type: "image" }, { type: "text", text: PROMPT }] }], { add_generation_prompt: true });
      const inputs = await processor(prompt, picture, { add_special_tokens: false });
      const output = await net.generate({ ...inputs, max_new_tokens: MAX_NEW_TOKENS, do_sample: false });
      // part of a page must not stand for the whole of it
      if (output.dims.at(-1) - inputs.input_ids.dims.at(-1) >= MAX_NEW_TOKENS) throw new Error("The page is longer than the model could write, or it began repeating itself.");
      const words = processor.batch_decode(output.slice(null, [inputs.input_ids.dims.at(-1), null]), { skip_special_tokens: true });
      reply({ type: "done", result: words[0] ?? "" });
    } catch (error) {
      reply({ type: "error", message: error && error.message ? error.message : String(error) });
    }
  });
};
