// What a visitor downloads for each engine the first time a page runs (the browser keeps it after that). The sizes of the exact files pins.ts names, so the Size & speed
// table can add them to a model's own size; __tests__/deploy/sizeSpeed.test.ts checks them against the installed packages, so a bumped version cannot leave them stale.
// Kept apart from pins.ts because that file is part of the runtime's source hash: changing a number here does not mean rebuilding the runtime.

/** TensorFlow.js: tf.min.js. */
export const TFJS_ENGINE_BYTES = 1_469_843;
/** ONNX Runtime Web, WebAssembly build: ort.wasm.min.js (50,139) + ort-wasm-simd-threaded.mjs (24,180) + ort-wasm-simd-threaded.wasm (12,942,611). */
export const ONNX_WASM_ENGINE_BYTES = 50_139 + 24_180 + 12_942_611;
/** ONNX Runtime Web, WebGPU build, for a page published with WebGPU on a device that has it: ort.webgpu.min.js (67,240) + ort-wasm-simd-threaded.asyncify.mjs (47,389) +
 *  ort-wasm-simd-threaded.asyncify.wasm (23,567,050). (The build fetches the asyncify engine, not the jsep one beside it.) */
export const ONNX_WEBGPU_ENGINE_BYTES = 67_240 + 47_389 + 23_567_050;
/** TF.js's WebGPU back end (tf-backend-webgpu.min.js), which a page published with WebGPU adds to TF.js on a device that has it. Not installed in the Studio; checked by
 *  __tests__/live/webgpuPins.live.test.ts against the file jsDelivr serves. */
export const TFJS_WEBGPU_ENGINE_BYTES = 325_535;
