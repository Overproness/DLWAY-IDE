"use client";

// Publish: where the build goes, and what has been built. A deployment's releases are kept in this browser (the live one and the one before it for each place a build
// went, plus the latest build), so an earlier one can be downloaded again or sent again. Nothing is hosted by DLWAY: a site published from here lives in the
// person's own account, and stays up until they take it down.

import { useState } from "react";
import { toast } from "sonner";
import { formatBytes } from "@/lib/deploy/card";
import { zipBundle } from "@/lib/deploy/bundle/zip";
import { dropRelease, readReleaseFiles, type ReleaseDestination, type ReleaseRecord } from "@/lib/deploy/records";
import { roleOf } from "@/lib/deploy/storage";
import { ALL_TARGETS } from "@/lib/deploy/targets";
import { safeFileName } from "@/lib/deploy/targets/html";
import { downloadBlob } from "@/lib/download";
import { requestOpenView } from "@/lib/studioNavigation";
import { Callout, HubButton, Tag } from "../datahub/ui/hub";
import { Card, SectionHeader } from "../research/kit";
import { GitHubDestination, HuggingFaceAppDestination, HuggingFaceDestination, HuggingFaceModelDestination, ProjectFolderDestination, ShareCard, StreamlitCloudDestination } from "./Destinations";
import { TARGET_LABEL, when } from "./ui";
import type { DeploymentController } from "./useDeployment";

const DESTINATION: Record<ReleaseDestination, string> = {
  build: "Built, not sent anywhere",
  download: "Downloaded",
  "huggingface-space": "Hugging Face Space",
  "huggingface-model": "Hugging Face model repository",
  "huggingface-app": "Hugging Face Space running Python",
  "github-repo": "GitHub repository",
  "github-pages": "GitHub Pages",
  "project-folder": "Project folder",
};

const SITE: ReleaseDestination[] = ["huggingface-space", "github-pages"];

function Releases({ controller, releases }: { controller: DeploymentController; releases: ReleaseRecord[] }) {
  const { projectId, working } = controller;
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!working || !projectId) return null;
  const deployment = working.deployment;
  const live = new Set(Object.values(deployment.publications).map((p) => p.releaseId));

  const download = async (release: ReleaseRecord) => {
    const files = await readReleaseFiles(projectId, release);
    if (!files) return void toast.error("A file of this release is missing from this browser's storage. Build it again.");
    downloadBlob(new Blob([(await zipBundle(files, safeFileName(deployment.name))) as BlobPart], { type: "application/zip" }), `${safeFileName(deployment.name)}-${release.bundleHash.slice(7, 13)}.zip`);
  };

  return (
    <Card className="p-4">
      <SectionHeader level={3} title="Releases" description="The live one and the one before it for each place a build went, and the latest build. Older ones are let go when a new one is made, and the models never are." />
      {releases.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-muted-foreground">Nothing has been built yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border/70">
          {releases.map((release) => {
            const isLive = live.has(release.id);
            const canRoll = SITE.includes(release.destination) && !isLive && !!deployment.publications[release.destination as "huggingface-space" | "github-pages"];
            return (
              <li key={release.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
                <span className="w-[100px] shrink-0 font-mono text-[11.5px] text-muted-foreground">{release.bundleHash.slice(7, 15)}</span>
                <span className="min-w-0 flex-1 text-[12.5px]">
                  <span className="font-semibold text-foreground">{roleOf(releases, release)}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {DESTINATION[release.destination]} · {formatBytes(release.totalBytes)} · {release.checks.ok ? release.checks.summary : "checks did not pass"}
                  </span>
                </span>
                {isLive && (
                  <Tag tone="accent" filled mono={false}>
                    Live
                  </Tag>
                )}
                <span className="text-[11.5px] text-muted-foreground">{when(release.publishedAt ?? release.builtAt)}</span>
                {canRoll && (
                  <HubButton size="sm" variant="outline" disabled={!!controller.publishing} onClick={() => void controller.publishTo(release.destination as "huggingface-space" | "github-pages", { release })}>
                    Roll back to this
                  </HubButton>
                )}
                <HubButton size="sm" variant="outline" onClick={() => void download(release)}>
                  Download
                </HubButton>
                {confirming === release.id ? (
                  <>
                    <HubButton size="sm" variant="danger" onClick={() => void dropRelease(projectId, deployment.asset.id, release.id).then(() => setConfirming(null))}>
                      Delete it
                    </HubButton>
                    <HubButton size="sm" variant="text" onClick={() => setConfirming(null)}>
                      Keep
                    </HubButton>
                  </>
                ) : (
                  <HubButton size="sm" variant="text" disabled={isLive} title={isLive ? "It is live: unpublish, or publish another release, first" : undefined} onClick={() => setConfirming(release.id)} aria-label={`Delete release ${release.bundleHash.slice(7, 15)}`}>
                    Delete
                  </HubButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** A later model of the same line: its numbers beside this one's, and one click to point the deployment at it. */
function NewerModel({ controller }: { controller: DeploymentController }) {
  const { newer, working, facts } = controller;
  if (!newer || !working) return null;
  const figure = (value: number | undefined) => (typeof value === "number" ? value.toFixed(3) : "not recorded");
  const mine = facts.metrics;
  const theirs = newer.metrics;
  const accuracy = (m: typeof mine) => (typeof m?.valAccuracy === "number" ? m.valAccuracy : m?.accuracy);
  return (
    <Callout
      tone="accent"
      icon="↑"
      actions={
        <HubButton size="sm" variant="gradient" onClick={controller.updateToNewer}>
          Update to it
        </HubButton>
      }
    >
      <span className="font-semibold">A newer version of this model exists:</span> {newer.name}, saved {new Date(newer.savedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })} ({newer.why}). Accuracy on the data held back: {figure(accuracy(mine))} now, {figure(accuracy(theirs))} for the newer one. Updating points this deployment at it and builds it; where this one is live stays as it is until you publish.
    </Callout>
  );
}

/** Removing the deployment: its builds go, the model stays. Two steps, because it cannot be undone. */
function Danger({ controller }: { controller: DeploymentController }) {
  const [sure, setSure] = useState(false);
  const { working } = controller;
  if (!working) return null;
  const live = Object.keys(working.deployment.publications).length > 0;
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-border/70 pt-4">
      <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
        Deleting a deployment removes it and every build it holds from this browser. The model stays.{live ? " A site you published stays up until you take it down: unpublish it first if it should go." : ""}
      </p>
      {sure ? (
        <>
          <HubButton variant="danger" size="sm" onClick={() => void controller.remove(working.deployment.asset.id)}>
            Delete {working.deployment.name}
          </HubButton>
          <HubButton variant="text" size="sm" onClick={() => setSure(false)}>
            Keep it
          </HubButton>
        </>
      ) : (
        <HubButton variant="outline" size="sm" onClick={() => setSure(true)}>
          Delete this deployment
        </HubButton>
      )}
    </div>
  );
}

export function PublishTab({ controller }: { controller: DeploymentController }) {
  const { build, targets, working } = controller;
  if (!working) return null;
  const releases = working.deployment.releases;
  const ready = build.status === "ready" && !!build.bundle && !!build.report?.ok;
  return (
    <div className="flex flex-col gap-4">
      {build.bundle && !build.report?.ok && <Callout tone="danger">Publishing is blocked: {build.report?.summary ?? "the checks have not run."}</Callout>}
      <NewerModel controller={controller} />

      <HuggingFaceDestination controller={controller} />
      {/* A model that is on the Hub already has no repository to make, and its Python apps are for the person to run. */}
      {!working.deployment.hub && <HuggingFaceModelDestination controller={controller} />}
      {!working.deployment.hub && <HuggingFaceAppDestination controller={controller} />}
      <GitHubDestination controller={controller} />
      {!working.deployment.hub && <StreamlitCloudDestination controller={controller} />}
      <ProjectFolderDestination controller={controller} />

      <Card className="space-y-3 p-4">
        <SectionHeader level={3} title="Download" description="The files of each target you ticked, ready to host anywhere. Always available." />
        <div className="flex flex-wrap gap-2">
          {ALL_TARGETS.filter((t) => targets.includes(t.id)).map((target) => (
            <HubButton key={target.id} variant="outline" size="md" disabled={!ready} onClick={() => void controller.download(target.id)}>
              Download {TARGET_LABEL[target.id].toLowerCase()}
            </HubButton>
          ))}
        </div>
        <p className="text-[12px] text-muted-foreground">
          Or put the folder on any static host, such as Netlify, Cloudflare Pages or your own server: drag the folder in, the README inside says how.{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => controller.setTab("targets")}>
            Change what is built
          </button>
        </p>
      </Card>

      <Releases controller={controller} releases={releases} />
      <ShareCard controller={controller} />

      <Callout tone="neutral">
        {working.deployment.hub
          ? "Anyone who can open the page can also see which model it runs, and a model on the Hub is public already. Do not put anything in the examples that must stay private."
          : "Anyone who can open the page can also download the model. Do not publish a model that must stay private."}
      </Callout>
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <Tag mono={false}>In this browser</Tag>
        Releases are kept in this browser&apos;s storage.
        <button type="button" onClick={() => requestOpenView({ view: "projects", tab: "storage" })} className="text-primary underline-offset-2 hover:underline">
          Manage storage ↗
        </button>
      </div>
      <Danger controller={controller} />
    </div>
  );
}
