import type { Scalar } from '../types';

/** Equivalent spellings only. Never fill missing scientific settings or column names. */
export function canonicalReportedValue(path: string, value: Scalar): Scalar {
  if (path === 'classOrder' && Array.isArray(value)) return value.map(label => String(label));
  if (typeof value !== 'string') return value;
  const aliases: Record<string, Record<string, string>> = {
    optimizer: { adam: 'adam', adamw: 'adamw', sgd: 'sgd' },
    normalization: { none: 'none', standard: 'standard', standardization: 'standard', 'z-score': 'standard', zscore: 'standard', per_channel: 'per_channel', 'per-channel': 'per_channel', 'channel-wise': 'per_channel', pixel_mean: 'pixel_mean', 'per-pixel mean': 'pixel_mean', 'per-pixel mean subtraction': 'pixel_mean' },
    loss: { mse: 'mse', 'mean squared error': 'mse', cross_entropy: 'cross_entropy', 'cross-entropy': 'cross_entropy', 'cross entropy': 'cross_entropy' },
  };
  return aliases[path]?.[value.toLowerCase()] ?? value;
}
