import { z } from "zod";
import type { AiFeature, EffectiveAiPolicy } from "../policy";
import type { ArtifactReference } from "@/lib/pipelines/types";
import type { ProjectAsset } from "@/lib/project-store";
import type { DashboardDocument } from "@/lib/dashboard-store";
import type { Dataset } from "@/lib/dataHub/model/types";

export const agentStepSchema = z.object({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/),
  title: z.string().min(1).max(200), capability: z.string().min(1).max(150),
  inputJson: z.string().max(200000), dependsOn: z.array(z.string()).max(100),
}).strict();
export const agentPlanSchema = z.object({
  version: z.literal(1), title: z.string().min(1).max(200), summary: z.string().max(5000),
  assumptions: z.array(z.string().max(1000)).max(30), limitations: z.array(z.string().max(1000)).max(30),
  deliverables: z.array(z.string().max(300)).max(30), steps: z.array(agentStepSchema).min(1).max(100),
}).strict();
export type AgentStep = z.infer<typeof agentStepSchema>;
export type AgentPlan = z.infer<typeof agentPlanSchema>;
export const agentTurnSchema = z.object({
  kind: z.enum(["discover", "clarify", "plan", "message"]), message: z.string().max(12000),
  questions: z.array(z.string().max(1000)).max(5),
  discoveries: z.array(agentStepSchema).max(5), plan: agentPlanSchema.nullable(),
}).strict();
export type AgentTurn = z.infer<typeof agentTurnSchema>;
export interface AgentArtifact { label: string; module: string; assetId?: string; path?: string; versionId?: string; kind?: string; }
export interface CapabilityResult { outputs: Record<string, unknown>; artifacts?: AgentArtifact[]; summary: string; writtenRevisions?: Record<string, string>; }
export interface CapabilityContext {
  projectId: string; runId: string; stepId: string; idempotencyKey: string; policy: EffectiveAiPolicy;
  signal: AbortSignal; progress(message: string): void;
  recordJob(jobId: string, cancellable: boolean): Promise<void>;
  recordFileChange?(path: string, before: string | null, after: string): Promise<void>;
}
export interface StudioCapability {
  id: string; domain: string; title: string; description: string;
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType<CapabilityResult>;
  feature?: AiFeature;
  effects: "read" | "artifact" | "execution" | "external" | "code";
  network: "none" | "configured" | "external";
  heavy?: boolean; cancellable: boolean; retryable: boolean;
  available?: (policy: EffectiveAiPolicy) => string | null;
  destinations?: (input: Record<string, unknown>) => string[];
  execute(input: Record<string, unknown>, context: CapabilityContext): Promise<CapabilityResult>;
}
export type AgentRunStatus = "planning" | "awaiting_approval" | "running" | "paused" | "interrupted" | "completed" | "partially_completed" | "failed" | "cancelled";
export interface AgentStepRun {
  id: string; status: "pending" | "running" | "completed" | "failed" | "blocked" | "needs_reconciliation";
  attempts: number; result?: CapabilityResult; error?: string; jobId?: string; cancellable?: boolean;
  startedAt?: number; endedAt?: number;
  transient?: boolean;
  checkpoint?: { before: ProjectAsset[]; beforeDatasets?: Dataset[]; datasetAfter?: Record<string, string>; ownedAfter?: Record<string, string>; files?: { path: string; before: string | null; afterHash: string }[]; pipeline?: { id: string; hash: string }; dashboardBefore?: DashboardDocument | null; dashboardAfterHash?: string; reverted?: boolean };
}
export interface AgentApproval {
  id: string; planHash: string; policyVersion: string; approvedAt: number; expiresAt: number;
  connectionHash?: string;
  capabilities: string[]; destinations: string[]; revoked?: boolean;
}
export interface AgentMessage { role: "user" | "assistant"; text: string; at: number; }
export interface AgentRun {
  id: string; projectId: string; sessionId: string; version: 1; status: AgentRunStatus;
  messages: AgentMessage[]; attachments: string[]; plan: AgentPlan | null; planHash?: string;
  inputRevisions: Record<string, string>; writtenRevisions?: Record<string, string>; approval?: AgentApproval;
  steps: Record<string, AgentStepRun>; artifacts: AgentArtifact[]; error?: string;
  usage: { requests: number; tokens: number; costUsd: number | null };
  createdAt: number; updatedAt: number; fencingToken?: number;
}
export interface AgentEvent { runId: string; projectId: string; sequence: number; at: number; type: string; stepId?: string; message: string; }
export interface AgentSession { id: string; projectId: string; title: string; createdAt: number; updatedAt: number; }
export type PipelineInputs = Record<string, ArtifactReference>;
