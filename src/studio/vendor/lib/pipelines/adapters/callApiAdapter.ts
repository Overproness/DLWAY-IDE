// Reads a table from a web API — a REST service, a SharePoint list through Microsoft Graph, a rates feed that wants a key — described by a connector (lib/connectors: the address, how to sign in, how the records are paged and
// where they are in the answer) and publishes it as the next version of a dataset, a snapshot that refreshes itself. The connector is part of the step, so the pipeline carries everything needed to ask; the values the connector
// asks for (a city, a date) are the step's settings, and a secret one (an API key, a token) is the NAME of a secret kept in this browser (lib/pipelines/data/secrets.ts): the pipeline holds the name, never the value.
//
// Each run asks again and compares the rows with what the last SUCCESSFUL run delivered: the same rows add no version and, by default, end the step without an output so what depends on it is skipped.
//
// Honest limits: it runs in the browser, so the server has to allow cross-origin reads (a service meant for browsers does; one that is not asks for a server in between, which this step does not have); a sign-in that needs a
// person at a screen (an OAuth consent) is not possible — a token the person already holds goes in as a secret; the rows are held in memory (at most a million); nothing runs while Studio is closed.
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { connectorProblems, ConnectorError, type ConnectorDefinition } from "@/lib/connectors/definition";
import { resolveParams, runConnectorTable, type ParamValues } from "@/lib/connectors/runtime";
import { dataFrameToCsv } from "@/lib/dataHub/transform/dataFrameToCsv";
import { deliverFrame, deliverUnchanged, MAX_DELIVERED_ROWS } from "../data/deliverFile";
import { readSecret } from "../data/secrets";
import { lastCommittedWatermark } from "../runs/watermark";
import { callApiAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface CallApiAdapterConfig {
  projectId: string;
  /** The connector: what the API is and how to read it. */
  connector: ConnectorDefinition;
  /** The table of the connector to read. */
  table: string;
  /** The values for the connector's parameters (a secret one is not here: see `secrets`). */
  params?: Record<string, string | number | boolean>;
  /** The connector's secret parameters, by name, and the name of the secret kept in this browser that gives each. */
  secrets?: Record<string, string>;
  /** The most records to read; the rest is left. Defaults to the connector's own limit. */
  maxRecords?: number;
  whenUnchanged?: "skip" | "pass";
  restartToken?: number;
  output?: DatasetOutputPolicy;
}

export const callApiSignature = (config: Pick<CallApiAdapterConfig, "connector" | "table" | "params" | "secrets" | "maxRecords" | "restartToken">): string =>
  JSON.stringify({ connector: config.connector.id, version: config.connector.version, table: config.table, params: config.params ?? {}, secrets: config.secrets ?? {}, max: config.maxRecords ?? null, restart: config.restartToken ?? 0 });

/** What is wrong with the step's settings, as sentences: a connector that is not valid, a table it does not have, a secret parameter given as a plain value, one with no secret named. */
export function callApiProblems(config: Pick<CallApiAdapterConfig, "connector" | "table" | "params" | "secrets">): string[] {
  const problems = connectorProblems(config.connector);
  if (problems.length > 0) return problems;
  const out: string[] = [];
  if (!config.connector.tables.some((t) => t.name === config.table)) out.push(`The connector has no table called “${config.table}”.`);
  for (const p of config.connector.params ?? []) {
    if (p.type === "secret") {
      if (config.params && p.name in config.params) out.push(`“${p.label ?? p.name}” is a secret: give the name of a stored secret, not the value.`);
      else if (p.required !== false && !config.secrets?.[p.name]) out.push(`Name the secret that holds “${p.label ?? p.name}”.`);
    }
  }
  for (const name of Object.keys(config.params ?? {})) if (!(config.connector.params ?? []).some((p) => p.name === name)) out.push(`The connector has no parameter “${name}”.`);
  return out;
}

export const callApiAdapter: OperationAdapter<CallApiAdapterConfig> = {
  operationId: "data.callApi",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  // The rows come from the API and are published as they are: nothing here needs DuckDB.
  usesEngine: false,
  control: { role: "optional" },
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // What it returns depends on the service right now.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: CallApiAdapterConfig): Promise<ValidateResult> {
    const parsed = callApiAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const problems = callApiProblems(config);
    return problems.length > 0 ? { ok: false, issues: problems.map((message) => ({ severity: "error" as const, message })) } : { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<CallApiAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const problems = callApiProblems(config);
    if (problems.length > 0) return fail(problems[0]);
    const given: ParamValues = { ...(config.params ?? {}) };
    for (const [param, secretName] of Object.entries(config.secrets ?? {})) {
      const value = await readSecret(config.projectId, secretName);
      if (value === undefined) return fail(`The secret “${secretName}” is not kept in this browser. Add it under the pipeline's secrets, then run again.`);
      given[param] = value;
    }
    try {
      resolveParams(config.connector, given);
    } catch (err) {
      return fail(err instanceof ConnectorError ? err.message : String(err));
    }
    const host = (() => {
      try {
        return new URL(config.connector.baseUrl.replace(/\{[^}]+\}/g, "x")).host;
      } catch {
        return config.connector.name;
      }
    })();
    ctx.onProgress?.(null, `Reading ${config.connector.name} (${config.table})…`);
    let read: Awaited<ReturnType<typeof runConnectorTable>>;
    try {
      const limit = Math.min(config.maxRecords ?? MAX_DELIVERED_ROWS, MAX_DELIVERED_ROWS);
      read = await runConnectorTable(config.connector, config.table, given, { maxRecords: limit, fetchImpl: ctx.runtimeServices?.fetch as typeof fetch | undefined, onPage: (page) => ctx.onProgress?.(null, `Page ${page.page}: ${page.records.toLocaleString()} records so far`) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fail(`${config.connector.name}: ${message}. If this is a cross-origin refusal, the service has to allow reads from a browser.`);
    }
    if (read.df.rowCount === 0) return fail(`${config.connector.name} (${config.table}) answered with no records.`);
    const contentHash = await hashBlob(new Blob([dataFrameToCsv(read.df)]));
    const signature = callApiSignature(config);
    const mark = await lastCommittedWatermark(config.projectId, ctx.definitionId, ctx.nodeId, ctx.runId);
    const sameSettings = !!mark && mark.signature === signature;
    if (mark && sameSettings && mark.contentHash === contentHash) return deliverUnchanged(ctx, { operationId: "data.callApi", source: host, mark });
    return deliverFrame(ctx, {
      operationId: "data.callApi",
      source: host,
      versionLabel: `Read from ${config.connector.name}`,
      df: read.df,
      defaultName: `${config.connector.name} · ${config.table}`,
      detail: `${read.records.toLocaleString()} records in ${read.pages} page${read.pages === 1 ? "" : "s"}`,
      why: !mark ? "First read" : !sameSettings ? "Settings changed" : "The rows changed",
      watermark: { signature, contentHash },
      diagnostics: read.stoppedBy && read.stoppedBy !== "done" ? [`Stopped early: ${read.stoppedBy}.`] : [],
    });
  },
};
