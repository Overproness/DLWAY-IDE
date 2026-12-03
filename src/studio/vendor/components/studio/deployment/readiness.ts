"use client";

// How each model on the start screen stands, worked out from its saved record: what it takes and gives in a few words, and whether it can be
// deployed as it is. Reading a model costs a look at its weights, so it is done one model at a time, in the background, and remembered.

import { useEffect, useState } from "react";
import { readSavedModel } from "@/lib/ml/readSavedModel";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { resolveSignature } from "@/lib/deploy/signature/resolve";
import type { ModelSignature } from "@/lib/deploy/signature/types";
import type { Readiness } from "./useDeployment";

export interface Glance extends Readiness {
  /** "Table → yes / no". */
  summary: string;
}

const cache = new Map<string, Glance>();
const keyOf = (entry: ModelRegistryEntry) => `${entry.path}|${entry.savedAt}`;

const INPUT_WORD: Record<ModelSignature["input"]["kind"], string> = { tabular: "Table", image: "Picture", text: "Text", encoded: "Text or picture", audio: "Audio", tensor: "Input unknown" };

export function summaryOf(signature: ModelSignature): string {
  const input = signature.input.kind === "encoded" ? (signature.input.source === "text" ? "Text" : "Picture") : INPUT_WORD[signature.input.kind];
  const [first] = signature.outputs;
  const output =
    signature.outputs.length > 1
      ? `${signature.outputs.length} outputs`
      : first?.kind === "binary"
        ? first.labels.join(" / ")
        : first?.kind === "classes"
          ? `${first.labels.length} classes`
          : first?.kind === "number"
            ? "a number"
            : first
              ? first.kind
              : "unknown";
  return `${input} → ${output}`;
}

export function glanceAt(signatureResult: ReturnType<typeof resolveSignature>): Glance {
  const { signature, findings } = signatureResult;
  const summary = summaryOf(signature);
  const blocking = findings.find((f) => f.severity === "blocking");
  if (blocking) return { state: "blocked", note: blocking.message, summary };
  const warning = findings.find((f) => f.severity === "warning");
  if (warning) return { state: "warning", note: warning.message, summary };
  return { state: "ready", note: "", summary };
}

/** A glance at each model, filling in as the models are read. */
export function useGlances(models: ModelRegistryEntry[]): Map<string, Glance> {
  const [, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const entry of models) {
        if (cancelled) return;
        if (cache.has(keyOf(entry))) continue;
        const artifact = await readSavedModel(entry.path).catch(() => null);
        if (cancelled) return;
        cache.set(keyOf(entry), artifact ? glanceAt(resolveSignature({ artifact })) : { state: "blocked", note: "The model's file could not be read.", summary: "Unknown" });
        setTick((n) => n + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [models]);
  return new Map(models.map((m) => [m.path, cache.get(keyOf(m)) ?? { state: "checking" as const, note: "", summary: "" }]));
}
