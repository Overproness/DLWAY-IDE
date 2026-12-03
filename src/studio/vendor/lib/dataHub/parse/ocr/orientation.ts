// A page scanned upside down or sideways reads as nonsense. When a reading is poor, the page is tried turned at a low resolution, and the turn that reads far better is used. This needs no
// other model, and costs nothing on pages that read well.

import type { QuarterTurn } from "./rotation";

/** Below this the engine could hardly read the page, so it may be the wrong way round. */
export const POOR_CONFIDENCE = 55;
/** A turn must read this much better than the page as it is, and well in itself. */
const MARGIN = 20;
const GOOD = 60;
export const ORIENTATION_DPI = 150;

/**
 * The turn (clockwise) that reads the page best, or 0 to leave it. `read` reads the page turned that much, at ORIENTATION_DPI, and says how sure the engine was and how many words it saw.
 */
export async function findTurn(asIs: { confidence: number }, read: (turn: QuarterTurn) => Promise<{ confidence: number; words: number }>): Promise<QuarterTurn> {
  if (asIs.confidence >= POOR_CONFIDENCE) return 0;
  let best: { turn: QuarterTurn; confidence: number } = { turn: 0, confidence: asIs.confidence };
  // upside down first: the most common way a sheet goes through a scanner wrong
  for (const turn of [180, 90, 270] as const) {
    const result = await read(turn);
    if (result.words >= 5 && result.confidence > best.confidence) best = { turn, confidence: result.confidence };
    if (best.confidence >= 85) break;
  }
  return best.turn && best.confidence >= GOOD && best.confidence >= asIs.confidence + MARGIN ? best.turn : 0;
}
