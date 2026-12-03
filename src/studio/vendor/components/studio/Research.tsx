"use client";

// Research — papers to an evidence-backed specification, an editable project and measured results.
//
// The view is one workspace per research session: a header, a rail of the five stages, the current
// stage, and an evidence reader that docks beside whichever stage asked for a source. State and
// every action live in research/useResearch.ts; each stage is its own file under research/.

import { useRef } from "react";
import { cn } from "@/lib/utils";
import { requestOpenView } from "@/lib/studioNavigation";
import { LoadingMessage } from "./datahub/ui/hub";
import { ConfigurationStage } from "./research/ConfigurationStage";
import { EvidenceReader } from "./research/EvidenceReader";
import { VisionDialog } from "./research/VisionDialog";
import { GenerateStage } from "./research/GenerateStage";
import { ResultsStage } from "./research/ResultsStage";
import { ReviewStage } from "./research/ReviewStage";
import { ActivityBar, Header, NoProject, Notices, StageRail, StartScreen } from "./research/shell";
import { SourcesStage } from "./research/SourcesStage";
import { useResearch, type ReaderRequest } from "./research/useResearch";
import { RemoteRuntimeDialog } from "./runtime/RemoteRuntimeDialog";

export function ResearchView({ projectId }: { projectId: string | null }) {
  if (!projectId) return <NoProject onOpenProjects={() => requestOpenView({ view: "projects" })} />;
  return <ResearchWorkspace projectId={projectId} />;
}

/** A new request remounts the reader, so it opens on that request's first cited span. */
function readerKey(request: ReaderRequest): string {
  return request.kind === "document"
    ? `document:${request.documentId}`
    : `evidence:${request.label}:${request.refs.map((ref) => `${ref.documentId}/${ref.blockId}/${ref.start}`).join(",")}`;
}

function ResearchWorkspace({ projectId }: { projectId: string }) {
  const r = useResearch(projectId);
  const specInput = useRef<HTMLInputElement>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const importSpec = () => specInput.current?.click();
  const importArchive = () => archiveInput.current?.click();
  const { stage, session, spec } = r;
  // Without a specification only Sources has anything to show.
  const shown = spec ? stage : "Sources";

  return (
    <div className="hub-surface relative flex h-full min-h-0 flex-col overflow-hidden text-foreground">
      {/* One picker each, shared by the header menu and the start screen. */}
      <input
        ref={specInput}
        type="file"
        accept=".json"
        aria-label="Import specification JSON"
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void r.importSpecFile(file);
        }}
      />
      <input
        ref={archiveInput}
        type="file"
        accept=".zip"
        aria-label="Import Research ZIP"
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void r.importArchive(file);
        }}
      />

      <Header r={r} onImportSpec={importSpec} onImportArchive={importArchive} />
      {session && <StageRail r={r} />}
      <Notices r={r} />

      <div className="relative flex min-h-0 flex-1">
        {/* A container, so the stages lay out by the width they have — narrower while the reader is docked. */}
        <main aria-label="Research" className={cn("@container min-w-0 flex-1 overflow-y-auto", !session && "flex flex-col")}>
          {!r.loaded ? (
            <LoadingMessage>Loading research…</LoadingMessage>
          ) : !session ? (
            <StartScreen r={r} onImportSpec={importSpec} onImportArchive={importArchive} />
          ) : shown === "Sources" ? (
            <SourcesStage r={r} />
          ) : shown === "Review" ? (
            <ReviewStage r={r} />
          ) : shown === "Configuration" ? (
            <ConfigurationStage r={r} />
          ) : shown === "Generate & run" ? (
            <GenerateStage r={r} />
          ) : (
            <ResultsStage r={r} />
          )}
        </main>
        {r.reader && <EvidenceReader key={readerKey(r.reader)} request={r.reader} documents={r.documents} onClose={r.closeReader} r={r} />}
      </div>

      <ActivityBar r={r} />
      <VisionDialog r={r} />
      <RemoteRuntimeDialog open={r.runtimeOpen} onOpenChange={r.setRuntimeOpen} />
    </div>
  );
}
