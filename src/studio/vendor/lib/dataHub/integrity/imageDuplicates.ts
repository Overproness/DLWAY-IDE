// Pictures in more than one part (M8, S2 for images): the same bytes (one media_ref), or pictures that look the same (a 64-bit difference hash within 4 bits: resized, recompressed or
// slightly brightened copies). The hash is the dHash of the picture drawn 9 pixels wide and 8 high in grey, and is kept by the picture's content hash, so a second scan decodes nothing.

import { get, put } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { resolveMediaRef } from "@/lib/dataHub/mediaStore";
import { plural, share } from "./stats";
import type { IntegrityFinding, IntegrityReport, Part } from "./types";
import { pointsFor, scoreOf } from "./score";

export const NEAR_BITS = 4;
export const IMAGE_LIMIT = 100_000;
const BANDS: [number, number][] = [[0, 13], [13, 13], [26, 13], [39, 13], [52, 12]];

/** The difference hash of a 9 × 8 grey picture (row by row): one bit per pair of neighbours, set when the left one is brighter. */
export function dHash(gray: ArrayLike<number>): bigint {
  let hash = BigInt(0);
  let bit = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (gray[y * 9 + x] > gray[y * 9 + x + 1]) hash |= BigInt(1) << BigInt(bit);
      bit++;
    }
  }
  return hash;
}

export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b;
  let bits = 0;
  while (x) {
    x &= x - BigInt(1);
    bits++;
  }
  return bits;
}

/**
 * Pairs (a training picture, a held-out picture) whose hashes differ by at most `threshold` bits. Two hashes that close share at least one of five bands of bits whole, so only pictures with
 * a band in common are compared. One training picture is named for each held-out one.
 */
export function nearPairs(hashes: readonly (bigint | null)[], parts: readonly (Part | null)[], threshold = NEAR_BITS): [number, number][] {
  const buckets = BANDS.map(() => new Map<bigint, number[]>());
  const band = (hash: bigint, [from, width]: [number, number]) => (hash >> BigInt(from)) & ((BigInt(1) << BigInt(width)) - BigInt(1));
  hashes.forEach((hash, row) => {
    if (hash === null || parts[row] !== "train") return;
    BANDS.forEach((b, i) => {
      const key = band(hash, b);
      const list = buckets[i].get(key);
      if (list) list.push(row);
      else buckets[i].set(key, [row]);
    });
  });
  const out: [number, number][] = [];
  hashes.forEach((hash, row) => {
    if (hash === null || (parts[row] !== "validation" && parts[row] !== "test")) return;
    for (let i = 0; i < BANDS.length; i++) {
      const match = buckets[i].get(band(hash, BANDS[i]))?.find((other) => hamming(hashes[other]!, hash) <= threshold);
      if (match !== undefined) {
        out.push([match, row]);
        return;
      }
    }
  });
  return out;
}

/** A picture drawn 9 × 8 in grey. */
export type Grey = (ref: string) => Promise<Uint8Array | null>;

export const browserGrey: Grey = async (ref) => {
  const blob = await resolveMediaRef(ref);
  if (!blob) return null;
  const bitmap = await createImageBitmap(blob, { resizeWidth: 9, resizeHeight: 8, resizeQuality: "high" });
  try {
    const canvas = new OffscreenCanvas(9, 8);
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(bitmap, 0, 0, 9, 8);
    const { data } = context.getImageData(0, 0, 9, 8);
    return Uint8Array.from({ length: 72 }, (_, i) => Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]));
  } finally {
    bitmap.close();
  }
};

async function hashOf(ref: string, grey: Grey): Promise<bigint | null> {
  const key = `dhash:${ref}`;
  const db = await openStudioDb();
  const kept = await get<{ value: string }>(db, "kv", key).catch(() => undefined);
  if (kept?.value) return BigInt(kept.value);
  const pixels = await grey(ref).catch(() => null);
  if (!pixels) return null;
  const hash = dHash(pixels);
  await put(db, "kv", { key, value: hash.toString() }).catch(() => {});
  return hash;
}

export interface ImageCheck {
  report: IntegrityReport;
}

/**
 * The report with the pictures' copies between parts added: exact (one stored picture in two parts) and near. `parts` is each row's part, as the scan resolved it.
 */
export async function addImageDuplicates(
  report: IntegrityReport,
  refs: readonly (string | null)[],
  parts: readonly (Part | null)[],
  options: { grey?: Grey; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<IntegrityReport> {
  const grey = options.grey ?? browserGrey;
  const used = refs.slice(0, IMAGE_LIMIT);
  const distinct = [...new Set(used.filter((r): r is string => !!r))];
  const hashes = new Map<string, bigint | null>();
  for (let i = 0; i < distinct.length; i++) {
    options.signal?.throwIfAborted();
    hashes.set(distinct[i], await hashOf(distinct[i], grey));
    if (i % 50 === 0) options.onProgress?.(i, distinct.length);
  }
  const rowHashes = used.map((ref) => (ref ? (hashes.get(ref) ?? null) : null));

  // The same stored picture on both sides.
  const trainRefs = new Map<string, number>();
  used.forEach((ref, row) => ref && parts[row] === "train" && !trainRefs.has(ref) && trainRefs.set(ref, row));
  const exact: [number, number][] = [];
  used.forEach((ref, row) => {
    if (ref && (parts[row] === "validation" || parts[row] === "test") && trainRefs.has(ref)) exact.push([trainRefs.get(ref)!, row]);
  });
  const exactRows = new Set(exact.map(([, row]) => row));
  const near = nearPairs(rowHashes, parts).filter(([, row]) => !exactRows.has(row));

  const held = parts.filter((p) => p === "validation" || p === "test").length;
  const finding = (id: string, pairs: [number, number][], title: string, why: string): IntegrityFinding => {
    const affected = pairs.length;
    const base = {
      id,
      check: "S2" as const,
      category: "split" as const,
      severity: (affected >= 10 || share(affected, held) >= 0.01 ? "blocking" : "warning") as IntegrityFinding["severity"],
      title,
      why,
      measure: { affectedRows: affected, share: share(affected, held) },
      evidence: { rows: pairs.map(([, row]) => row).slice(0, 50), pairs: pairs.slice(0, 50), limit: 50 },
      fixes: [{ kind: "review" as const, label: "Look at the rows" }],
    };
    return { ...base, points: pointsFor(base) };
  };
  const added: IntegrityFinding[] = [
    ...(exact.length ? [finding("S2:images-same", exact, `${plural(exact.length, "held-out picture")} ${exact.length === 1 ? "is" : "are"} also in training`, "A model scored on pictures it was trained on looks better than it is.")] : []),
    ...(near.length ? [finding("S2:images-near", near, `${plural(near.length, "held-out picture")} ${near.length === 1 ? "looks" : "look"} the same as a training picture`, "Resized, recompressed or slightly changed copies of training pictures make the held-out score look better than the model is on new pictures.")] : []),
  ];
  const order = { blocking: 0, warning: 1, info: 2 } as const;
  const findings = [...report.findings.filter((f) => !f.id.startsWith("S2:images")), ...added].sort((a, b) => order[a.severity] - order[b.severity] || b.points - a.points);
  const unread = distinct.filter((ref) => hashes.get(ref) === null).length;
  return {
    ...report,
    ...scoreOf(findings),
    findings,
    checked: [...new Set([...report.checked, "S2" as const])],
    notes: [
      ...report.notes.filter((n) => n.check !== "S2"),
      { check: "S2", note: `Pictures were compared by their content and by a difference hash (within ${NEAR_BITS} of 64 bits).${unread ? ` ${plural(unread, "picture")} could not be read.` : ""}${refs.length > IMAGE_LIMIT ? ` Only the first ${IMAGE_LIMIT.toLocaleString("en-US")} rows were compared.` : ""}` },
    ],
  };
}
