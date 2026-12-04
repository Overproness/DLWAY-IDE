// The places Python can run, as the Studio names them: the person's own device (Pyodide in the tab),
// or a Jupyter server they connect (Kaggle, Colab, their own). One list, so the header menu, the
// connection dialog and Settings say the same thing.

import type { RemoteRuntimeProvider } from "./jupyter/types";

/** Python on the person's own device: Pyodide, in this tab. The default, with nothing to set up. */
export const OWN_COMPUTE_LABEL = "Your own compute";
export const OWN_COMPUTE_BLURB = "This device, right in this tab. Nothing to set up.";

export interface RemoteComputeOption {
  provider: RemoteRuntimeProvider;
  name: string;
  /** One line under the name in the "Run Python on" menu. */
  blurb: string;
}

export const REMOTE_COMPUTE_OPTIONS: readonly RemoteComputeOption[] = [
  { provider: "kaggle", name: "Kaggle", blurb: "Free notebook GPUs. Paste its Jupyter Server URL." },
  { provider: "colab", name: "Colab", blurb: "A Colab local runtime. Hosted Colab can't connect yet." },
  { provider: "jupyter", name: "Jupyter server", blurb: "Your GPU machine, a lab server or a cloud VM." },
];

export function remoteComputeName(provider: RemoteRuntimeProvider): string {
  return REMOTE_COMPUTE_OPTIONS.find((option) => option.provider === provider)?.name ?? "Jupyter server";
}
