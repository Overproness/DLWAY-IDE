// A model as one HTML page, in one call: resolve its signature, build its bundle through the runtime that ships, and fold the
// bundle into a single file. This is what the pipeline's Build package step makes its page with, and what the Deployment screen
// will offer as "single-file web app", so both build, check and publish through the same code.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { buildBundle, type BuiltBundle } from "../bundle/build";
import { loadRuntimeFiles, type ReadRuntimeFile } from "../bundle/runtimeFiles";
import type { Tf } from "../runtime/prep";
import { resolveSignature } from "../signature/resolve";
import type { Finding, SignatureCorrections } from "../signature/types";
import { singleFileHtml } from "./singleFile";

/** The model cannot be built into a page, and why: what its signature could not tell. */
export class PageNotBuildable extends Error {
  constructor(readonly findings: Finding[]) {
    super(findings.filter((f) => f.severity === "blocking").map((f) => f.message).join(" "));
    this.name = "PageNotBuildable";
  }
}

export interface SingleFilePage {
  html: string;
  bundle: BuiltBundle;
  /** What the signature found that did not stop the build (warnings and notes). */
  findings: Finding[];
}

export interface BuildPageInput {
  artifact: ModelArtifactFile;
  /** What the model's project asset records about it. */
  metadata?: Record<string, unknown>;
  corrections?: SignatureCorrections;
  name?: string;
  /** What the web app shows (an app description). Absent: the starting page for the model. */
  app?: unknown;
  /** Reads the runtime's files. Defaults to fetching them from the Studio's own origin. */
  readRuntime?: ReadRuntimeFile;
  /** The TF.js to run the sample inputs with. Defaults to loading TF.js. */
  tf?: Tf;
}

export async function buildSingleFilePage(input: BuildPageInput): Promise<SingleFilePage> {
  const { signature, findings } = resolveSignature({ artifact: input.artifact, metadata: input.metadata, corrections: input.corrections });
  if (findings.some((f) => f.severity === "blocking")) throw new PageNotBuildable(findings);
  const runtime = await loadRuntimeFiles(input.readRuntime);
  const tf = input.tf ?? ((await import("@tensorflow/tfjs")) as Tf);
  const bundle = await buildBundle({ artifact: input.artifact, signature, name: input.name, app: input.app, runtime }, tf);
  return { html: singleFileHtml(bundle.name, bundle.files), bundle, findings };
}
