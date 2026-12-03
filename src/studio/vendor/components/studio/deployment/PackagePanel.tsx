"use client";

// A package a pipeline built: a ready-to-use file set for a model (a browser page and/or the model file, with a manifest). It is a record of
// what the pipeline made, kept in this browser; it is not a running endpoint.

import { toast } from "sonner";
import { buildPackageZip, readPackageFile, shortPackageHash, type PackageFileEntry, type PipelinePackage } from "@/lib/ml/deploymentPackages";
import { formatBytes } from "@/lib/deploy/card";
import { safeFileName } from "@/lib/deploy/targets/html";
import { downloadBlob } from "@/lib/download";
import { Callout, HubButton, Tag } from "../datahub/ui/hub";
import { Card, Facts, SectionHeader } from "../research/kit";

const TARGET_LABEL: Record<string, string> = { browserDemo: "Browser demo", modelFile: "Model file" };
const ROLE_LABEL: Record<string, string> = { browserDemo: "Demo page", modelFile: "Model file", manifest: "Manifest" };

export function PackagePanel({ pkg, projectId, onUseModel }: { pkg: PipelinePackage; projectId: string; onUseModel: (modelAssetId: string) => void }) {
  const files = [...pkg.files.filter((f) => f.role !== "manifest"), ...pkg.files.filter((f) => f.role === "manifest")];

  const downloadFile = async (entry: PackageFileEntry) => {
    const file = await readPackageFile(projectId, entry);
    if (!file) return void toast.error(`${entry.name} is missing from this browser's storage.`);
    downloadBlob(file, entry.name);
  };
  const downloadZip = async () => {
    try {
      const zip = await buildPackageZip(projectId, pkg);
      if (!zip) return void toast.error("A file in this package is missing from this browser's storage.");
      downloadBlob(zip, `${safeFileName(pkg.packageName)}-package.zip`);
    } catch (error) {
      toast.error(`Could not build the zip: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-6 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-[19px] font-semibold tracking-tight text-foreground">{pkg.name}</h2>
          <p className="mt-1 text-[12.5px] text-muted-foreground">Built by a pipeline{pkg.generatedAt ? ` on ${new Date(pkg.generatedAt).toLocaleString()}` : ""}. A set of files to use, not a running endpoint.</p>
        </div>
        {pkg.targets.map((target) => (
          <Tag key={target} mono={false}>
            {TARGET_LABEL[target] ?? target}
          </Tag>
        ))}
      </div>
      <Card className="space-y-3 p-4">
        <SectionHeader level={3} title="What it is" />
        <Facts
          items={[
            { label: "Model", value: pkg.modelName ?? "not recorded" },
            { label: "Size", value: formatBytes(pkg.totalBytes) },
            { label: "Hash", value: shortPackageHash(pkg.packageHash), mono: true },
            { label: "Smoke check", value: pkg.smokeCheck ? `${pkg.smokeCheck.status}: ${pkg.smokeCheck.message}` : "not run" },
            ...(pkg.gateSummary ? [{ label: "Quality gate", value: `approved: ${pkg.gateSummary}` }] : []),
          ]}
        />
        <div className="flex flex-wrap gap-2 pt-1">
          <HubButton variant="gradient" onClick={() => void downloadZip()}>
            Download .zip
          </HubButton>
          {files.map((entry) => (
            <HubButton key={entry.hash + entry.name} variant="outline" onClick={() => void downloadFile(entry)} title={`${entry.name} · ${formatBytes(entry.size)}`}>
              {ROLE_LABEL[entry.role] ?? entry.name}
            </HubButton>
          ))}
          {pkg.modelAssetId && (
            <HubButton variant="text" onClick={() => onUseModel(pkg.modelAssetId!)}>
              Deploy the model with the new builder
            </HubButton>
          )}
        </div>
      </Card>
      <Callout tone="neutral">Packages are made by the Build package step of a pipeline and kept in this browser&apos;s storage. To change the page, deploy the model here.</Callout>
    </div>
  );
}
