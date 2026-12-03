import { scalarSchema, architectureSchema, completeArchitecture } from "../schemas";
import { newId } from "../hash";
import { resolveConfig } from "../config/resolve";
import { canonicalReportedValue } from '../config/reported';
import { markImageReadings } from './ocrReview';
import type { ResearchSession, PaperDocument, ExtractionRecord, ResearchSpec, Experiment, CandidateFact, GenerationTarget } from "../types";

export function selectSourceCandidate(experiment: Experiment, candidate: CandidateFact): Experiment {
  if (candidate.path.startsWith('structure.')) {
    const architecture = structuredClone(experiment.architecture);
    const path = candidate.path.slice('structure.'.length);
    const value = JSON.parse(String(candidate.value));
    if (path.startsWith('operation.')) {
      const operation = architecture.operations.find(op => op.id === path.slice('operation.'.length));
      if (!operation) throw new Error('The selected operation is unavailable.');
      Object.assign(operation, value, { evidence: candidate.evidence });
    } else Object.assign(architecture, { [path]: value });
    return { ...experiment, architecture: architectureSchema.parse(architecture) };
  }
  const parameter = experiment.parameters[candidate.path];
  if (!parameter || parameter.status === 'blocking') throw new Error('This reported field needs a verified compiler mapping. It cannot be silently ignored.');
  return { ...experiment, parameters: { ...experiment.parameters, [candidate.path]: { ...parameter, effectiveValue: canonicalReportedValue(candidate.path, candidate.value), origin: 'reported', status: 'accepted', evidence: candidate.evidence } } };
}
export function reconcile(session: ResearchSession, documents: PaperDocument[], records: ExtractionRecord[], target: GenerationTarget, previous?: ResearchSpec): ResearchSpec {
  const included = session.assignments.filter(a => a.included); const primary = included.filter(a => a.role === "primary");
  if (session.mode !== "reproduce") throw new Error("Comparison/hybrid generation is an extension. Select one primary reproduction experiment.");
  if (primary.length !== 1) throw new Error("Select exactly one primary paper before analysis.");
  const primaryId = primary[0].documentId;
  const eligible = new Set(included.filter(a => a.role === "primary" || (a.role === "supplement" && a.parentId === primaryId)).map(a => a.documentId));
  const primaryRecords = records.filter(r => r.documentId === primaryId);
  const architectureRecords = primaryRecords.filter(r => r.stage === "architecture");
  const extracted = new Map<string, ExtractionRecord["data"]["experiments"][number]>();
  for (const record of [...primaryRecords.filter(r => r.stage === "inventory"), ...architectureRecords]) for (const exp of record.data.experiments) {
    const old = extracted.get(exp.id); extracted.set(exp.id, { ...old, ...exp, title: exp.title || old?.title || '', datasetName: exp.datasetName || old?.datasetName || '', datasetVersion: exp.datasetVersion || old?.datasetVersion || '', protocol: exp.protocol || old?.protocol || '', preprocessing: exp.preprocessing || old?.preprocessing || '', outputId: exp.outputId || old?.outputId || '', operations: [...new Map([...(old?.operations ?? []), ...exp.operations].map(op => [op.id, op])).values()], inputShape: exp.inputShape.length ? exp.inputShape : old?.inputShape ?? [] });
  }
  for (const record of primaryRecords.filter(r => !['inventory', 'architecture'].includes(r.stage))) for (const exp of record.data.experiments) {
    // A later stage may also give the input size the pages about layers did not.
    const old = extracted.get(exp.id); if (old) extracted.set(exp.id, { ...old, datasetName: exp.datasetName || old.datasetName, datasetVersion: exp.datasetVersion || old.datasetVersion, protocol: exp.protocol || old.protocol, preprocessing: exp.preprocessing || old.preprocessing, ...(!old.inputShape.length && exp.inputShape.length ? { inputShape: exp.inputShape, layout: exp.layout } : {}) });
  }
  // A supplement may complete the same explicitly associated experiment. Primary claims win
  // until their competing values have been reviewed; another paper's experiment is never added.
  for (const record of records.filter(r => eligible.has(r.documentId) && r.documentId !== primaryId && r.stage === 'architecture')) for (const exp of record.data.experiments) {
    const old = extracted.get(exp.id); if (!old) continue;
    const operations = new Map(old.operations.map(op => [op.id, op]));
    for (const op of exp.operations) {
      const existing = operations.get(op.id);
      if (!existing) operations.set(op.id, op);
      else operations.set(op.id, { ...existing, params: [...new Map([...op.params, ...existing.params].map(param => [param.name, param])).values()] });
    }
    extracted.set(exp.id, { ...old, operations: [...operations.values()], inputShape: old.inputShape.length ? old.inputShape : exp.inputShape, outputId: old.outputId || exp.outputId });
  }
  if (!extracted.size) throw new Error("No experiment was extracted. Inspect source text and provider diagnostics.");
  const conflicts: ResearchSpec["conflicts"] = [];
  const experiments: Experiment[] = [];
  // Experiments whose network is complete come first, so that the one selected can be built. The others are kept: what else was read of them is worth reviewing.
  for (const extractedExp of [...extracted.values()].sort((a, b) => Number(completeArchitecture(b)) - Number(completeArchitecture(a)))) {
    let experiment: Experiment = { id: extractedExp.id, title: extractedExp.title, task: extractedExp.task, sourceDocumentId: primaryId, architecture: { inputShape: extractedExp.inputShape, layout: extractedExp.layout, outputId: extractedExp.outputId, output: extractedExp.output, operations: extractedExp.operations.map(op => ({ id: op.id, kind: op.kind, inputs: op.inputs, params: Object.fromEntries(op.params.map(param => [param.name, scalarSchema.parse(JSON.parse(param.valueJson))])), evidence: op.evidence })) }, parameters: {}, dataset: { name: extractedExp.datasetName, version: extractedExp.datasetVersion, protocol: extractedExp.protocol, preprocessing: extractedExp.preprocessing }, metrics: [] };
    const candidates = records.filter(r => eligible.has(r.documentId)).flatMap(record => record.data.facts.filter(fact => fact.experimentId === experiment.id).map((fact, index): CandidateFact => ({ id: `${record.id}-${index}`, experimentId: fact.experimentId, path: fact.path, value: scalarSchema.parse(JSON.parse(fact.valueJson)), unit: fact.unit, evidence: fact.evidence })));
    // Augmentation DLWAY does not implement has no setting to take: it is kept in the paper's words beside the preprocessing, where the comparison reads it (and finds it differs).
    const others = [...new Set(candidates.filter(c => c.path === "augmentOther").map(c => String(c.value).replace(/[;.]+/g, " ").trim()).filter(Boolean))];
    if (others.length) experiment.dataset = { ...experiment.dataset, preprocessing: [experiment.dataset.preprocessing, ...others.map(other => `other augmentation: ${other}`)].filter(Boolean).join("; ").slice(0, 2000) };
    // Flips and crops are settings of picture experiments only: a stray one elsewhere would block generation over nothing.
    for (let i = candidates.length - 1; i >= 0; i--) if (candidates[i].path === "augmentOther" || (experiment.task !== "image_classification" && /^augment(Flip|Crop)$/.test(candidates[i].path))) candidates.splice(i, 1);
    // Architecture parameters are sourced claims too; promote their evidence into the same registry.
    for (const op of experiment.architecture.operations) for (const [key, value] of Object.entries(op.params)) if (op.evidence.length) candidates.push({ id: `${primaryId}-${op.id}-${key}`, experimentId: experiment.id, path: `model.${op.id}.${key}`, value, unit: "", evidence: op.evidence });
    for (const record of records.filter(r => eligible.has(r.documentId) && r.stage === 'architecture')) for (const exp of record.data.experiments.filter(e => e.id === experiment.id)) for (const op of exp.operations) for (const param of op.params) if (op.evidence.length) candidates.push({ id: record.id + ':' + op.id + ':' + param.name, experimentId: experiment.id, path: 'model.' + op.id + '.' + param.name, value: scalarSchema.parse(JSON.parse(param.valueJson)), unit: '', evidence: op.evidence });
    // An incomplete network has no estimator to configure yet, so it takes the network settings whatever its family.
    const { provenance } = resolveConfig(experiment, !completeArchitecture(experiment.architecture) ? 'pytorch' : experiment.task === 'classical_classification' ? 'sklearn' : target); experiment = { ...experiment, parameters: provenance };
    for (const path of new Set(candidates.map(c => c.path))) {
      const facts = candidates.filter(c => c.path === path), distinct = new Set(facts.map(fact => JSON.stringify(canonicalReportedValue(path, fact.value))));
      const existing = previous?.experiments.find(e => e.id === experiment.id)?.parameters[path];
      if (!experiment.parameters[path]) {
        experiment.parameters[path] = { effectiveValue: facts[0].value, origin: 'reported', status: 'blocking', reportedCandidates: facts, evidence: facts.flatMap(f => f.evidence), defaultRule: null, derivation: null, overrides: [] };
        continue;
      }
      const effectiveValue = canonicalReportedValue(path, facts[0].value);
      experiment.parameters[path] = { ...experiment.parameters[path], effectiveValue, origin: "reported", reportedCandidates: facts, evidence: facts.flatMap(fact => fact.evidence), defaultRule: null, derivation: JSON.stringify(effectiveValue) !== JSON.stringify(facts[0].value) ? { formula: 'Equivalent reported spelling converted to the typed runtime value; original candidates retained.', inputs: ['reportedCandidates'] } : null, status: distinct.size > 1 ? "conflict" : "accepted" };
      if (distinct.size > 1) {
        const prior = previous?.conflicts.find(c => c.experimentId === experiment.id && c.path === path && c.resolvedAt);
        const selected = prior?.candidates.find(c => c.id === prior.selectedCandidateId);
        const current = selected && facts.find(f => JSON.stringify(f.value) === JSON.stringify(selected.value) && JSON.stringify(f.evidence) === JSON.stringify(selected.evidence));
        if (current) experiment = selectSourceCandidate(experiment, current);
        conflicts.push({ id: `${experiment.id}:${path}`, experimentId: experiment.id, path, candidates: facts, severity: "blocking", selectedCandidateId: current ? current.id : null, userValue: null, reason: current ? 'Preserved reviewed source choice.' : "Sources report incompatible values for this experiment.", resolvedAt: current ? prior!.resolvedAt : null });
      }
      if (existing?.origin === "user-override") experiment.parameters[path] = { ...experiment.parameters[path], effectiveValue: existing.effectiveValue, origin: existing.origin, overrides: existing.overrides, status: "accepted" };
    }
    // Ordinary omitted parameters can keep a previous deliberate user override across reanalysis.
    for (const [path, value] of Object.entries(previous?.experiments.find(e => e.id === experiment.id)?.parameters ?? {})) if (value.origin === "user-override" && experiment.parameters[path]) experiment.parameters[path] = { ...experiment.parameters[path], effectiveValue: value.effectiveValue, origin: value.origin, overrides: value.overrides, status: "accepted" };
    const structure = new Map<string, CandidateFact[]>();
    for (const record of records.filter(r => eligible.has(r.documentId) && r.stage === 'architecture')) for (const exp of record.data.experiments.filter(e => e.id === experiment.id && e.operations.length)) {
      const evidence = exp.operations.flatMap(op => op.evidence);
      const claims = { inputShape: exp.inputShape, layout: exp.layout, output: exp.output, outputId: exp.outputId, ...Object.fromEntries(exp.operations.map(op => ['operation.' + op.id, { kind: op.kind, inputs: op.inputs }])) };
      for (const [path, value] of Object.entries(claims)) {
        if (Array.isArray(value) && !value.length || value === '') continue;
        const key = 'structure.' + path;
        const claim = { id: record.id + ':' + key, experimentId: experiment.id, path: key, value: JSON.stringify(value), unit: '', evidence };
        structure.set(key, [...(structure.get(key) ?? []), claim]);
      }
    }
    for (const [path, facts] of structure) if (new Set(facts.map(f => f.value)).size > 1) {
      const old = previous?.conflicts.find(c => c.experimentId === experiment.id && c.path === path && c.resolvedAt);
      const selected = old?.selectedCandidateId ? old.candidates.find(c => c.id === old.selectedCandidateId) : undefined;
      const current = selected ? facts.find(f => f.value === selected.value && JSON.stringify(f.evidence) === JSON.stringify(selected.evidence)) : undefined;
      if (current) experiment = selectSourceCandidate(experiment, current);
      conflicts.push({ id: experiment.id + ':' + path, experimentId: experiment.id, path, candidates: facts, severity: 'blocking', selectedCandidateId: current?.id ?? null, userValue: null, reason: 'Sources disagree on architecture structure. Select the evidenced claim before generation.', resolvedAt: current ? old!.resolvedAt : null });
    }
    experiments.push(markImageReadings(experiment, previous?.experiments.find(e => e.id === experiment.id)));
  }
  for (const conflict of conflicts) {
    const parameter = experiments.find(e => e.id === conflict.experimentId)?.parameters[conflict.path];
    if (parameter?.origin === 'user-override') { conflict.userValue = parameter.effectiveValue; conflict.resolvedAt = Date.now(); conflict.reason = 'Preserved explicit override across source reanalysis.'; }
  }
  if (!experiments.length) throw new Error("No experiment was extracted. Inspect source text and provider diagnostics.");
  // Variants made in DLWAY are the person's, not the paper's: reading the paper again keeps them while the experiment they vary is still there.
  for (const variant of previous?.experiments.filter(e => e.variantOf) ?? []) if (experiments.some(e => e.id === variant.variantOf) && !experiments.some(e => e.id === variant.id)) experiments.push(variant);
  const figures = records.filter(r => eligible.has(r.documentId)).flatMap(r => r.data.figures).filter(figure => figure.experimentIds.every(id => experiments.some(exp => exp.id === id))).map(figure => figure.kind === 'learning_curve' && ['mean loss', 'mean_loss'].includes(figure.metric.name.toLowerCase()) ? { ...figure, metric: { ...figure.metric, name: 'loss' } } : figure);
  // What was said by a model and left out of the records is said in Review, or the person would not know to look for it in the paper.
  const left = [...new Set(records.filter(r => eligible.has(r.documentId)).flatMap(r => r.data.diagnostics).filter(note => note.startsWith("Left out ")))];
  const leftOut = left.length > 20 ? [...left.slice(0, 20), `Left out ${left.length - 20} more values that the paper's lines did not hold.`] : left;
  return { schemaVersion: 1, id: newId("spec"),sessionId: session.id, projectId: session.projectId, revision: (previous?.revision ?? 0) + 1, hash: "", title: session.title, sources: included.map(a => { const doc = documents.find(d => d.id === a.documentId); if (!doc) throw new Error("An included source is missing."); return { documentId: doc.id, hash: doc.hash, title: doc.title, role: a.role, arxivId: doc.arxivId }; }), experiments, figures: [...new Map(figures.map(figure => [figure.id, figure])).values()].map(figure => { const accepted = previous?.figures.find(f => f.id === figure.id); return accepted ? { ...figure, ...accepted, evidence: figure.evidence, reported: figure.reported } : figure; }), conflicts, assumptions: experiments.flatMap(e => [...(completeArchitecture(e.architecture) ? [] : [`${e.id}/architecture: The network was not read completely (${[!e.architecture.inputShape.length && 'no input size', !e.architecture.operations.length && 'no layers'].filter(Boolean).join(', ') || 'no output'}). Generation is blocked.`]), ...Object.entries(e.parameters).filter(([, value]) => value.origin === "dlway-default" || value.status === 'blocking').map(([path, value]) => `${e.id}/${path}: ${value.status === 'blocking' ? 'Reported field has no verified executable mapping. Generation is blocked.' : value.defaultRule?.reason}`)]).concat(leftOut), createdAt: Date.now() };
}
