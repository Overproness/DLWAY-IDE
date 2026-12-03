import { getAISettings } from "@/lib/account-store";
import { researchTask } from "@/lib/ai/client";
import { AIError } from "@/lib/ai/errors";
import { extractionSchema, reportedExtractionSchema } from "../schemas";
import { mergeReported } from "../paper/facts";
import { loadPaperFacts, savePaperFacts } from "../paper/store";
import { fingerprint, newId } from "../hash";
import { listDocuments, listExtractions, listSpecs, saveExtraction, saveSpec, getSpec, updateSession, getSession, assertResearchOwner } from "../repository";
import { loadPages } from "../storage";
import { documentChunks, stageBatches, experimentsToAsk, bestNetworks, EXTRACTION_STAGES } from "./chunks";
import { isLocalEndpoint } from "./local";
import { validateExtractionEvidence, validateReportedEvidence } from "./evidence";
import { EXTRACTION_PROMPT_VERSION } from "./prompts/stages";
import { reconcile } from "../reconciliation/merge";
import type { GenerationTarget, ResearchSpec } from "../types";
export async function analyzeSession(sessionId: string, target: GenerationTarget, signal: AbortSignal, report: (message: string, done: number) => void, nonce = ""): Promise<ResearchSpec> {
  let session = await getSession(sessionId); assertResearchOwner(session.projectId);
  const initialAssignments = JSON.stringify(session.assignments); const previous = session.latestSpecId ? await getSpec(session.latestSpecId) : (await listSpecs(session.projectId)).filter(spec => spec.sessionId === session.id).sort((a, b) => b.revision - a.revision)[0];
  const documents = await listDocuments(session.projectId); const records = await listExtractions(sessionId); const acceptedRecords: typeof records = []; const settings = getAISettings();
  session = await updateSession(session, { state: "extracting", diagnostic: null }); let completed = 0;
  const local = isLocalEndpoint(settings.provider, settings.baseUrl);
  try {
    for (const assignment of session.assignments.filter(a => a.included).sort((a,b) => ({primary:0,supplement:1,reference:2,comparison:3}[a.role])-({primary:0,supplement:1,reference:2,comparison:3}[b.role]))) {
      const document = documents.find(d => d.id === assignment.documentId); if (!document) throw new Error("Included source is unavailable.");
      const pages = await loadPages(document), chunks = documentChunks(document, pages); if (!chunks.length) throw new Error(`${document.filename}: no readable text. Read its scanned pages with OCR, or supply the relevant page text, first.`);
      for (const stage of EXTRACTION_STAGES) for (const batch of stageBatches(chunks, stage, local)) {
        signal.throwIfAborted(); assertResearchOwner(session.projectId);
        const current = await getSession(sessionId); if (JSON.stringify(current.assignments) !== initialAssignments) throw new Error("Sources changed during extraction; review and reanalyze.");
        const key = await fingerprint({ document: document.hash, stage, chunks: batch, parser: document.parserVersion, prompt: EXTRACTION_PROMPT_VERSION, schema: 1, provider: settings.provider, model: settings.model, endpoint: settings.baseUrl, nonce });
        const cached = records.find(r => r.fingerprint === key);
        if (cached) { acceptedRecords.push(cached); report(`${document.filename} · ${stage} (cached)`, ++completed); continue; }
        report(`${document.filename} · ${stage}`, completed);
        const primaryDocumentId = session.assignments.find(a => a.role === 'primary' && a.included)?.documentId;
        const experiments = experimentsToAsk(acceptedRecords.filter(r => r.documentId === (assignment.role === 'supplement' ? primaryDocumentId : document.id)), stage, local);
        // Every network is read already: nothing left to ask of this batch.
        if (local && stage === "architecture" && !experiments.length && acceptedRecords.some(r => r.stage === "inventory")) continue;
        let result: Awaited<ReturnType<typeof researchTask>> | undefined;
        for (let attempt = 0; attempt <= 2; attempt++) {
          try { result = await researchTask(sessionId, stage, batch, experiments, signal); break; }
          catch (error) { if (!(error instanceof AIError) || !error.retryable || attempt === 2 || signal.aborted) throw error; await new Promise<void>((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(signal.reason); }; const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, Math.min(10000, error.retryAfterMs ?? 1000 * (attempt + 1))); signal.addEventListener("abort", abort, { once: true }); }); }
        }
        // The results stage answers in its own shape; its record carries the numbers beside an empty extraction, so everything that reads records still can.
        let extra: { data: ReturnType<typeof extractionSchema.parse>; reported?: ReturnType<typeof reportedExtractionSchema.parse>["results"] };
        if (stage === "results") {
          const reported = reportedExtractionSchema.parse(result!.data); validateReportedEvidence(reported, batch);
          extra = { data: { title: "", authors: [], experiments: [], facts: [], figures: [], diagnostics: reported.diagnostics }, reported: reported.results };
        } else {
          const data = extractionSchema.parse(result!.data); validateExtractionEvidence(data, batch);
          extra = { data };
        }
        const record = { id: newId("extraction"), projectId: session.projectId, sessionId, documentId: document.id, stage, fingerprint: key, ...extra, provider: settings.provider, model: settings.model, createdAt: Date.now() };
        await saveExtraction(record); records.push(record); acceptedRecords.push(record); report(`${document.filename} · ${stage} saved`, ++completed);
      }
    }
    session = await getSession(sessionId); const spec = await saveSpec(reconcile(session, documents, local ? bestNetworks(acceptedRecords) : acceptedRecords, target, previous));
    // The reported numbers are kept beside the specification, not in it: confirming one must not make the generated project out of date.
    await savePaperFacts(session.projectId, sessionId, mergeReported(await loadPaperFacts(session.projectId, sessionId), session, spec, acceptedRecords));
    await updateSession(session, { state: "review_required", latestSpecId: spec.id, selectedExperimentId: spec.experiments[0].id }); return spec;
  } catch (error) {
    session = await getSession(sessionId);
    if (getAISettings() && !signal.aborted) assertResearchOwner(session.projectId);
    await updateSession(session, { state: signal.aborted ? "cancelled" : error instanceof AIError && error.code === "BUDGET_EXCEEDED" ? "budget_stopped" : error instanceof AIError && ["AUTH_REQUIRED", "AWAITING_CREDENTIALS"].includes(error.code) ? "awaiting_credentials" : "failed", diagnostic: error instanceof Error ? error.message : "Extraction failed." }); throw error;
  }
}
