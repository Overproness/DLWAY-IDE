"use client";

// Deployment: put a trained model in front of people.
//
// Left, the project's deployments. In the middle, one deployment in five sections that are always reachable: what the model takes and gives,
// the web page, what to build, what the checks found, and where it goes. On the right, the built bundle running in a sandboxed frame: that is
// the playground, there is no separate one. See deployment_module_plan.md and design/Deployment.dc.html, option A (tabs).

import { memo, useRef, useState } from "react";
import { Rocket } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/deploy/card";
import { isHubBundle } from "@/lib/deploy/hub/bundle";
import { stateOf } from "@/lib/deploy/records";
import { requestOpenView } from "@/lib/studioNavigation";
import { Callout, Dot, HubButton, Segmented } from "../datahub/ui/hub";
import { AppTab } from "./AppTab";
import { ChecksTab } from "./ChecksTab";
import { HubModelTab } from "./HubModelTab";
import { InputsTab } from "./InputsTab";
import { PackagePanel } from "./PackagePanel";
import { DEVICES, PreviewFrame, type DeviceWidth } from "./PreviewFrame";
import { PublishTab } from "./PublishTab";
import { Rail } from "./Rail";
import { StartPanel } from "./StartPanel";
import { TargetsTab } from "./TargetsTab";
import { Caption, StateTag, TabBar } from "./ui";
import { useDeployment, type DeploymentController, type TabId } from "./useDeployment";

function RefusedPanel({ controller }: { controller: DeploymentController }) {
  const refused = controller.build.refused;
  if (!refused) return null;
  return (
    <Callout
      tone="danger"
      actions={
        <HubButton size="sm" variant="outline" onClick={() => requestOpenView({ view: "projects", tab: "storage" })}>
          Manage storage ↗
        </HubButton>
      }
    >
      <span className="font-semibold">There is no room in this browser to build this.</span> It needs about {formatBytes(refused.needed)} and {formatBytes(refused.free)} is free ({refused.usagePercent.toFixed(0)}% of the browser&apos;s storage is in use).
      {refused.couldFree.length > 0 ? (
        <>
          {" "}
          Deleting these would make room:
          <ul className="mt-1 list-disc pl-5 text-[12px]">
            {refused.couldFree.slice(0, 4).map((item) => (
              <li key={item.id}>
                {item.title}, {item.subtitle?.split(" · ")[0]?.toLowerCase()}, frees {formatBytes(item.frees)}
              </li>
            ))}
          </ul>
        </>
      ) : (
        " Nothing of this deployment's can be deleted to make room; free space in the storage manager."
      )}
    </Callout>
  );
}

function PreviewPane({ controller, device, setDevice, open, onClose }: { controller: DeploymentController; device: DeviceWidth; setDevice: (d: DeviceWidth) => void; open: boolean; onClose: () => void }) {
  const { build, frame, working, app } = controller;
  const bundle = build.bundle;
  const modelBytes = bundle ? bundle.manifest.files.filter((f) => f.path.startsWith("model/")).reduce((n, f) => n + f.size, 0) : 0;
  const hubBundle = bundle && isHubBundle(bundle) ? bundle : null;
  const runtimeBytes = bundle ? (bundle.manifest.files.find((f) => f.path === (hubBundle ? "runtime/dlway-hub.js" : "runtime/dlway-runtime.js"))?.size ?? 0) : 0;
  const measured = frame.measured?.find((m) => m.ok && m.backend === frame.backend) ?? null;
  const speed = frame.lastMs ?? measured?.medianMs ?? null;
  // The page stays in view while the next one is built; the notice is for when there is nothing to show.
  const reason = bundle
    ? null
    : build.status === "blocked"
      ? "Say what the model takes and gives, and the page is built."
      : build.status === "refused"
        ? "There is no room in this browser to build it."
        : build.status === "error"
          ? "The page could not be built."
          : build.status === "building" || build.status === "idle"
            ? "Building the page…"
            : null;
  return (
    <aside
      aria-label="Preview"
      className={cn("w-[400px] shrink-0 flex-col border-l border-border/70 bg-background", open ? "absolute bottom-0 right-0 top-0 z-20 flex shadow-2xl @6xl:static @6xl:shadow-none" : "hidden @6xl:flex")}
    >
      <div className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3.5">
        <Caption className="flex-1">Preview</Caption>
        <Segmented size="sm" value={device} onChange={setDevice} options={(Object.keys(DEVICES) as DeviceWidth[]).map((d) => ({ value: d, label: DEVICES[d].label }))} />
        {open && (
          <HubButton size="sm" variant="text" onClick={onClose} className="@6xl:hidden">
            Close
          </HubButton>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col px-4">
        <PreviewFrame bundle={bundle} app={app} width={device} onFrame={controller.onFrame} apiRef={controller.previewApi} title={working?.deployment.name ?? ""} />
        {reason && <div className="pointer-events-none absolute inset-x-4 top-8 grid place-items-center rounded-[14px] bg-background/85 px-6 py-10 text-center text-[12.5px] text-muted-foreground">{reason}</div>}
      </div>
      <p className="shrink-0 px-4 pb-3.5 pt-3 text-[11.5px] leading-snug text-muted-foreground">
        {DEVICES[device].label} width. The built bundle, running in a sandboxed frame.
        {bundle && !hubBundle && (
          <span className="mt-1 block font-mono text-[11px]">
            {frame.backend ?? "…"} · {speed === null ? "no prediction yet" : `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} ms per prediction`} · {formatBytes(runtimeBytes)} runtime + {formatBytes(modelBytes)} model
          </span>
        )}
        {hubBundle && (
          <span className="mt-1 block font-mono text-[11px]">
            {frame.loaded ? (frame.backend === "webgpu" ? "WebGPU" : "WebAssembly") : "model not loaded"} · {speed === null ? "no answer yet" : `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} ms per answer`} · {formatBytes(runtimeBytes)} page + {hubBundle.manifest.download.bytes === null ? "model of unknown size" : `${formatBytes(hubBundle.manifest.download.bytes)} model`}
          </span>
        )}
      </p>
    </aside>
  );
}

function DeploymentMain({ controller }: { controller: DeploymentController }) {
  const { working, build, tab, setTab } = controller;
  const [renaming, setRenaming] = useState<string | null>(null);
  if (!working) return <p className="px-6 py-8 text-[12.5px] text-muted-foreground">That deployment is no longer in the project.</p>;
  const { deployment, design, resolved } = working;
  const blocking = resolved?.findings.find((f) => f.severity === "blocking");
  const failing = build.report ? build.report.results.filter((r) => r.status === "failed").length : 0;
  const passed = build.report ? build.report.results.filter((r) => r.status === "passed").length : 0;

  const tabs: { id: TabId; label: string; badge?: React.ReactNode }[] = [
    { id: "inputs", label: deployment.hub ? "Model" : "Inputs and outputs" },
    { id: "app", label: "App" },
    { id: "targets", label: "Targets" },
    {
      id: "checks",
      label: "Checks",
      badge: build.report ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-foreground/[0.06] px-1.5 py-px font-mono text-[10.5px] text-muted-foreground">
          <Dot tone={failing > 0 ? "danger" : "success"} size={6} />
          {failing > 0 ? failing : passed}
        </span>
      ) : undefined,
    },
    { id: "publish", label: "Publish" },
  ];

  return (
    <div className="mx-auto flex w-full max-w-[920px] flex-col gap-4 px-6 py-5">
      <div className="flex flex-wrap items-center gap-3">
        <input
          aria-label="Deployment name"
          value={renaming ?? deployment.name}
          onChange={(e) => setRenaming(e.target.value)}
          onBlur={() => {
            if (renaming !== null) controller.rename(renaming);
            setRenaming(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="min-w-0 max-w-[420px] rounded-md border border-transparent bg-transparent px-1 py-0.5 font-display text-[22px] font-semibold tracking-tight text-foreground outline-none hover:border-border focus:border-primary/60"
        />
        <StateTag state={stateOf(deployment)} />
        <span className="min-w-0 text-[12.5px] text-muted-foreground">
          {working.entry ? `${working.entry.name === deployment.name ? "Model" : working.entry.name} saved ${new Date(working.entry.savedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : deployment.hub ? `Hugging Face model ${deployment.modelName}` : deployment.modelName}
          {deployment.hub && (
            <>
              {" · "}
              <a href={`https://huggingface.co/${deployment.hub.source.modelId}`} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline">
                Open on Hugging Face ↗
              </a>
            </>
          )}
          {design && (
            <>
              {" · "}
              <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => controller.openDesign(working.entry?.path ?? "")}>
                Open its design
              </button>
            </>
          )}
        </span>
      </div>

      {blocking && (
        <Callout tone="danger" actions={tab !== "inputs" ? <HubButton size="sm" variant="outline" onClick={() => setTab("inputs")}>Say what it is</HubButton> : undefined}>
          <span className="font-semibold">This model cannot be deployed yet.</span> {blocking.message} {blocking.fix}
        </Callout>
      )}
      {build.status === "refused" && <RefusedPanel controller={controller} />}
      {build.status === "error" && <Callout tone="danger">The page could not be built: {build.error}</Callout>}

      <TabBar value={tab} onChange={setTab} tabs={tabs} label="Sections of the deployment" />
      <div role="tabpanel" className="pb-10">
        {tab === "inputs" && (deployment.hub ? <HubModelTab controller={controller} /> : <InputsTab controller={controller} />)}
        {tab === "app" && <AppTab controller={controller} />}
        {tab === "targets" && <TargetsTab controller={controller} />}
        {tab === "checks" && <ChecksTab controller={controller} />}
        {tab === "publish" && <PublishTab controller={controller} />}
      </div>
    </div>
  );
}

function DeploymentScreenImpl() {
  const controller = useDeployment();
  const { screen, working, build } = controller;
  const [device, setDevice] = useState<DeviceWidth>("phone");
  const [previewOpen, setPreviewOpen] = useState(false);
  const package_ = screen.kind === "package" ? controller.packages.find((p) => p.asset.id === screen.id) : undefined;
  const deploymentOpen = screen.kind === "deployment";
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok;
  const mainRef = useRef<HTMLDivElement>(null);

  return (
    <div className="hub-surface relative flex h-full min-h-0 flex-1 flex-col overflow-hidden text-foreground @container">
      <header className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border/70 px-4">
        <span aria-hidden className="hub-gradient grid h-6 w-6 shrink-0 place-items-center rounded-[7px] text-primary-foreground">
          <Rocket className="h-3.5 w-3.5" />
        </span>
        <h1 className="font-display text-[14px] font-semibold tracking-tight text-foreground">Deployment</h1>
        {deploymentOpen && working && (
          <>
            <span className="text-muted-foreground/50">/</span>
            <span className="min-w-0 truncate text-[13px] font-semibold text-foreground">{working.deployment.name}</span>
          </>
        )}
        <span className="flex-1" />
        {deploymentOpen && (
          <>
            <HubButton size="md" variant="outline" className="@6xl:hidden" onClick={() => setPreviewOpen((v) => !v)} aria-pressed={previewOpen}>
              Preview
            </HubButton>
            <HubButton size="md" variant="outline" disabled={!build.bundle} onClick={() => void controller.copyEmbed()}>
              Copy embed code
            </HubButton>
            <HubButton size="md" variant="outline" disabled={!ready} onClick={() => void controller.download()}>
              Download
            </HubButton>
            <HubButton size="md" variant="gradient" disabled={!ready} title={ready ? undefined : "Publishing opens when the checks pass"} onClick={() => controller.setTab("publish")}>
              Publish
            </HubButton>
          </>
        )}
      </header>
      <div className="relative flex min-h-0 flex-1">
        <Rail controller={controller} />
        <div ref={mainRef} className="@container min-w-0 flex-1 overflow-y-auto">
          {screen.kind === "start" && <StartPanel controller={controller} />}
          {screen.kind === "package" &&
            (package_ && controller.projectId ? (
              <PackagePanel pkg={package_} projectId={controller.projectId} onUseModel={(assetId) => void controller.deployModelAsset(assetId)} />
            ) : (
              <p className="px-6 py-8 text-[12.5px] text-muted-foreground">That package is no longer in the project.</p>
            ))}
          {deploymentOpen && <DeploymentMain controller={controller} />}
        </div>
        {deploymentOpen && <PreviewPane controller={controller} device={device} setDevice={setDevice} open={previewOpen} onClose={() => setPreviewOpen(false)} />}
      </div>
    </div>
  );
}

export const DeploymentScreen = memo(DeploymentScreenImpl);
