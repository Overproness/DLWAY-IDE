// The settings a step can have apart from what it does itself: steps it waits for ("Run after"), what happens when it fails, a breakpoint, a note. Kept together so the places that copy a step — the editor, the saved
// file, export and import, the comparison of two versions — all carry the same four.
import { z } from "zod";
import type { PipelineNode } from "./types";

type Extras = Pick<PipelineNode, "runAfter" | "onFailure" | "breakpoint" | "comment">;

export const NOTE_MAX = 500;

export const nodeExtrasSchema = {
  runAfter: z.array(z.string().min(1).max(80)).max(30).optional(),
  onFailure: z
    .object({
      action: z.literal("continue"),
      fallback: z.object({ datasetId: z.string().min(1).max(200), port: z.string().max(80).optional() }).optional(),
      messageVariable: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/).optional(),
    })
    .optional(),
  breakpoint: z
    .object({
      when: z.enum(["always", "rowsBelow", "rowsAbove", "expression"]),
      port: z.string().max(80).optional(),
      rows: z.number().int().min(0).optional(),
      expression: z.string().max(300).optional(),
    })
    .optional(),
  comment: z.string().max(NOTE_MAX).optional(),
};

/** Only the extras a step really has, ready to spread into a copy of it. */
export function extrasOf(node: Partial<Extras> | undefined): Partial<Extras> {
  if (!node) return {};
  return {
    ...(node.runAfter && node.runAfter.length > 0 ? { runAfter: node.runAfter } : {}),
    ...(node.onFailure ? { onFailure: node.onFailure } : {}),
    ...(node.breakpoint ? { breakpoint: node.breakpoint } : {}),
    ...(node.comment && node.comment.trim() !== "" ? { comment: node.comment } : {}),
  };
}
