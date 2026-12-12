"use client";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useDraftInputs } from "./useDraftInputs";
import { NodeInputPicker } from "./NodeInputPicker";
import { nodeInputOptions } from "@/lib/ml/preprocessing/nodeInputs";
import {
  ArrowRight,
  Check,
  Database,
  Eye,
  Loader2,
  Settings2,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SchemaProvider } from "@/components/studio/schema/SchemaContext";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { getTransform } from "@/lib/ml/preprocessing/registry";
import { useCustomSteps } from "@/lib/ml/preprocessing/customSteps/store";
import {
  inputNodeIdsInOrder,
  sourceDatasetIdsFeeding,
} from "@/lib/ml/preprocessing/graph/graphUtils";
import {
  presentationFor,
  configurationSummary,
} from "@/lib/ml/preprocessing/nodePresentation";
import {
  acceptedConfiguration,
  configurationIssues,
} from "@/lib/ml/preprocessing/nodeConfiguration";
import type { StepNodeData } from "@/lib/ml/preprocessing/graph/types";
import type { Transform, PipelineStep } from "@/lib/ml/preprocessing/types";
import { ParamsForm } from "../ParamsForm";
import { BESPOKE_FORMS, BESPOKE_FIELDS } from "./nodeForms/registry";
import { retiredStepNote } from "@/lib/ml/preprocessing/retiredSteps";
import { useInputProfiles, useNodePreview } from "./useNodeInspection";
import { NodeEvidence } from "./NodeEvidence";

interface NodeConfigPanelProps {
  nodeId: string | null;
  onClose: () => void;
  onOpenDataHub?: () => void;
}
export const NodeConfigPanel = memo(function NodeConfigPanel({
  nodeId,
  onClose,
  onOpenDataHub,
}: NodeConfigPanelProps) {
  const node = usePrepFlowStore((s) =>
    s.graph?.nodes.find((n) => n.id === nodeId),
  );
  useCustomSteps((s) => s.revision);
  const transform =
    node?.data.kind === "step"
      ? getTransform(node.data.transformId)
      : undefined;
  if (!nodeId) return null;
  if (!node || node.data.kind !== "step" || !transform)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Settings unavailable</DialogTitle>
            <DialogDescription>
              This step is no longer available. Close this window to return to
              your flow.
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );
  return (
    <NodeEditor
      key={nodeId}
      nodeId={nodeId}
      data={node.data}
      transform={transform}
      onClose={onClose}
      onOpenDataHub={onOpenDataHub}
    />
  );
});
function NodeEditor({
  nodeId,
  data,
  transform,
  onClose,
  onOpenDataHub,
}: {
  nodeId: string;
  data: StepNodeData;
  transform: Transform;
  onClose: () => void;
  onOpenDataHub?: () => void;
}) {
  const [initial] = useState(() => structuredClone(data.params));
  const [returnFocus] = useState(() =>
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>(initial);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const graph = usePrepFlowStore((s) => s.graph);
  const availableDatasets = usePrepFlowStore((s) => s.availableDatasets);
  const configureNode = usePrepFlowStore((s) => s.configureNode);
  const removeNode = usePrepFlowStore((s) => s.removeNode);
  const isNew =
    Object.keys(initial).length === 0 && data.status === "not_configured";
  const [initialInputIds] = useState(() =>
    inputNodeIdsInOrder(usePrepFlowStore.getState().graph?.edges ?? [], nodeId),
  );
  const [inputIds, setInputIds] = useState(initialInputIds);
  const [connectionError, setConnectionError] = useState<string>();
  const results = useDraftInputs(inputIds);
  const inputOptions = useMemo(
    () => nodeInputOptions(graph, nodeId, availableDatasets),
    [graph, nodeId, availableDatasets],
  );
  const inputs = useMemo(
    () =>
      results.flatMap((result) => (result?.status === "ok" ? [result.df] : [])),
    [results],
  );
  const inputsReady =
    inputIds.length >= (transform.multiInput ? 2 : 1) &&
    inputs.length === inputIds.length;
  const feeding = useMemo(
    () =>
      inputIds.flatMap((id) => {
        const dataset = availableDatasets.find(
          (source) => `source-${source.id}` === id,
        );
        return dataset
          ? [dataset.id]
          : graph
            ? sourceDatasetIdsFeeding(graph.nodes, graph.edges, id)
            : [];
      }),
    [graph, inputIds, availableDatasets],
  );
  const incomplete = feeding.some((id) => {
    const source = availableDatasets.find((s) => s.id === id);
    return source?.queryBacked && source.access !== "cursor";
  });
  const profileInputs = useMemo(
    () => (inputsReady && !incomplete ? inputs : []),
    [inputsReady, incomplete, inputs],
  );
  const inspection = useInputProfiles(profileInputs);
  const draftJson = useMemo(() => JSON.stringify(draft), [draft]);
  const initialJson = useMemo(() => JSON.stringify(initial), [initial]);
  const inputJson = JSON.stringify(inputIds);
  const revision = draftJson + inputJson + (graph?.targetColumns?.[0] ?? "");
  const preview = useNodePreview(revision, inputs);
  const presentation = useMemo(() => presentationFor(transform), [transform]);
  const schemaValue = useMemo(
    () => ({
      inputSchema: inspection.profiles[0]?.schema ?? null,
      inputSchemaRight: inspection.profiles[1]?.schema ?? null,
      explicitChoices: true,
    }),
    [inspection.profiles],
  );
  const params = acceptedConfiguration(transform, draft);
  const legacyScopes = new Set(
    Object.keys(transform.paramsSchema.properties).filter(
      (key) =>
        !Array.isArray(initial[key]) || !(initial[key] as unknown[]).length,
    ),
  );
  const issues = configurationIssues(
    transform,
    params,
    inputs[0],
    isNew,
    legacyScopes,
  );
  if (
    inputIds.filter(Boolean).length < (transform.multiInput ? 2 : 1) ||
    inputIds.some((id) => !id)
  )
    issues.unshift({
      field: "_inputs",
      message: transform.multiInput
        ? "Choose both input datasets or steps."
        : "Choose an input dataset or step.",
    });
  const fieldErrors = Object.fromEntries(
    issues
      .filter((issue) => issue.field !== "_form")
      .map((issue) => [issue.field, issue.message]),
  );
  const dirty =
    draftJson !== initialJson || inputJson !== JSON.stringify(initialInputIds);
  const labels = inputIds.map(
    (id, i) =>
      inputOptions
        .find((option) => option.id === id)
        ?.label.replace(/^(Dataset|Step) · /, "") ?? `Input ${i + 1}`,
  );
  const selectedColumns = Object.entries(draft).flatMap(([key, value]) => {
    const schema = transform.paramsSchema.properties[key];
    if (key === "columnStrategies" && value && typeof value === "object")
      return Object.keys(value);
    if (schema?.type === "columns" && typeof value === "string") return [value];
    if (schema?.type === "multiselect" && !schema.enum && Array.isArray(value))
      return value.filter((v): v is string => typeof v === "string");
    return [];
  });
  const discard = useCallback(() => {
    if (isNew) removeNode(nodeId);
    onClose();
  }, [isNew, removeNode, nodeId, onClose]);
  const close = () => (dirty ? setConfirmDiscard(true) : discard());
  const apply = () => {
    setAttempted(true);
    if (issues.length) return;
    const sourceResults = Object.fromEntries(
      inputIds.flatMap((id, i) =>
        id.startsWith("source-") && results[i] ? [[id, results[i]!]] : [],
      ),
    );
    if (!configureNode(nodeId, params, { nodeIds: inputIds, sourceResults })) {
      setConnectionError(
        "The selected inputs are no longer available or would create a loop. Choose the input data again.",
      );
      return;
    }
    onClose();
  };
  const runPreview = () => {
    setAttempted(true);
    if (!inputsReady || incomplete || issues.length) return;
    preview.run({
      type: "preview",
      inputs,
      transformId: transform.id,
      params,
      targetColumn: graph?.targetColumns?.[0],
    });
  };
  const BespokeForm = BESPOKE_FORMS[transform.id];
  const remainingFields = BespokeForm
    ? Object.keys(transform.paramsSchema.properties).filter(
        (key) => !BESPOKE_FIELDS[transform.id]?.includes(key),
      )
    : [];
  const shim: PipelineStep = {
    id: nodeId,
    transformId: transform.id,
    params: draft,
    enabled: data.enabled,
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (returnFocus?.isConnected && returnFocus !== document.body)
            returnFocus.focus();
          else
            document
              .querySelector<HTMLElement>(
                `.react-flow__node[data-id="${CSS.escape(nodeId)}"] button`,
              )
              ?.focus();
        }}
        style={{
          width: "calc(100vw - 2rem)",
          maxWidth: 1280,
          minWidth: 0,
          height: "min(850px, calc(100dvh - 2rem))",
        }}
        className="prep-settings flex h-[min(850px,calc(100dvh-2rem))] w-[calc(100vw-2rem)] max-w-[1280px] flex-col gap-0 overflow-hidden rounded-xl border-studio-border bg-studio-panel p-0 shadow-2xl sm:max-w-[1280px]"
        onPointerDownOutside={(event) => {
          event.preventDefault();
          close();
        }}
        onEscapeKeyDown={(event) => {
          if (dirty) {
            event.preventDefault();
            setConfirmDiscard(true);
          }
        }}
      >
        <DialogHeader className="shrink-0 border-b border-studio-border px-5 py-5 pr-12 sm:px-7">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Settings2 className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <DialogTitle
                ref={titleRef}
                tabIndex={-1}
                className="break-words text-lg font-semibold leading-snug outline-none"
              >
                {data.label ?? presentation.name}
              </DialogTitle>
              <DialogDescription className="mt-1.5 max-w-3xl text-[13px] leading-relaxed">
                {presentation.plain.toLowerCase() !== presentation.name.toLowerCase() && (
                  <span className="font-medium text-foreground">{presentation.plain}. </span>
                )}
                {presentation.purpose}
              </DialogDescription>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-3 text-xs text-muted-foreground">
            {labels.map((label, i) => (
              <span
                key={i}
                className="inline-flex max-w-72 items-center gap-1.5 rounded-md border px-2 py-1"
                title={label}
              >
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{label}</span>
              </span>
            ))}
            {labels.length > 0 && <ArrowRight className="h-3.5 w-3.5" />}
            <span className="inline-flex items-center gap-1.5 text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {dirty
                ? "Unsaved changes"
                : isNew
                  ? "Choose your settings"
                  : configurationSummary(transform, initial)}
            </span>
          </div>
        </DialogHeader>
        <div className="block min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:overflow-hidden">
          <div className="min-w-0 space-y-5 p-5 lg:min-h-0 lg:overflow-y-auto lg:border-r sm:p-7">
            {retiredStepNote(transform.id) && (
              <p
                role="note"
                className="rounded-lg bg-primary/10 p-3 text-[13px]"
              >
                {retiredStepNote(transform.id)}
              </p>
            )}
            <NodeInputPicker
              value={inputIds}
              onChange={(ids) => {
                setInputIds(ids);
                setConnectionError(undefined);
              }}
              options={inputOptions}
              multi={!!transform.multiInput}
              join={transform.id === "join"}
            />
            {connectionError && (
              <p role="alert" className="text-[13px] text-destructive">
                {connectionError}
              </p>
            )}
            {results.some((result) => result?.status === "error") && (
              <p role="alert" className="text-[13px] text-destructive">
                {results
                  .flatMap((result) =>
                    result?.status === "error" ? [result.error] : [],
                  )
                  .join(" · ")}
              </p>
            )}
            {!inputsReady && (
              <div className="rounded-lg border border-dashed p-4 text-[13px]">
                <p className="font-medium">
                  {inputIds.some(Boolean)
                    ? results.some(
                        (result, i) =>
                          !result &&
                          availableDatasets.some(
                            (ds) => `source-${ds.id}` === inputIds[i],
                          ),
                      )
                      ? "Loading your chosen dataset…"
                      : "Run the preceding steps to load this input"
                    : "Choose input data above to see your columns"}
                </p>
                <p className="mt-1.5 text-muted-foreground">
                  You can edit the available settings now. Column choices, exact
                  statistics and previews become available when the connected
                  input is ready.
                </p>
              </div>
            )}
            {incomplete && (
              <div className="rounded-lg border border-warning/40 p-4 text-[13px]">
                <p className="font-medium">
                  Complete data required for exact results
                </p>
                <p className="mt-1.5 text-muted-foreground">
                  This flow includes a live database preview. Import a complete
                  snapshot before running this step.
                </p>
                {onOpenDataHub && (
                  <Button
                    variant="outline"
                    className="mt-3"
                    onClick={onOpenDataHub}
                  >
                    Open Data Hub
                  </Button>
                )}
              </div>
            )}
            {transform.fitsOnTrainRows && (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {inspection.profiles[0]?.trainCount !== undefined
                  ? `This step learns from ${inspection.profiles[0].trainCount.toLocaleString()} training rows and applies the learned rule to all rows.`
                  : "This step learns from its input. If a training split is present, only training rows are used to learn its settings."}
              </p>
            )}
            {transform.trainingOnly && (
              <p className="rounded-md bg-primary/[0.06] p-3 text-[13px]">
                Training only · this operation is not applied to new prediction
                inputs.
                {transform.resamplesRows
                  ? " Validation and test records keep their original values and counts."
                  : ""}
              </p>
            )}
            <SchemaProvider value={schemaValue}>
              {BespokeForm ? (
                <BespokeForm
                  draftParams={draft}
                  onChange={setDraft}
                  inputDfs={inputs}
                  previewDf={
                    preview.stale ? null : (preview.result?.df ?? null)
                  }
                  inputLabels={labels}
                  profiles={inspection.profiles}
                  explicitChoices={isNew}
                />
              ) : (
                <ParamsForm
                  step={shim}
                  transform={transform}
                  onParamsChange={setDraft}
                  presentation={presentation}
                  fieldErrors={attempted ? fieldErrors : {}}
                  explicitChoices={isNew}
                />
              )}
              {remainingFields.length > 0 && (
                <ParamsForm
                  step={shim}
                  transform={transform}
                  onParamsChange={setDraft}
                  presentation={presentation}
                  fieldErrors={attempted ? fieldErrors : {}}
                  explicitChoices={isNew}
                  includeFields={remainingFields}
                />
              )}
            </SchemaProvider>
            {attempted && issues.length > 0 && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/40 bg-destructive/[0.04] p-4 text-[13px]"
              >
                <p className="font-medium">Review these settings</p>
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {issues.map((issue, i) => (
                    <li key={i}>{issue.message}</li>
                  ))}
                </ul>
              </div>
            )}
            {preview.error && (
              <p
                role="alert"
                className="rounded-lg border border-destructive/40 p-4 text-[13px] text-destructive"
              >
                {preview.error}
              </p>
            )}
            {BespokeForm && (
              <details className="text-[13px] text-muted-foreground">
                <summary className="cursor-pointer font-medium">
                  About these settings
                </summary>
                <dl className="mt-3 space-y-3">
                  {Object.entries(presentation.fields).map(([key, guide]) => (
                    <div key={key}>
                      <dt className="font-medium text-foreground">
                        {guide.label}
                      </dt>
                      <dd className="mt-1 leading-relaxed">{guide.help}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
            {presentation.references.length > 0 && (
              <details className="pt-2 text-[13px] text-muted-foreground">
                <summary className="cursor-pointer">
                  Learn about these methods
                </summary>
                {presentation.references.map((url) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 block text-primary underline"
                  >
                    Method documentation
                  </a>
                ))}
              </details>
            )}
          </div>
          <NodeEvidence
            presentation={presentation}
            profiles={inspection.profiles}
            progress={inspection.progress}
            error={inspection.error}
            inputLabels={labels}
            selectedColumns={selectedColumns}
            preview={preview.result}
            stale={preview.stale}
            before={inputs[0]}
            transformId={transform.id}
            incomplete={incomplete}
          />
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-studio-border bg-studio-panel px-5 py-4 sm:px-7">
          <span
            role="status"
            className="min-w-0 flex-1 text-[13px] text-muted-foreground"
          >
            {preview.running
              ? preview.progress
              : "Settings are applied only when you choose. Run the flow to update its results."}
          </span>
          <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            {preview.running ? (
              <Button variant="outline" onClick={preview.cancel}>
                <X className="mr-2 h-4 w-4" />
                Cancel preview
              </Button>
            ) : (
              <Button
                variant="outline"
                onClick={runPreview}
                disabled={!inputsReady || incomplete}
              >
                <Eye className="mr-2 h-4 w-4" />
                Preview result
              </Button>
            )}
            <Button onClick={apply}>
              <Check className="mr-2 h-4 w-4" />
              Apply settings
            </Button>
          </div>
        </div>
        <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
              <AlertDialogDescription>
                {isNew
                  ? "This unconfigured step will be removed from your flow. Your unsaved choices and preview will be discarded."
                  : "The saved settings will stay as they were. Your unsaved choices and preview will be discarded."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <AlertDialogAction onClick={discard}>
                Discard changes
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {preview.running && (
          <span className="sr-only">
            <Loader2 />
            Preview running
          </span>
        )}
      </DialogContent>
    </Dialog>
  );
}
