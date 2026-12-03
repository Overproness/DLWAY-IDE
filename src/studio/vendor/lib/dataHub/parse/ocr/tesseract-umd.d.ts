// The prebuilt browser bundle of tesseract.js (see tesseractEngine.ts for why it is imported instead
// of the package entry). It exports the same API as the package, as its default.
declare module "tesseract.js/dist/tesseract.min.js" {
  import type Tesseract from "tesseract.js";
  const api: typeof Tesseract;
  export default api;
}
