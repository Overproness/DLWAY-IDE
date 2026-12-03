// The offline copilot's loop, for what the typed-command grammar did not understand: ask the model on this computer for edits, check what it says, and turn them into a proposal
// like any other. One repair attempt in all (the agent's existing limit): when the model's answer cannot be used, or the edit would break the model, it is told why once.
// Nothing here changes the canvas; the result goes to the command bar, which shows it and waits for Apply.

import { LocalModelError, chatStructured, type LocalCall, type StructuredAnswer, type StructuredRequest } from "@/lib/ai/local/client";
import { MODEL_COMMAND_SCHEMA, modelPrompt, readModelAnswer } from "@/lib/ai/canvas/modelCommands";
import type { CanvasCommand, CanvasLayer, Vocabulary } from "@/lib/ai/canvas/commands";
import { proposeCommands, type Proposal, type ProposalContext } from "./canvasProposal";
import type { ModelGraph } from "./types";

export interface LocalCopilotInput extends Omit<LocalCall, "origin"> {
  origin: string;
  model: string;
  request: string;
  graph: ModelGraph;
  layers: readonly CanvasLayer[];
  vocabulary: Vocabulary;
  /** The canvas as text (canvasDescribe.ts). */
  canvasText: string;
  context?: ProposalContext;
  /** Answers in place of a server on this computer (the model in the browser), with the shape it should be held to. */
  chat?: (request: StructuredRequest) => Promise<StructuredAnswer>;
  schema?: Record<string, unknown>;
}

export type LocalCopilotResult =
  | { status: "proposal"; commands: CanvasCommand[]; proposal: Proposal; reply?: string; repaired: boolean }
  /** The model chose not to edit: its own words, to be shown as the model's. */
  | { status: "reply"; text: string }
  | { status: "failed"; reason: string };

export async function askLocalModel(input: LocalCopilotInput): Promise<LocalCopilotResult> {
  const { origin, model, graph, layers, vocabulary } = input;
  const call: LocalCall = { origin, signal: input.signal, fetch: input.fetch, timeoutMs: input.timeoutMs };
  const prompt = modelPrompt(input.canvasText, input.request, layers, vocabulary);
  const base = { model, system: prompt.system, user: prompt.user, schema: input.schema ?? (MODEL_COMMAND_SCHEMA as unknown as Record<string, unknown>), schemaName: "canvas_edits", maxTokens: 700 };
  const chat = input.chat ?? ((request: StructuredRequest) => chatStructured(call, request));

  try {
    let answer = await chat(base);
    let repaired = false;
    for (;;) {
      const read = readModelAnswer(answer.json, layers, vocabulary);
      if (read.status === "reply") return { status: "reply", text: read.text };
      let problem: string | null = null;
      if (read.status === "invalid") {
        problem = read.problems.join(" ");
      } else {
        const outcome = proposeCommands(graph, read.commands, input.context);
        if (outcome.ok) return { status: "proposal", commands: read.commands, proposal: outcome.proposal, ...(read.reply ? { reply: read.reply } : {}), repaired };
        problem = outcome.reason;
      }
      if (repaired) return { status: "failed", reason: `The model's answer could not be used, even after a second try: ${problem}` };
      repaired = true;
      answer = await chat({ ...base, repair: { previous: answer.raw, problems: problem } });
    }
  } catch (error) {
    if (error instanceof LocalModelError) return { status: "failed", reason: error.message };
    throw error;
  }
}
