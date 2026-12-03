"use client";
// Explaining a model that reads pictures (module plan M22): for a few pictures of the open dataset, where the model looked when it gave its answer. Three methods (gradient saliency, integrated
// gradients, Grad-CAM) are drawn over each picture, and a check (the model-randomisation check of Adebayo et al.) says whether a method's maps can be believed for this model: a map that does not
// change when the model's weights are thrown away is mostly the picture's own edges, and the panel says so. The work is in the TF.js worker (lib/ml/explain/image/run.ts).

import { useEffect, useMemo, useRef, useState } from "react";
import { getAsset } from "@/lib/project-store";
import { browserModelPath, readBrowserModelArtifact } from "@/lib/ml/browserModels";
import { chooseRows, type ExplainData, type ExplainPart, type ExplainableModel } from "@/lib/ml/explain/run";
import { IMAGE_METHODS, IMAGE_METHOD_LABEL, IMAGE_METHOD_TEXT, explainImages, type ExplainedImage, type ImageMethod, type SanityResult } from "@/lib/ml/explain/image/run";
import { batchesOf, keepBatch, loadBatch, passesFor } from "@/lib/ml/explain/image/store";
import { averagePerClass, disagreement, evaluatedChances } from "@/lib/ml/explain/image/summaries";
import { datasetOfEvaluation, evaluationOfModel } from "@/lib/ml/errors/sources";
import { loadRowPredictions } from "@/lib/ml/errors/store";
import { getProjectAssets } from "@/lib/project-store";
import { TfjsRunCancelled } from "@/lib/pipelines/ml/tfjsRun";
import { HubButton, ProgressBar, Segmented } from "../../datahub/ui/hub";

const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";
const PART_TEXT: Record<ExplainPart, string> = { test: "test", val: "validation", train: "train" };
const DETAIL: { value: string; label: string; steps: number }[] = [
  { value: "quick", label: "Quick", steps: 30 },
  { value: "standard", label: "Standard", steps: 50 },
  { value: "thorough", label: "Thorough", steps: 100 },
];
const COUNTS = [4, 6, 8, 12, 24, 48, 100, 200];
/** Pictures drawn at a time: a long batch is shown a page at a time. */
const PAGE = 24;
const SIZE = 132;

type View = "overlay" | "map" | "picture";

/** The picture with the map over it (or either alone), drawn on a canvas at a fixed size. */
export function HeatCanvas({ pixels, map, view, label }: { pixels: number[][][]; map: number[][] | null; view: View; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const height = pixels.length;
    const width = pixels[0]?.length ?? 0;
    if (!height || !width) return;
    context.clearRect(0, 0, SIZE, SIZE);
    const layer = (data: ImageData) => {
      const buffer = document.createElement("canvas");
      buffer.width = width;
      buffer.height = height;
      buffer.getContext("2d")!.putImageData(data, 0, 0);
      return buffer;
    };
    if (view !== "map") {
      const picture = new ImageData(width, height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const px = pixels[y][x];
          const [r, g, b] = px.length >= 3 ? [px[0], px[1], px[2]] : [px[0], px[0], px[0]];
          const at = (y * width + x) * 4;
          picture.data[at] = Math.round(Math.max(0, Math.min(1, r)) * 255);
          picture.data[at + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
          picture.data[at + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
          picture.data[at + 3] = 255;
        }
      context.imageSmoothingEnabled = false;
      context.drawImage(layer(picture), 0, 0, SIZE, SIZE);
    } else {
      context.fillStyle = "#111";
      context.fillRect(0, 0, SIZE, SIZE);
    }
    if (map && view !== "picture") {
      const mh = map.length;
      const mw = map[0]?.length ?? 0;
      const heat = new ImageData(mw, mh);
      for (let y = 0; y < mh; y++)
        for (let x = 0; x < mw; x++) {
          const v = Math.max(0, Math.min(1, map[y][x]));
          const at = (y * mw + x) * 4;
          heat.data[at] = 255;
          heat.data[at + 1] = Math.round(190 * v);
          heat.data[at + 2] = Math.round(30 * (1 - v));
          heat.data[at + 3] = Math.round(255 * Math.pow(v, 0.8) * (view === "map" ? 1 : 0.78));
        }
      context.imageSmoothingEnabled = true;
      context.drawImage(layer(heat), 0, 0, SIZE, SIZE);
    }
  }, [pixels, map, view]);
  return <canvas ref={ref} width={SIZE} height={SIZE} role="img" aria-label={label} className="rounded-md border border-border bg-black" style={{ width: SIZE, height: SIZE }} />;
}

const chance = (value: number) => `${(value * 100).toFixed(value >= 0.995 || value < 0.005 ? 1 : 0)}%`;

export function ImageExplainPanel({ projectId, models, model, onChooseModel, dataset }: { projectId: string; models: ExplainableModel[]; model: ExplainableModel; onChooseModel: (id: string) => void; dataset: (ExplainData & { name?: string }) | null }) {
  const [part, setPart] = useState<ExplainPart>("test");
  const [count, setCount] = useState(6);
  const [methods, setMethods] = useState<ImageMethod[]>(["saliency", "integrated", "gradcam"]);
  const [detail, setDetail] = useState("standard");
  const [classChoice, setClassChoice] = useState<"predicted" | number>("predicted");
  const [view, setView] = useState<View>("overlay");
  const [shown, setShown] = useState<ImageMethod>("saliency");
  const [images, setImages] = useState<ExplainedImage[]>([]);
  const [sanity, setSanity] = useState<SanityResult[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyWrong, setOnlyWrong] = useState(false);
  const [page, setPage] = useState(PAGE);
  const [keptNote, setKeptNote] = useState<string | null>(null);
  const [pace, setPace] = useState<{ started: number; done: number; at: number } | null>(null);
  const [byClass, setByClass] = useState(false);
  // What the evaluation answered for the pictures shown: a map is drawn only where the explainer reads the same model the evaluation did.
  const [evaluated, setEvaluated] = useState<Map<string, number[]>>(() => new Map());
  const refsShown = images.map((image) => image.ref).join("\n");
  useEffect(() => {
    let live = true;
    void (async () => {
      const refs = new Set(refsShown ? refsShown.split("\n") : []);
      let found = new Map<string, number[]>();
      const evaluation = refs.size ? evaluationOfModel(getProjectAssets(projectId), model.id) : null;
      if (evaluation) {
        const [predictions, { dataset: rows }] = await Promise.all([loadRowPredictions(projectId, getAsset(evaluation.id, projectId)?.metadata ?? {}), datasetOfEvaluation(projectId, evaluation.id)]);
        if (predictions && rows) found = evaluatedChances(rows.records as Record<string, unknown>[], predictions, refs);
      }
      if (live) setEvaluated(found);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId, model.id, refsShown]);
  const abort = useRef<AbortController | null>(null);
  const running = progress !== null;
  const hasImages = !!dataset && dataset.headers.includes("media_ref");
  const activeMethod: ImageMethod = methods.includes(shown) ? shown : (methods[0] ?? "saliency");
  useEffect(() => () => abort.current?.abort(), []);
  // The last batch kept with this model is shown again when it is opened.
  useEffect(() => {
    let live = true;
    const latest = batchesOf(projectId, model.id)[0];
    void (latest ? loadBatch(projectId, latest) : Promise.resolve(null)).then((batch) => {
      if (!live) return;
      setImages(batch?.images ?? []);
      setSanity(batch?.sanity ?? []);
      setLabels(batch?.labels ?? {});
      setPage(PAGE);
      setKeptNote(batch ? `Kept from ${new Date(batch.at).toLocaleString()}: ${batch.images.length} picture${batch.images.length === 1 ? "" : "s"} from the ${PART_TEXT[batch.part as ExplainPart] ?? batch.part} rows.` : null);
    });
    return () => {
      live = false;
    };
  }, [projectId, model.id]);

  const toggle = (method: ImageMethod) => setMethods((current) => (current.includes(method) ? current.filter((m) => m !== method) : [...current, method]));

  const start = async () => {
    if (!dataset || !hasImages) return;
    setError(null);
    setImages([]);
    setSanity([]);
    setWaiting(null);
    setKeptNote(null);
    setPage(PAGE);
    const controller = new AbortController();
    abort.current = controller;
    setProgress({ done: 0, total: count });
    try {
      const asset = getAsset(model.id, projectId);
      if (!asset) throw new Error("That model is no longer in this project.");
      const artifact = await readBrowserModelArtifact(projectId, browserModelPath(asset.id));
      if (!artifact) throw new Error("The model's stored copy is gone, so it cannot be explained. Train it again.");
      const chosen = await chooseRows(projectId, asset, dataset, model.targetColumn, false, part);
      const rows = chosen.explain.filter((row) => typeof row.media_ref === "string" && row.media_ref !== "");
      if (rows.length === 0) throw new Error("The open dataset has no pictures in those rows. Choose the dataset the model was trained on.");
      // spread over the rows, so the pictures are not all of the first class
      const step = rows.length / Math.min(count, rows.length);
      const picked = Array.from({ length: Math.min(count, rows.length) }, (_, i) => rows[Math.floor(i * step)]);
      const refs = picked.map((row) => String(row.media_ref));
      const truths = Object.fromEntries(picked.map((row) => [String(row.media_ref), String(row[model.targetColumn] ?? "")]));
      setLabels(truths);
      setProgress({ done: 0, total: refs.length });
      const started = Date.now();
      setPace({ started, done: 0, at: started });
      const result = await explainImages({
        artifact,
        projectId,
        refs,
        methods,
        classIndex: classChoice === "predicted" ? null : classChoice,
        steps: DETAIL.find((d) => d.value === detail)?.steps ?? 50,
        sanity: true,
        signal: controller.signal,
        onWaiting: setWaiting,
        onImage: (image) => {
          setWaiting(null);
          setImages((current) => [...current.filter((c) => c.index !== image.index), image].sort((a, b) => a.index - b.index));
        },
        onSanity: (result) => setSanity((current) => [...current.filter((c) => c.method !== result.method), result]),
        onProgress: (done, total) => {
          setProgress({ done, total });
          const at = Date.now();
          setPace((current) => (current ? { ...current, done, at } : current));
        },
      });
      const kept = await keepBatch(projectId, model.id, { at: Date.now(), part, methods, steps: DETAIL.find((d) => d.value === detail)?.steps ?? 50, classIndex: classChoice === "predicted" ? null : classChoice, images: result.images, sanity: result.sanity, labels: truths });
      setKeptNote(kept ? "Kept with the model: it is shown here again next time (the last three batches are kept)." : null);
    } catch (e) {
      if (!(e instanceof TfjsRunCancelled)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProgress(null);
      setWaiting(null);
      setPace(null);
      abort.current = null;
    }
  };

  const classes = model.classNames;
  const wrong = useMemo(() => images.filter((image) => labels[image.ref] && labels[image.ref] !== (classes[image.predicted] ?? `class ${image.predicted}`)), [images, labels, classes]);
  const listed = onlyWrong ? wrong : images;
  const passes = passesFor(count, methods, DETAIL.find((d) => d.value === detail)?.steps ?? 50);
  const remaining = pace && pace.done > 0 && progress ? Math.round((((pace.at - pace.started) / pace.done) * (progress.total - pace.done)) / 1000) : null;
  const verdicts = useMemo(() => sanity.filter((s) => methods.includes(s.method)), [sanity, methods]);
  const stale = useMemo(() => images.filter((image) => disagreement(image, evaluated.get(image.ref))).length, [images, evaluated]);
  const averages = useMemo(() => (byClass ? averagePerClass(listed.filter((image) => !disagreement(image, evaluated.get(image.ref))), activeMethod) : []), [byClass, listed, activeMethod, evaluated]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2.5">
        <label className={`${labelClass} w-56`}>
          Model
          <select className={selectClass} value={model.id} onChange={(e) => onChooseModel(e.target.value)} aria-label="Model to explain">
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.algorithm}
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} w-36`}>
          Pictures from
          <select className={selectClass} value={part} onChange={(e) => setPart(e.target.value as ExplainPart)} aria-label="Pictures from">
            {(["test", "val", "train"] as const).map((p) => (
              <option key={p} value={p}>
                {PART_TEXT[p]} rows
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} w-24`}>
          How many
          <select className={selectClass} value={count} onChange={(e) => setCount(Number(e.target.value))} aria-label="How many pictures">
            {COUNTS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} w-40`}>
          Explain the class
          <select className={selectClass} value={String(classChoice)} onChange={(e) => setClassChoice(e.target.value === "predicted" ? "predicted" : Number(e.target.value))} aria-label="Class to explain">
            <option value="predicted">the one it answered</option>
            {classes.map((c, i) => (
              <option key={c} value={i}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} w-28`}>
          Detail
          <select className={selectClass} value={detail} onChange={(e) => setDetail(e.target.value)} aria-label="Detail">
            {DETAIL.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        <legend className="mb-1 text-[10.5px] uppercase tracking-wide text-muted-foreground">Methods</legend>
        {IMAGE_METHODS.map((method) => (
          <label key={method} className="flex max-w-[22rem] items-start gap-2" title={IMAGE_METHOD_TEXT[method]}>
            <input type="checkbox" className="mt-0.5" checked={methods.includes(method)} onChange={() => toggle(method)} disabled={running} aria-label={IMAGE_METHOD_LABEL[method]} />
            <span>
              <span className="font-medium text-foreground">{IMAGE_METHOD_LABEL[method]}</span>
              <span className="block text-[11px] leading-snug text-muted-foreground">{IMAGE_METHOD_TEXT[method]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {!dataset && <p className="text-xs text-muted-foreground">Choose a dataset above: its pictures are what the model is explained on.</p>}
      {dataset && !hasImages && <p className="text-xs text-muted-foreground">The open dataset is not a set of pictures (it has no <code>media_ref</code> column). Choose the picture dataset this model was trained on.</p>}

      <div className="flex flex-wrap items-center gap-3">
        <HubButton variant="gradient" onClick={() => void start()} disabled={running || !dataset || !hasImages || methods.length === 0}>
          Show where it looks
        </HubButton>
        {running && (
          <HubButton variant="outline" onClick={() => abort.current?.abort()}>
            Stop
          </HubButton>
        )}
        {running && progress && (
          <div className="flex min-w-[180px] flex-1 items-center gap-2 text-[11px] text-muted-foreground">
            <ProgressBar pct={progress.total ? (progress.done / progress.total) * 100 : 0} className="flex-1" />
            <span className="tabular-nums">
              {progress.done} of {progress.total}
              {remaining !== null && remaining > 0 ? ` · about ${remaining >= 90 ? `${Math.round(remaining / 60)} min` : `${remaining} s`} left` : ""}
            </span>
          </div>
        )}
        {waiting && <span className="text-[11px] text-muted-foreground">{waiting}</span>}
        {!running && methods.length > 0 && (
          <span className="text-[11px] text-muted-foreground">
            {count} pictures take about {passes.toLocaleString()} passes of the model{count >= 48 ? "; the first picture tells how long that is" : ""}.
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {images.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Segmented size="sm" value={activeMethod} onChange={(value) => setShown(value as ImageMethod)} options={methods.map((m) => ({ value: m, label: IMAGE_METHOD_LABEL[m] }))} />
            <Segmented size="sm" value={view} onChange={(value) => setView(value as View)} options={[{ value: "overlay", label: "On the picture" }, { value: "map", label: "Map alone" }, { value: "picture", label: "Picture" }]} />
            {wrong.length > 0 && (
              <label className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={onlyWrong} onChange={(e) => (setOnlyWrong(e.target.checked), setPage(PAGE))} />
                Only the {wrong.length} it got wrong
              </label>
            )}
            {images.length > 1 && (
              <label className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={byClass} onChange={(e) => setByClass(e.target.checked)} />
                Average per class
              </label>
            )}
            {keptNote && <span className="text-[11px] text-muted-foreground">{keptNote}</span>}
          </div>

          {evaluated.size > 0 && (
            <p className={`text-[11px] leading-snug ${stale ? "text-hub-warn" : "text-muted-foreground"}`}>
              {stale ? `${stale} picture${stale === 1 ? "’s answer differs" : "s’ answers differ"} from the model’s evaluation: the model or its pictures have changed since it was evaluated, so no map is drawn for them.` : `The answers agree with the model’s evaluation on the ${evaluated.size} of these pictures it scored.`}
            </p>
          )}

          {byClass && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3" data-testid="image-explanation-averages">
                {averages.map((average) => (
                  <figure key={average.classIndex} className="space-y-1.5 text-[11.5px]">
                    <HeatCanvas pixels={average.pixels} map={average.map} view={view} label={`Mean ${IMAGE_METHOD_LABEL[activeMethod]} map for ${classes[average.classIndex] ?? `class ${average.classIndex}`}`} />
                    <figcaption>
                      <span className="font-medium text-foreground">{classes[average.classIndex] ?? `class ${average.classIndex}`}</span> <span className="text-muted-foreground">mean of {average.pictures}</span>
                    </figcaption>
                  </figure>
                ))}
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">A mean map says something only when the pictures are aligned (the object in the same place and size, as in a set of digits). On photographs it mostly averages out.</p>
            </div>
          )}

          {verdicts.length > 0 && (
            <ul className="space-y-1 text-xs" aria-label="Does the map depend on the model">
              {verdicts.map((v) => (
                <li key={v.method} className={`rounded-md border px-3 py-1.5 ${v.passed ? "border-hub-success/40 bg-hub-success/[0.06]" : "border-hub-warn/50 bg-hub-warn/[0.07]"}`}>
                  <span className="font-medium">{IMAGE_METHOD_LABEL[v.method]}:</span> {v.text} <span className="text-muted-foreground">(on {v.images} picture{v.images === 1 ? "" : "s"})</span>
                </li>
              ))}
            </ul>
          )}

          <div className={`grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 ${byClass ? "hidden" : ""}`} data-testid="image-explanations">
            {listed.slice(0, page).map((image) => {
              const result = image.maps[activeMethod === "integrated" ? "integrated" : activeMethod];
              const differs = disagreement(image, evaluated.get(image.ref));
              const map = !differs && result && "map" in result ? result.map : null;
              const error2 = differs ? `no map: the evaluation said ${chance(differs.evaluated)}, now ${chance(differs.now)}` : result && "error" in result ? result.error : null;
              const answered = classes[image.predicted] ?? `class ${image.predicted}`;
              const truth = labels[image.ref];
              const explainedName = classes[image.explained] ?? `class ${image.explained}`;
              const correct = truth !== undefined && truth !== "" ? truth === answered : null;
              return (
                <figure key={image.index} className="space-y-1.5 text-[11.5px]">
                  <HeatCanvas pixels={image.pixels} map={map} view={view} label={`${IMAGE_METHOD_LABEL[activeMethod]} for picture ${image.index + 1}, about ${explainedName}`} />
                  <figcaption className="space-y-0.5 leading-snug">
                    <div>
                      <span className="font-medium text-foreground">{answered}</span> <span className="tabular-nums text-muted-foreground">{chance(image.chances[image.predicted] ?? 0)}</span>
                      {correct !== null && <span className={correct ? " text-hub-success" : " text-hub-danger"}> · {correct ? "right" : `actually ${truth}`}</span>}
                    </div>
                    {image.explained !== image.predicted && <div className="text-muted-foreground">about “{explainedName}”</div>}
                    {error2 && <div className="text-muted-foreground">{error2}</div>}
                    {activeMethod === "integrated" && image.maps.integrated && (
                      <div className="text-muted-foreground">
                        {image.maps.integrated.completenessError === null ? "the answer did not change from black" : `adds up to ${((1 - Math.min(1, image.maps.integrated.completenessError)) * 100).toFixed(0)}% of the change`} · {image.maps.integrated.steps} steps
                      </div>
                    )}
                    {activeMethod === "gradcam" && result && "layer" in result && <div className="text-muted-foreground">from {result.layer}</div>}
                  </figcaption>
                </figure>
              );
            })}
          </div>
          {!byClass && listed.length > page && (
            <HubButton size="sm" variant="outline" onClick={() => setPage((current) => current + PAGE)}>
              Show {Math.min(PAGE, listed.length - page)} more of {listed.length}
            </HubButton>
          )}
          <p className="text-[11px] leading-snug text-muted-foreground">
            A map shows what the answer of the model is sensitive to, not what is in the picture, and not a cause. The maps are kept in the project, and nothing leaves this browser.
          </p>
        </>
      )}
    </div>
  );
}
