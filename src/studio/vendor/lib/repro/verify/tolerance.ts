// How close a run done again has to come to count as the same run (M4, §5.4). It depends on where each ran: the same CPU gives the same numbers to the last bit; a GPU does its sums in
// an order that depends on the device and the driver, so the same GPU gives numbers that agree to about the sixth digit, another GPU to about the second, and another backend a little less.
//
// The numbers are set from what was measured (the plan's Phase 5; docs/measurements/m4-backend-spread-*.json, scripts/backend-spread.mjs): five model families (a dense network, a small CNN,
// a residual block with batch-norm, an LSTM, an autoencoder) trained from the same seed on the same rows on CPU, WebAssembly, WebGL and WebGPU, on an RTX 3050 and on the laptop's Intel UHD
// graphics, each twice. What it found, and what each tolerance is set to (about twice the worst difference seen, so a repeat that is in the spread passes and one outside it is looked at):
//   same backend, same device, run twice   identical, every metric and every epoch (20 of 20 comparisons)                          -> "same-gpu" stays tight
//   same backend, another GPU              loss up to 5.3e-3 (an LSTM on WebGL; a loss that is itself 5e-3 is 99% off in share), accuracy up to 8.3e-4,
//                                          every held-out answer the same                                                          -> loss within 0.01 absolute or 2%
//   another backend                        WebGPU and WebAssembly agree with the CPU to 1e-5; WebGL is the odd one: loss up to 9.3e-3, accuracy up to 1.7e-3,
//                                          and 97.5% agreement on one network's held-out rows                                      -> loss within 0.02 absolute or 4%, agreement 96%
// The sample is small (one laptop, five small models, six epochs), so these hold for that and are a floor for others; the person can widen or tighten them in the dialog, and the tolerance a
// verdict used is written into it. A loss near zero is why there is an absolute figure: a share of a loss of 0.001 is not a meaningful distance.

import type { Capsule } from "../capsule/schema";

export type ToleranceName = "exact" | "same-gpu" | "different-gpu" | "different-backend" | "similar-only";

export interface Tolerance {
  name: ToleranceName;
  /** The most an accuracy-type metric may differ by. */
  accuracyAbs: number;
  /** The most a loss may differ by, absolutely. */
  lossAbs: number;
  /** ...or as a share of the original's. A loss within either is within tolerance. */
  lossRel: number;
  /** The least share of held-out rows two runs must give the same answer for. */
  agreement: number;
  /** What to expect, in words. */
  expectation: string;
}

export const TOLERANCES: Record<ToleranceName, Tolerance> = {
  exact: { name: "exact", accuracyAbs: 0, lossAbs: 0, lossRel: 0, agreement: 1, expectation: "Identical: the same weights, to the last bit." },
  "same-gpu": { name: "same-gpu", accuracyAbs: 1e-4, lossAbs: 1e-4, lossRel: 0, agreement: 0.999, expectation: "Identical, or the same to about the sixth digit: the same GPU and the same TensorFlow.js. Measured identical on one laptop." },
  "different-gpu": { name: "different-gpu", accuracyAbs: 0.01, lossAbs: 0.01, lossRel: 0.02, agreement: 0.98, expectation: "Within tolerance: accuracy within 0.01 and loss within 0.01 or 2%, since another GPU adds up in another order. Measured: accuracy within 0.001, loss within 0.006." },
  "different-backend": { name: "different-backend", accuracyAbs: 0.02, lossAbs: 0.02, lossRel: 0.04, agreement: 0.96, expectation: "Within a wider tolerance: another backend does its arithmetic another way (WebGL most of all). Measured: accuracy within 0.002, loss within 0.01, 97.5% of answers the same at worst." },
  "similar-only": { name: "similar-only", accuracyAbs: 0.02, lossAbs: 0, lossRel: 0.04, agreement: 0.96, expectation: "Similar only: the original run did not record what it needs for an exact repeat, so this can say only whether a new run comes out near it." },
};

type Environment = Capsule["environment"];

/** What differs between where two runs ran. Each entry names the fact, and what it was in each. */
export interface EnvironmentDifference {
  field: "dlway" | "tfjs" | "backend" | "gpu" | "browser" | "flags" | "python" | "packages" | "device";
  was: string;
  now: string;
}

const name = (value: string | null | undefined) => value ?? "not recorded";
const packagesOf = (env: Environment) => Object.entries(env.python?.packages ?? {}).map(([key, value]) => `${key} ${String(value)}`).sort().join(", ");
const gpuName = (env: Environment) => (env.gpu ? [env.gpu.description, env.gpu.architecture, env.gpu.vendor].filter(Boolean)[0] ?? null : null);

export function diffEnvironment(was: Environment, now: Environment): EnvironmentDifference[] {
  const out: EnvironmentDifference[] = [];
  if (was.dlway.version !== now.dlway.version || (was.dlway.commit && now.dlway.commit && was.dlway.commit !== now.dlway.commit)) out.push({ field: "dlway", was: `${was.dlway.version}${was.dlway.commit ? ` (${was.dlway.commit})` : ""}`, now: `${now.dlway.version}${now.dlway.commit ? ` (${now.dlway.commit})` : ""}` });
  if (was.tfjs?.version !== now.tfjs?.version) out.push({ field: "tfjs", was: name(was.tfjs?.version), now: name(now.tfjs?.version) });
  if (was.tfjs?.backend !== now.tfjs?.backend) out.push({ field: "backend", was: name(was.tfjs?.backend), now: name(now.tfjs?.backend) });
  if (gpuName(was) !== gpuName(now)) out.push({ field: "gpu", was: name(gpuName(was)), now: name(gpuName(now)) });
  if ((was.browser?.brands ?? null) !== (now.browser?.brands ?? null)) out.push({ field: "browser", was: name(was.browser?.brands), now: name(now.browser?.brands) });
  const flagKeys = new Set([...Object.keys(was.tfjs?.flags ?? {}), ...Object.keys(now.tfjs?.flags ?? {})]);
  const flagsDiffer = [...flagKeys].filter((key) => JSON.stringify(was.tfjs?.flags?.[key]) !== JSON.stringify(now.tfjs?.flags?.[key]));
  if (flagsDiffer.length > 0) out.push({ field: "flags", was: flagsDiffer.map((key) => `${key}=${JSON.stringify(was.tfjs?.flags?.[key] ?? null)}`).join(", "), now: flagsDiffer.map((key) => `${key}=${JSON.stringify(now.tfjs?.flags?.[key] ?? null)}`).join(", ") });
  const wasPython = was.python;
  const nowPython = now.python;
  if (wasPython || nowPython) {
    if ((wasPython?.version ?? null) !== (nowPython?.version ?? null)) out.push({ field: "python", was: name(wasPython?.version), now: name(nowPython?.version) });
    if (packagesOf(was) !== packagesOf(now)) out.push({ field: "packages", was: packagesOf(was) || "not recorded", now: packagesOf(now) || "not recorded" });
    if ((wasPython?.device ?? null) !== (nowPython?.device ?? null)) out.push({ field: "device", was: name(wasPython?.device), now: name(nowPython?.device) });
  }
  return out;
}

/** What the original run recorded of itself, as far as a repeat needs. */
export interface OriginalFacts {
  capsuleVersion: 0 | 1;
  seeded: boolean;
  /** The script of the original is the script that will run (a verification runs the stored one; a run with none runs today's). */
  sameCode: boolean;
}

/** The tolerance for a run done again in these two places. */
export function selectTolerance(original: Environment, repeated: Environment, facts: OriginalFacts): Tolerance {
  if (facts.capsuleVersion === 0 || !facts.seeded || !facts.sameCode) return TOLERANCES["similar-only"];
  // A Python run: the device and the libraries decide, since there is no TensorFlow.js backend to compare.
  if (original.runtime === "native" || repeated.runtime === "native") {
    if (original.runtime !== repeated.runtime || (original.python?.device ?? null) !== (repeated.python?.device ?? null)) return TOLERANCES["different-backend"];
    if (!packagesOf(original) || packagesOf(original) !== packagesOf(repeated)) return TOLERANCES["different-gpu"];
    if ((original.python?.device ?? "cpu") === "cpu") return TOLERANCES.exact;
    return gpuName(original) && gpuName(original) === gpuName(repeated) ? TOLERANCES["same-gpu"] : TOLERANCES["different-gpu"];
  }
  const was = original.tfjs?.backend ?? null;
  const now = repeated.tfjs?.backend ?? null;
  if (!was || !now || was !== now) return TOLERANCES["different-backend"];
  const sameTfjs = (original.tfjs?.version ?? null) === (repeated.tfjs?.version ?? null) && original.tfjs?.version != null;
  if (!sameTfjs) return TOLERANCES["different-gpu"];
  if (was === "cpu" || was === "wasm") return TOLERANCES.exact;
  const a = gpuName(original);
  const b = gpuName(repeated);
  return a && b && a === b ? TOLERANCES["same-gpu"] : TOLERANCES["different-gpu"];
}
