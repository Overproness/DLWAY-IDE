"use client";

// Targets: what to build. Every target is made from the same bundle, so tick what you want; each shows what you get and its size, and the
// generated files can be read in place before anything is downloaded.

import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import type { BuiltBundle } from "@/lib/deploy/bundle/build";
import { decodeText } from "@/lib/deploy/bundle/files";
import { isHubBundle, type HubBundle } from "@/lib/deploy/hub/bundle";
import { buildHubTarget, HUB_TARGETS, hubIframeSnippet, hubTargetProblem } from "@/lib/deploy/hub/targets";
import { formatBytes } from "@/lib/deploy/card";
import { ALL_TARGETS, buildTarget, fileText, iframeSnippet, TARGETS, widgetSnippet, type TargetBuild, type TargetId, type TargetInfo } from "@/lib/deploy/targets";
import { PYTHON_PINS, PYTHON_TARGETS, pythonSupport } from "@/lib/deploy/targets/python";
import { snippets } from "@/lib/deploy/targets/snippets";
import { SINGLE_FILE_ADVISED_BYTES } from "@/lib/deploy/targets/singleFile";
import { HubButton } from "../datahub/ui/hub";
import { Card, CodeBlock, SectionHeader } from "../research/kit";
import { FormatCard } from "./FormatCard";
import { WebgpuChoice } from "./WebgpuChoice";
import { SpeedTable } from "./SpeedTable";
import { Caption } from "./ui";
import type { DeploymentController } from "./useDeployment";

const SHOWN_LIMIT = 24_000;

function TargetCard({ controller, target, build, python }: { controller: DeploymentController; target: TargetInfo; build: TargetBuild | undefined; python?: { ok: boolean; reason?: string } }) {
  const { targets, setTargets } = controller;
  const checked = targets.includes(target.id);
  const unavailable = python && !python.ok;
  const id = `target-${target.id}`;
  const toggle = () => setTargets(checked ? targets.filter((t) => t !== target.id) : [...targets, target.id]);
  return (
    <li>
      <div className={cn("flex h-full flex-col gap-2 rounded-[12px] border p-3.5 transition-colors", unavailable ? "border-dashed border-border opacity-70" : checked ? "border-primary/60 bg-primary/[0.05]" : "border-border bg-card/60")}>
        <label htmlFor={id} className={cn("flex items-start gap-2.5", unavailable ? "cursor-not-allowed" : "cursor-pointer")}>
          <input id={id} type="checkbox" checked={checked && !unavailable} disabled={unavailable} onChange={toggle} className="mt-0.5 h-4 w-4 accent-primary" />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold text-foreground">{target.label}</span>
            <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground">{unavailable ? python?.reason : target.blurb}</span>
          </span>
        </label>
        <div className="mt-auto flex items-center gap-2 pt-1.5">
          <span className="font-mono text-[11px] text-muted-foreground">
            {unavailable ? "not for this model" : build ? `${formatBytes(build.bytes)} · ${build.zipped ? (target.id === "webApp" ? "folder" : "zip") : "one file"}` : "…"}
          </span>
          <span className="flex-1" />
          {/* The download is of the build that is finished: while the page is being built again after a change, it waits. */}
          <HubButton size="sm" variant="outline" disabled={!build || unavailable || controller.build.status !== "ready"} title={controller.build.status === "building" ? "The page is being built again after a change" : undefined} onClick={() => void controller.download(target.id)}>
            Download
          </HubButton>
        </div>
      </div>
    </li>
  );
}

function Targets({ controller, builds, bundle }: { controller: DeploymentController; builds: Map<TargetId, TargetBuild> | null; bundle: BuiltBundle | null }) {
  const classical = controller.working?.classical != null;
  const signature = bundle?.manifest.signature;
  const python = !!controller.build.variants?.python;
  const support = signature ? pythonSupport(signature) : { ok: true };
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Caption>Web: runs in the visitor&apos;s browser</Caption>
        <ul className="mt-2 grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {TARGETS.map((target) => (
            <TargetCard key={target.id} controller={controller} target={target} build={builds?.get(target.id)} />
          ))}
        </ul>
      </div>
      <div>
        <Caption>Python: {classical ? "scores the model itself" : `runs the model on ${python ? "ONNX Runtime" : "Keras"}`}</Caption>
        <ul className="mt-2 grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {PYTHON_TARGETS.map((target) => (
            <TargetCard key={target.id} controller={controller} target={target} build={builds?.get(target.id)} python={support} />
          ))}
        </ul>
        <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">
          {classical
            ? "A Python app needs numpy only: DLWAY's scorer is carried in it, in Python."
            : python
              ? `A Python app needs ONNX Runtime ${PYTHON_PINS.onnxruntime}, a small install: no TensorFlow.`
              : `A Python app needs TensorFlow ${PYTHON_PINS.tensorflow} and tf-keras ${PYTHON_PINS.tfKeras}, a large install, so a free host can take a minute to start one.`}{" "}
          The model is checked against the answers DLWAY got when the app starts.
        </p>
      </div>
    </div>
  );
}

function Reader({ builds, selected, bundleName }: { builds: Map<TargetId, TargetBuild>; selected: TargetId[]; bundleName: string }) {
  const first = selected.find((id) => builds.has(id)) ?? "webApp";
  const [choice, setChoice] = useState<TargetId>(first);
  const target = builds.get(choice) ?? builds.get(first);
  const [path, setPath] = useState<string | null>(null);
  if (!target) return null;
  const readable = target.files.filter((f) => /^(text\/|application\/json)/.test(f.contentType) || /\.(md|json|html|css|mjs|ts)$/.test(f.path));
  const shown = readable.find((f) => f.path === path) ?? readable.find((f) => f.path === "index.html" || f.path.endsWith(".html")) ?? readable[0];
  const body = shown ? decodeText(shown) : "";
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Caption className="mr-1">Generated code</Caption>
        <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
          from
          <select aria-label="Which target to read" value={target.id} onChange={(e) => (setChoice(e.target.value as TargetId), setPath(null))} className="rounded-md border border-border bg-background px-2 py-1 text-[12px] text-foreground">
            {ALL_TARGETS.filter((t) => builds.has(t.id)).map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <span className="flex-1" />
        <span className="text-[11.5px] text-muted-foreground">editable after download</span>
      </div>
      <div role="tablist" aria-label={`Files of ${bundleName}`} className="flex flex-wrap gap-1">
        {readable.map((f) => (
          <button key={f.path} type="button" role="tab" aria-selected={f.path === shown?.path} onClick={() => setPath(f.path)} className={cn("rounded-md border px-2 py-0.5 font-mono text-[11px]", f.path === shown?.path ? "border-primary/50 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>
            {f.path}
          </button>
        ))}
      </div>
      {shown && <CodeBlock code={body.length > SHOWN_LIMIT ? `${body.slice(0, SHOWN_LIMIT)}\n… ${formatBytes(body.length - SHOWN_LIMIT)} more` : body} />}
    </Card>
  );
}

export function TargetsTab({ controller }: { controller: DeploymentController }) {
  const bundle = controller.build.bundle;
  if (bundle && isHubBundle(bundle)) return <HubTargets controller={controller} bundle={bundle} />;
  return <TrainedTargets controller={controller} bundle={bundle as BuiltBundle | null} />;
}

/** The targets of a Hugging Face model: the folder, the one-file page, and the Python apps. */
function HubTargets({ controller, bundle }: { controller: DeploymentController; bundle: HubBundle }) {
  const builds = useMemo(() => {
    const out = new Map<TargetId, TargetBuild>();
    for (const { id } of HUB_TARGETS) {
      try {
        out.set(id, buildHubTarget(id, bundle));
      } catch {
        // A target that cannot be made for this model is shown as unavailable, with the reason.
      }
    }
    return out;
  }, [bundle]);
  const web = HUB_TARGETS.filter((t) => t.id === "webApp" || t.id === "singleFile");
  const python = HUB_TARGETS.filter((t) => t.id !== "webApp" && t.id !== "singleFile");
  const copied = bundle.manifest.hub.weights === "bundle";
  const single = builds.get("singleFile");
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[12.5px] text-muted-foreground">Every target is made from the same bundle. The page runs the model in the visitor&apos;s browser; the Python apps run it on a machine you control.</p>
      <div>
        <Caption>Web: runs in the visitor&apos;s browser</Caption>
        <ul className="mt-2 grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {web.map((target) => (
            <TargetCard key={target.id} controller={controller} target={target} build={builds.get(target.id)} />
          ))}
        </ul>
      </div>
      <div>
        <Caption>Python: runs the model with transformers and PyTorch</Caption>
        <ul className="mt-2 grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {python.map((target) => {
            const problem = hubTargetProblem(target.id, bundle);
            return <TargetCard key={target.id} controller={controller} target={target} build={builds.get(target.id)} python={problem ? { ok: false, reason: problem } : { ok: true }} />;
          })}
        </ul>
        <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">A Python app downloads the model from the Hub the first time it runs. PyTorch is a large install, so a Python app is for a machine of yours, not for a free host.</p>
      </div>
      {single && controller.targets.includes("singleFile") && copied && <p className="text-[12px] text-hub-warn">As one file this page is {formatBytes(single.bytes)}, because the model&apos;s files are written into it. The folder is the better form when the weights are copied in.</p>}
      <Reader builds={builds} selected={controller.targets} bundleName={bundle.name} />
      <Card className="space-y-2 p-4">
        <SectionHeader level={3} title="Embed it in your page" description="Paste into a page of yours, with the address you publish to." />
        <Caption>iframe</Caption>
        <CodeBlock code={hubIframeSnippet(bundle)} />
      </Card>
    </div>
  );
}

function TrainedTargets({ controller, bundle }: { controller: DeploymentController; bundle: BuiltBundle | null }) {
  const builds = useMemo(() => {
    if (!bundle) return null;
    const out = new Map<TargetId, TargetBuild>();
    for (const { id } of ALL_TARGETS) {
      try {
        out.set(id, buildTarget(id, bundle, controller.facts, controller.pythonRuntime ?? undefined, controller.build.variants));
      } catch {
        // A target that cannot be made for this bundle is left out of the list rather than breaking the section.
      }
    }
    return out;
  }, [bundle, controller.facts, controller.pythonRuntime, controller.build.variants]);

  if (!bundle || !builds) return <p className="py-6 text-[12.5px] text-muted-foreground">{controller.build.status === "building" ? "Building…" : "Nothing is built yet."}</p>;
  const single = builds.get("singleFile");
  const modules = snippets(bundle.manifest);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[12.5px] text-muted-foreground">Every target is built from the same files, so they cannot disagree. Tick what you want; each shows what you get.</p>
      {controller.working?.classical != null ? (
        <Card className="space-y-1 p-4">
          <SectionHeader level={3} title="How the model runs" description="This classical model is scored by the same code the Studio scores it with, carried in the page, and by a line-for-line Python port of it in the Python apps. There is no library to download and nothing to convert." />
        </Card>
      ) : controller.working?.deployment.onnx ? (
        <Card className="space-y-3 p-4">
          <SectionHeader level={3} title="How the model runs" description={`${controller.working.deployment.onnx.runAssetId ? "This model is the ONNX file PyTorch exported when the run finished, so it is the very model that was trained." : "This model is an ONNX file you brought in."} It runs on ONNX Runtime Web in the browser and on ONNX Runtime in Python; there is no TensorFlow.js form of it, and no TensorFlow to install.`} />
          <WebgpuChoice engine="onnx" on={controller.format.webgpu} onChange={(webgpu) => controller.setFormat({ webgpu })} />
        </Card>
      ) : (
        <>
          <FormatCard controller={controller} />
          <SpeedTable controller={controller} />
        </>
      )}
      <Targets controller={controller} builds={builds} bundle={bundle} />
      {single && controller.targets.includes("singleFile") && single.bytes > SINGLE_FILE_ADVISED_BYTES && <p className="text-[12px] text-hub-warn">As one file this page is {formatBytes(single.bytes)}, because the model is written into it. The folder is the better form for a model this size.</p>}
      <Reader builds={builds} selected={controller.targets} bundleName={bundle.name} />
      {controller.targets.includes("widget") && (
        <Card className="space-y-2 p-4">
          <SectionHeader level={3} title="Embed it in your page" description="Paste either into a page of yours, with the address you publish to." />
          <Caption>Web component</Caption>
          <CodeBlock code={widgetSnippet()} />
          <Caption>iframe</Caption>
          <CodeBlock code={iframeSnippet(bundle.manifest)} />
        </Card>
      )}
      {controller.targets.includes("module") && (
        <Card className="space-y-2 p-4">
          <SectionHeader level={3} title="Use it from code" description="The module's types are in dlway-model.d.ts. Each snippet runs on the model's own starting input." />
          {modules.map((snippet) => (
            <div key={snippet.id} className="space-y-1">
              <Caption>{snippet.label}</Caption>
              <CodeBlock code={snippet.code} />
            </div>
          ))}
          <p className="text-[11.5px] text-muted-foreground">
            {fileText(builds.get("module")?.files ?? [], "dlway-model.d.ts") ? "dlway-model.d.ts is included in the download." : ""}
          </p>
        </Card>
      )}
    </div>
  );
}
