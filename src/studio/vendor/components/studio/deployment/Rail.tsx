"use client";

// The left of the screen: this project's deployments, the packages its pipelines built, and what they hold in browser storage.

import { memo } from "react";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/deploy/card";
import { stateOf } from "@/lib/deploy/records";
import { deploymentBytes } from "@/lib/deploy/storage";
import { requestOpenView } from "@/lib/studioNavigation";
import { HubButton, SectionLabel, Tag } from "../datahub/ui/hub";
import type { DeploymentController } from "./useDeployment";
import { StateTag, TARGET_LABEL, when } from "./ui";

function describeState(controller: DeploymentController, id: string): string {
  const deployment = controller.deployments.find((d) => d.asset.id === id);
  if (!deployment) return "";
  const newest = deployment.releases[0];
  if (!newest) return "Nothing built yet";
  const state = stateOf(deployment);
  if (state === "failing") return newest.checks.summary;
  return `Built ${when(newest.builtAt)}`;
}

function RailImpl({ controller }: { controller: DeploymentController }) {
  const { deployments, packages, screen } = controller;
  const bytes = deploymentBytes(deployments);
  return (
    <aside aria-label="Deployments" className="flex w-[280px] shrink-0 flex-col border-r border-border/70">
      <div className="flex items-center gap-2 px-4 pb-2 pt-3.5">
        <SectionLabel className="flex-1">Deployments</SectionLabel>
        <HubButton size="sm" variant="outline" onClick={() => controller.setScreen({ kind: "start" })}>
          + New
        </HubButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {deployments.length === 0 ? (
          <p className="px-1 py-2 text-[12px] leading-relaxed text-muted-foreground">Nothing is deployed yet. Choose a model to put in front of people.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {deployments.map((deployment) => {
              const selected = screen.kind === "deployment" && screen.id === deployment.asset.id;
              return (
                <li key={deployment.asset.id}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => controller.open(deployment.asset.id)}
                    className={cn("flex w-full flex-col gap-1.5 rounded-[10px] border px-3 py-2.5 text-left transition-colors", selected ? "border-border bg-card/80 shadow-sm" : "border-transparent hover:bg-foreground/[0.04]")}
                  >
                    <span className="truncate text-[13px] font-semibold text-foreground">{deployment.name}</span>
                    <span className="flex flex-wrap items-center gap-1">
                      <StateTag state={stateOf(deployment)} />
                      {controller.newerFor(deployment) && (
                        <Tag tone="warn" mono={false} title="A newer version of this model exists. Open the deployment to update it.">
                          Out of date
                        </Tag>
                      )}
                      {deployment.targets.slice(0, 2).map((target) => (
                        <Tag key={target} mono={false}>
                          {TARGET_LABEL[target]}
                        </Tag>
                      ))}
                    </span>
                    <span className="truncate text-[11.5px] text-muted-foreground">{describeState(controller, deployment.asset.id)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {packages.length > 0 && (
          <div className="mt-5 border-t border-border/70 pt-4">
            <SectionLabel className="px-1 pb-2">Pipeline packages</SectionLabel>
            <ul className="flex flex-col gap-0.5">
              {packages.map((pkg) => {
                const selected = screen.kind === "package" && screen.id === pkg.asset.id;
                return (
                  <li key={pkg.asset.id}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => controller.setScreen({ kind: "package", id: pkg.asset.id })}
                      className={cn("flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors", selected ? "bg-card/80 text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground")}
                    >
                      <span className="truncate">{pkg.name}</span>
                      <span className="text-[11px] text-muted-foreground/80">
                        {pkg.files.length} file{pkg.files.length === 1 ? "" : "s"} · {formatBytes(pkg.totalBytes)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <div className="shrink-0 border-t border-border/70 px-4 py-3 text-[12px] text-muted-foreground">
        <p>{deployments.length > 0 || packages.length > 0 ? `This project's deployments use ${formatBytes(bytes)}` : "Deployments are kept in this browser."}</p>
        <button type="button" onClick={() => requestOpenView({ view: "projects", tab: "storage" })} className="mt-1 text-primary underline-offset-2 hover:underline">
          Manage storage ↗
        </button>
      </div>
    </aside>
  );
}

export const Rail = memo(RailImpl);
