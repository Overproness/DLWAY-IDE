// What the Studio hands the sandboxed preview frame (public/deploy-runtime/preview-frame.js): the page it is, how it is framed and how a bundle goes in. The preview, and the model that
// is run in a frame of its own to be checked (onnx/remote.ts), both use this.

import type { AnyBundle } from "./hub/bundle";

export const FRAME_CHANNEL = "dlway-preview";
export const FRAME_SRC = "/deploy-runtime/preview.html";
/** The frame may not open a connection to the Studio, and no policy lets it read its storage: a bundle goes in as messages, text as text and everything else as bytes. */
export const FRAME_SANDBOX = "allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox";

const TEXT_TYPES = /^(application\/json|text\/)/;

/** A bundle's files as the frame takes them: path → text, or the bytes of a binary file. */
export function filesOf(bundle: Pick<AnyBundle, "files">): Record<string, string | ArrayBuffer> {
  const out: Record<string, string | ArrayBuffer> = {};
  for (const file of bundle.files) out[file.path] = TEXT_TYPES.test(file.contentType) ? new TextDecoder().decode(file.bytes) : (file.bytes.slice().buffer as ArrayBuffer);
  return out;
}
