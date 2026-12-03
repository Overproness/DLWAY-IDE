// What a look at the kernel (KernelApi.preflight) says that a person should know before a run is sent there. Pure, so it is tested without one.

import type { KernelPreflight } from "./api";

/** What a look at the kernel says that a person should know before sending a run there. */
export function preflightWarnings(info: KernelPreflight): string[] {
  const warnings: string[] = [];
  if (!info.gpu) warnings.push("This kernel has no GPU, so a run will be slow. A small model on a few hundred rows is still fine to try.");
  const torch = info.packages.torch;
  if (info.gpu && torch && /\+cpu\b/.test(torch)) warnings.push(`PyTorch on this kernel is a CPU-only build (torch ${torch}), so its GPU (${info.gpu}) will not be used and the run will be slow. Install a CUDA build of PyTorch there to use it.`);
  if (info.internet === false) warnings.push("The kernel cannot reach huggingface.co, so it cannot download the model. On Kaggle, turn Internet on in the notebook's settings.");
  if (info.freeDiskGB !== null && info.freeDiskGB < 2) warnings.push(`Only ${info.freeDiskGB} GB of disk is free on the kernel.`);
  return warnings;
}
