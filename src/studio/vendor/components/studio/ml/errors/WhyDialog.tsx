"use client";
// "Why?" from a row the model got wrong, or from a slice where it does badly (M13 → M22). A row gets its SHAP waterfall, about the class the model answered; a slice gets the permutation
// importance measured on its rows alone, which says what the model leans on there. Both use the model's own train rows as the background, as the Explain tab does. A head on a text encoder
// reads one text, so its row is explained word by word instead. A picture model's row is Grad-CAM about the class it answered and, when that was wrong, about the true class beside it.

import { useContext, useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { explainModel, permutationOfModel } from "@/lib/ml/explain/run";
import { describeTextHead, explainTextOfModel } from "@/lib/ml/explain/textHead";
import type { PermutationResult, ShapExplanation } from "@/lib/ml/explain/types";
import type { WordExplanation } from "@/lib/ml/explain/words";
import type { ErrorsDataset } from "@/lib/ml/errors/sources";
import { explainImages, type ExplainedImage } from "@/lib/ml/explain/image/run";
import { browserModelPath, readBrowserModelArtifact } from "@/lib/ml/browserModels";
import { HeatCanvas } from "../explain/ImageExplainPanel";
import { mediaRefOf } from "./MediaThumb";
import { compareSlice, sliceSentence, spread, type SliceFeature } from "@/lib/ml/explain/sliceCompare";
import { ProgressBar } from "../../datahub/ui/hub";
import { PermutationBars, Waterfall } from "../explain/plots";
import { WordsResult } from "../explain/WordsPanel";
import { ErrorsContext } from "./context";

type Row = Record<string, unknown>;

export type WhyRequest = { kind: "row"; title: string; record: Row; positiveClass?: string; actualClass?: string } | { kind: "rows"; title: string; records: Row[] };

type Answer =
  | { kind: "row"; explanation: ShapExplanation }
  | { kind: "rows"; result: PermutationResult; compared: SliceFeature[] | null }
  | { kind: "words"; result: WordExplanation }
  | { kind: "picture"; maps: { about: string; image: ExplainedImage }[] };

export function WhyDialog({ modelAssetId, dataset, request, onClose }: { modelAssetId: string; dataset: ErrorsDataset; request: WhyRequest; onClose: () => void }) {
  const { projectId, explainKind } = useContext(ErrorsContext);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(5);

  useEffect(() => {
    const stop = new AbortController();
    const base = {
      projectId,
      modelAssetId,
      data: dataset,
      preset: "quick" as const,
      groupOneHot: true,
      signal: stop.signal,
      onProgress: (done: number, total: number) => !stop.signal.aborted && total > 0 && setProgress(Math.max(5, (done / total) * 100)),
    };
    const words = async (record: Row, positiveClass?: string): Promise<Answer> => {
      const column = describeTextHead(projectId, modelAssetId).inputColumn;
      const text = column ? record[column] : undefined;
      if (typeof text !== "string" || !text.trim()) throw new Error(`The row has no text in ${column ? `"${column}"` : "the column the head was tuned on"}, so there are no words to leave out.`);
      return { kind: "words", result: await explainTextOfModel({ projectId, modelAssetId, text, positiveClass, signal: stop.signal }) };
    };
    // Grad-CAM about the class answered, and about the true class when the answer was wrong: side by side, what each rested on.
    const picture = async (record: Row, answered?: string, actual?: string): Promise<Answer> => {
      const ref = mediaRefOf(record);
      if (!ref) throw new Error("This row names no picture.");
      const artifact = await readBrowserModelArtifact(projectId, browserModelPath(modelAssetId));
      if (!artifact) throw new Error("The model's stored copy is gone, so it cannot be explained. Train it again.");
      const classes = artifact.classNames ?? [];
      const wanted = [answered, actual && actual !== answered ? actual : undefined].filter((c): c is string => c !== undefined);
      const maps: { about: string; image: ExplainedImage }[] = [];
      for (const name of wanted.length ? wanted : [undefined]) {
        const index = name === undefined ? -1 : classes.indexOf(name);
        const result = await explainImages({ artifact, projectId, refs: [ref], methods: ["gradcam", "saliency"], classIndex: index >= 0 ? index : null, sanity: false, signal: stop.signal });
        const image = result.images[0];
        if (image) maps.push({ about: name ?? classes[image.explained] ?? `class ${image.explained}`, image });
        setProgress(Math.max(5, (maps.length / Math.max(1, wanted.length)) * 100));
      }
      return { kind: "picture", maps };
    };
    // A slice: what the model leans on there (permutation), and how each feature's mean |SHAP| in the slice compares with rows in general. The comparison is left out if SHAP cannot be run.
    const slice = async (records: Row[]): Promise<Answer> => {
      const out = await permutationOfModel({ ...base, records });
      let compared: SliceFeature[] | null = null;
      try {
        const inside = await explainModel({ ...base, records: spread(records, 60) });
        const overall = await explainModel(base);
        compared = compareSlice(inside.explanation, overall.explanation);
      } catch (error) {
        if (stop.signal.aborted) throw error;
      }
      return { kind: "rows", result: out.result, compared };
    };
    const work: Promise<Answer> =
      request.kind === "rows"
        ? slice(request.records)
        : explainKind === "text"
          ? words(request.record, request.positiveClass)
          : explainKind === "image"
            ? picture(request.record, request.positiveClass, request.actualClass)
          : explainModel({ ...base, records: [request.record], positiveClass: request.positiveClass }).then((out) => ({ kind: "row", explanation: out.explanation }));
    work.then(
      (out) => !stop.signal.aborted && setAnswer(out),
      (failed) => !stop.signal.aborted && setError(failed instanceof Error ? failed.message : "The explanation failed."),
    );
    return () => stop.abort();
    // The dialog is made anew for each request, so the work runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-[13.5px]">Why: {request.title}</DialogTitle>
          <DialogDescription className="text-[11.5px]">
            {request.kind === "row"
              ? explainKind === "text"
                ? `Each word of the row's text left out in turn: how far the chance of ${request.positiveClass ?? "the answer"} moves.`
                : explainKind === "image"
                  ? "Where in the picture the answer was found: for the class it answered, and for the true class when it was wrong."
                  : `How far each feature moved the model's answer for this row from the average answer${request.positiveClass ? `, about the chance of ${request.positiveClass}` : ""}.`
              : `How much the model's score on these ${request.records.length.toLocaleString()} rows falls when one feature is shuffled among them: what it leans on here.`}
          </DialogDescription>
        </DialogHeader>
        {!answer && !error && (
          <div className="space-y-1" aria-live="polite">
            <ProgressBar pct={progress} />
            <p className="text-[11px] text-muted-foreground">Working it out…</p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-[12px] text-hub-danger">
            {error}
          </p>
        )}
        {answer?.kind === "row" && <Waterfall explanation={answer.explanation} rowIndex={0} />}
        {answer?.kind === "rows" && <PermutationBars result={answer.result} />}
        {answer?.kind === "rows" && answer.compared && answer.compared.length > 0 && (
          <div className="space-y-1.5 text-[12px]">
            {sliceSentence(answer.compared) && <p className="font-medium text-foreground">{sliceSentence(answer.compared)}</p>}
            <table className="w-full text-[11.5px]">
              <thead className="text-left text-[10.5px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-1">Feature</th>
                  <th className="text-right">Mean |SHAP| in the slice</th>
                  <th className="text-right">Overall</th>
                </tr>
              </thead>
              <tbody>
                {answer.compared.slice(0, 8).map((f) => (
                  <tr key={f.feature} className="border-t border-border/50">
                    <td className="py-0.5">{f.feature}</td>
                    <td className="text-right font-mono tabular-nums">{Number(f.slice.toPrecision(3))}</td>
                    <td className="text-right font-mono tabular-nums">{Number(f.overall.toPrecision(3))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {answer?.kind === "words" && <WordsResult result={answer.result} />}
        {answer?.kind === "picture" && (
          <div className="flex flex-wrap gap-5">
            {answer.maps.map(({ about, image }) => {
              const cam = image.maps.gradcam && "map" in image.maps.gradcam ? image.maps.gradcam.map : null;
              const map = cam ?? image.maps.saliency?.map ?? null;
              return (
                <figure key={about} className="space-y-1.5 text-[11.5px]">
                  <HeatCanvas pixels={image.pixels} map={map} view="overlay" label={`Where the model looked for ${about}`} />
                  <figcaption>
                    <span className="font-medium text-foreground">{about}</span> <span className="text-muted-foreground">{((image.chances[image.explained] ?? 0) * 100).toFixed(0)}% · {cam ? "Grad-CAM" : "gradient saliency (no convolution for Grad-CAM)"}</span>
                  </figcaption>
                </figure>
              );
            })}
          </div>
        )}
        {answer && <p className="text-[11px] text-muted-foreground">An estimate of what the model does, not of why the rows are as they are.</p>}
      </DialogContent>
    </Dialog>
  );
}
