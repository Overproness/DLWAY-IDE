// The experiment card (M9, §4.1): one page of what an experiment is, each line with where its value came from: the paper, a supplement, a decision a person made, DLWAY's assumption,
// a reading that needs checking, or nothing at all. Made from the specification; no new extraction.

import { inferShapes } from "../generation/shapeInference";
import { parameterDefinitions } from "../config/definitions";
import type { EvidenceRef, Experiment, GenerationTarget, PaperFacts, ResearchSpec, ResolvedValue } from "../types";
import { answerOf, guessSplit, paperAugmentation, parameterCount } from "./compare";
import type { GenerationManifest } from "../types";
import { PdfDocument, textWidth, type PdfPage } from "@/lib/export/pdf";

export type CardStatus = "paper" | "supplement" | "decided" | "assumed" | "needs-review" | "missing";
export const CARD_STATUS_LABEL: Record<CardStatus, string> = { paper: "from the paper", supplement: "from a supplement", decided: "decided", assumed: "assumed", "needs-review": "needs review", missing: "missing" };

export interface CardRow {
  section: "Task" | "Data" | "Model" | "Training" | "Evaluation" | "Reported results";
  label: string;
  value: string;
  status: CardStatus;
  evidence: EvidenceRef[];
  note?: string;
}

const text = (value: unknown) => (Array.isArray(value) ? value.join(", ") : value === null || value === undefined || value === "" ? "not said" : String(value));

function statusOf(spec: ResearchSpec, value: ResolvedValue): CardStatus {
  if (value.status === "blocking" || value.status === "conflict") return "missing";
  if (value.status === "needs-review") return "needs-review";
  if (value.origin === "user-override") return "decided";
  if (value.origin === "dlway-default" || value.origin === "derived") return "assumed";
  const supplement = value.evidence.length > 0 && value.evidence.every((ref) => spec.sources.find((s) => s.documentId === ref.documentId)?.role === "supplement");
  return supplement ? "supplement" : "paper";
}

const TRAINING = new Set(["optimizer", "learningRate", "batchSize", "epochs", "momentum", "weightDecay", "beta1", "beta2", "epsilon", "scheduler", "scheduleStep", "scheduleGamma", "scheduleMilestones", "scheduleMinimum", "seed", "accumulationSteps", "gradientClip", "earlyStoppingPatience"]);
const EVALUATION = new Set(["averaging", "evaluationSplit", "validationFraction", "testFraction", "checkpointSelection"]);
const DATA = new Set(["normalization", "features", "label", "classOrder", "splitColumn", "dataPath", "shuffle"]);

export function experimentCard(spec: ResearchSpec, experiment: Experiment, facts: PaperFacts, target: GenerationTarget, generation: GenerationManifest | null): CardRow[] {
  const rows: CardRow[] = [];
  const stated = (section: CardRow["section"], label: string, value: string | null, note?: string) => rows.push({ section, label, value: value || "not said", status: value ? "paper" : "missing", evidence: [], note });
  rows.push({ section: "Task", label: "Task", value: experiment.task.replace(/_/g, " "), status: "paper", evidence: [] });
  rows.push({ section: "Task", label: "Input shape", value: experiment.architecture.inputShape.join(" × ") || "not read", status: experiment.architecture.inputShape.length ? "paper" : "missing", evidence: [] });
  stated("Data", "Dataset", [experiment.dataset.name, experiment.dataset.version].filter(Boolean).join(" "));
  const answer = answerOf(facts, experiment.id);
  const split = answer.split ?? guessSplit(experiment.dataset.protocol);
  rows.push({ section: "Data", label: "Split protocol", value: experiment.dataset.protocol || "not said", status: answer.split ? "decided" : experiment.dataset.protocol ? "paper" : "missing", evidence: [], note: split ? `read as: ${split}` : "not recognised: say which in Review" });
  stated("Data", "Preprocessing", experiment.dataset.preprocessing);
  const augmentation = answer.augmentation ?? paperAugmentation(experiment, experiment.dataset.preprocessing);
  rows.push({ section: "Data", label: "Augmentation", value: augmentation === null ? "not said" : augmentation.length === 0 ? "none" : augmentation.map((a) => a.replace(/^other:/, "")).join(", "), status: answer.augmentation ? "decided" : augmentation === null ? "missing" : "paper", evidence: [], note: augmentation?.some((a) => a.startsWith("other:")) ? "DLWAY applies random flips and pad-and-crop only: the rest of this is not done" : augmentation && augmentation.length > 0 ? "set in Configuration (random flip, random crop after zero padding)" : undefined });

  let layers = `${experiment.architecture.operations.length} operations`;
  try {
    const compiled = inferShapes(experiment.architecture, target);
    layers = compiled.operations.map((op) => op.operation.kind).join(", ");
  } catch {
    // an architecture this target cannot compile is shown as read
  }
  rows.push({ section: "Model", label: "Layers", value: experiment.architecture.operations.length ? layers : "not read", status: experiment.architecture.operations.length ? "paper" : "missing", evidence: experiment.architecture.operations.flatMap((op) => op.evidence).slice(0, 3) });
  const ours = parameterCount(generation);
  const theirs = answer.parameters;
  if (ours !== null || theirs !== null) {
    rows.push({
      section: "Model", label: "Parameters", status: theirs !== null ? "decided" : "assumed", evidence: [],
      value: [ours !== null ? `${ours.toLocaleString("en-US")} in the generated project` : null, theirs !== null ? `${theirs.toLocaleString("en-US")} in the paper` : null].filter(Boolean).join("; "),
      note: ours !== null && theirs !== null ? (Math.abs(ours - theirs) / theirs <= 0.01 ? "agree within 1%: the architecture was likely read right" : "differ by more than 1%: check the architecture") : undefined,
    });
  }

  const definitions = parameterDefinitions(experiment, target);
  for (const [path, value] of Object.entries(experiment.parameters)) {
    if (path.startsWith("model.")) continue;
    const section = TRAINING.has(path) ? "Training" : EVALUATION.has(path) ? "Evaluation" : DATA.has(path) ? "Data" : null;
    if (!section) continue;
    const definition = definitions.find((d) => d.id === path) as { label?: string } | undefined;
    rows.push({ section, label: definition?.label ?? path, value: text(value.effectiveValue), status: statusOf(spec, value), evidence: value.evidence, note: value.defaultRule?.reason });
  }
  for (const metric of experiment.metrics) rows.push({ section: "Evaluation", label: metric.name, value: `${metric.split}, ${metric.unit}, averaging ${metric.averaging}`, status: "paper", evidence: [] });

  const reported = facts.reported.filter((entry) => entry.experimentId === experiment.id && entry.status !== "rejected");
  if (reported.length === 0) rows.push({ section: "Reported results", label: "Reported results", value: "none found", status: "missing", evidence: [] });
  for (const entry of reported) {
    rows.push({
      section: "Reported results",
      label: `${entry.metric} (${entry.split})${entry.variant ? `, ${entry.variant}` : ""}`,
      value: `${entry.value}${entry.unit === "percent" ? "%" : ""}${entry.spread ? ` ± ${entry.spread.value} (${entry.spread.kind})` : ""}${entry.runs ? `, ${entry.aggregate} of ${entry.runs} runs` : ""}`,
      status: entry.status === "confirmed" ? (entry.origin === "user" ? "decided" : "paper") : "needs-review",
      evidence: entry.evidence,
      note: entry.conditions ?? undefined,
    });
  }
  const order = ["Task", "Data", "Model", "Training", "Evaluation", "Reported results"];
  return rows.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
}

/** Words of a text wrapped to a width; a word wider than the column is broken. */
function wrap(text: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.replace(/\s+/g, " ").trim().split(" ")) {
    while (textWidth(word, size, bold) > width) {
      let cut = word.length - 1;
      while (cut > 1 && textWidth(word.slice(0, cut), size, bold) > width) cut--;
      if (line) lines.push(line);
      lines.push(word.slice(0, cut));
      line = "";
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size, bold) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

/** The card as a printable page (more when it is long): field, value with its note, and where it came from. */
export function cardPdf(title: string, rows: CardRow[]): Uint8Array {
  const doc = new PdfDocument({ title: `Experiment card: ${title}`, subject: "Read from a research paper in DLWAY" });
  const margin = 48, width = doc.pageWidth - margin * 2, columns = [120, width - 120 - 100, 100];
  let page: PdfPage = doc.addPage();
  let y = margin + 14;
  const need = (height: number) => {
    if (y + height <= doc.pageHeight - margin) return;
    page = doc.addPage();
    y = margin + 14;
  };
  for (const line of wrap(title, width, 15, true)) {
    page.text(margin, y, line, { size: 15, bold: true });
    y += 19;
  }
  let section = "";
  for (const row of rows) {
    if (row.section !== section) {
      section = row.section;
      need(34);
      y += 8;
      page.text(margin, y, section, { size: 11.5, bold: true });
      page.line(margin, y + 4, margin + width, y + 4, { color: "#999999" });
      y += 17;
    }
    const cells = [wrap(row.label, columns[0] - 8, 9), wrap(`${row.value}${row.note ? ` (${row.note})` : ""}`, columns[1] - 8, 9), wrap(CARD_STATUS_LABEL[row.status], columns[2], 9)];
    const height = Math.max(...cells.map((c) => c.length)) * 11.5 + 3;
    need(Math.min(height, 200));
    for (let i = 0; i < Math.max(...cells.map((c) => c.length)); i++) {
      need(11.5);
      if (cells[0][i]) page.text(margin, y, cells[0][i], { size: 9, color: "#444444" });
      if (cells[1][i]) page.text(margin + columns[0], y, cells[1][i], { size: 9 });
      if (cells[2][i]) page.text(margin + columns[0] + columns[1], y, cells[2][i], { size: 9, color: "#666666" });
      y += 11.5;
    }
    y += 3;
  }
  return doc.save();
}

export function cardMarkdown(title: string, rows: CardRow[]): string {
  const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = [`# ${title}`, ""];
  let section = "";
  for (const row of rows) {
    if (row.section !== section) {
      section = row.section;
      lines.push("", `## ${section}`, "", "| Field | Value | Source |", "|---|---|---|");
    }
    lines.push(`| ${cell(row.label)} | ${cell(row.value)}${row.note ? ` (${cell(row.note)})` : ""} | ${CARD_STATUS_LABEL[row.status]} |`);
  }
  return `${lines.join("\n")}\n`;
}
