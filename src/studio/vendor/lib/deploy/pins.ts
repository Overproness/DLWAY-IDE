// The libraries a deployment's page loads from a CDN, pinned. Every page the app builds takes them from here, so a version
// is changed in one place; __tests__/lib/ml/exportedPages.test.ts checks them against the installed packages (the
// hash against the installed file, the versions against what the Studio itself runs).

/** The TF.js build a page loads. The hash is of that exact file (the same bytes as the installed @tensorflow/tfjs
 *  dist/tf.min.js), so a changed or tampered file is refused by the browser. Change the version and the hash together. */
export const TFJS_VERSION = "4.22.0";
export const TFJS_URL = `https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@${TFJS_VERSION}/dist/tf.min.js`;
export const TFJS_INTEGRITY = "sha384-vE8hbVJ4lezako5rlvE7bY0BVzWlFhZncPlckrqNwcUQpVtgbENTgZ8TBbnPjZre";

/** The transformers.js a page imports for a Hugging Face model or an encoder. Pinned, so a new major version cannot break an exported
 *  page. A module import cannot carry an integrity hash, which is why this one has none. */
export const TRANSFORMERS_VERSION = "4.2.0";
export const TRANSFORMERS_URL = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}`;

/** The ONNX Runtime Web a page loads for a model that was exported to ONNX: the WebAssembly-only build (about 50 KB, with its engine, a 13 MB file, fetched beside it from the same folder).
 *  This is the build transformers.js 4.2.0 itself runs, which the Hugging Face pages already use in the browser. The hash is of the exact file (the same bytes as the installed onnxruntime-web
 *  dist/ort.wasm.min.js); the engine files are fetched by the library itself and cannot carry one. Change the version and the hash together. */
export const ORT_VERSION = "1.26.0-dev.20260416-b7804b056c";
export const ORT_BASE_URL = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
export const ORT_URL = `${ORT_BASE_URL}ort.wasm.min.js`;
export const ORT_INTEGRITY = "sha384-vcmuHpLg/7cMNc2xLbKJNiop7RMdBLCNwpzYYoSUH7uPzww0XCamVUond2+HCzhc";
/** The engine's two files, beside the script: the loader and the WebAssembly. */
export const ORT_ENGINE_FILES = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"] as const;

/** ONNX Runtime Web's WebGPU build, which a page loads only when its deployment asked for WebGPU and the visitor's browser has it (module plan M11 §4.4); everywhere else the page keeps the
 *  WebAssembly build above. Its engine (ort-wasm-simd-threaded.asyncify.mjs and .wasm, 23.6 MB) is fetched beside it. The hash is of the installed dist/ort.webgpu.min.js. */
export const ORT_WEBGPU_URL = `${ORT_BASE_URL}ort.webgpu.min.js`;
export const ORT_WEBGPU_INTEGRITY = "sha384-la1CEm8Rj8QNlGXdBmO45m4XbFJhFIeTto+G5rjvbN5ozJLeSjm5nther/z0y6yQ";
export const ORT_WEBGPU_ENGINE_FILES = ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"] as const;

/** TF.js's WebGPU back end, which a page loads beside TF.js on the same terms. The Studio does not install it: the hash is of dist/tf-backend-webgpu.min.js in the npm package
 *  @tensorflow/tfjs-backend-webgpu at TF.js's version (the same bytes jsDelivr serves; __tests__/live/webgpuPins.live.test.ts fetches it again and checks). */
export const TFJS_WEBGPU_URL = `https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-webgpu@${TFJS_VERSION}/dist/tf-backend-webgpu.min.js`;
export const TFJS_WEBGPU_INTEGRITY = "sha384-0cz8Hmjyhn7MyeyzI7MSTOuEdxiSNiwpDDPakM6XjdtC/Fb5/qRxkmLrTJROQqjQ";
