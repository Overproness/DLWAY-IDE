// How a few layer settings are read, in one place, so the code generators, the shape engine and the portable compiler all agree on what a number on the
// canvas means. No imports: this is read by all of them.

type Settings = Record<string, string | number | undefined>;

/** How far a pooling window moves: its Stride when that is 1 or more, otherwise the window's own size (what the browser did before the field was read). */
export function poolStride(settings: Settings): number {
  const stride = Number(settings.stride);
  if (Number.isFinite(stride) && stride >= 1) return Math.floor(stride);
  const kernel = Number(settings.kernel_size);
  return Number.isFinite(kernel) && kernel >= 1 ? Math.floor(kernel) : 2;
}

/** TF.js's momentum is the weight the running average keeps (1 minus the weight a batch gets). The canvas uses PyTorch's reading (0.1 means a batch counts for 10%),
 *  so 0.1 on the canvas is 0.9 here. Unset, it is the canvas default. */
export function tfBatchNormMomentum(value: unknown): number {
  const canvas = value === undefined || value === "" ? 0.1 : Number(value);
  const kept = Number.isFinite(canvas) ? 1 - Math.min(1, Math.max(0, canvas)) : 0.9;
  return Math.round(kept * 1e6) / 1e6;
}
