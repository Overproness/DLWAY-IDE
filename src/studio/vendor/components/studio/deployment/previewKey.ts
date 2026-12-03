// What identifies the model and the code that runs it in the preview frame, as opposed to the page drawn around it: when this changes the frame is
// loaded again, and when only the page changes it is redrawn in place. The frame's own state (loaded, tested, measured) belongs to one key.

import { isHubBundle, type AnyBundle } from "@/lib/deploy/hub/bundle";

export function loadKey(bundle: AnyBundle): string {
  const modelFiles = bundle.manifest.files.filter((f) => f.path.startsWith("model/")).map((f) => f.hash);
  // A Hugging Face model's page is loaded again when the model, its settings, the words only that page has or the files it carries change; the rest of the page is redrawn in place.
  if (isHubBundle(bundle)) return JSON.stringify(["hub", bundle.manifest.runtime.version, JSON.stringify(bundle.manifest.hub), JSON.stringify(bundle.manifest.strings), JSON.stringify([bundle.manifest.translation, bundle.manifest.speech, bundle.manifest.download]), modelFiles]);
  return JSON.stringify([bundle.manifest.runtime.version, JSON.stringify(bundle.manifest.signature), modelFiles]);
}
