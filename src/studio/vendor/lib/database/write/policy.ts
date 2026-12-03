// How a saved database connection lets a pipeline WRITE to it. Reading and writing are different trusts: a connection can be good enough to read from and still not be one you
// want a scheduled run changing. So writing is off until you turn it on, per connection, and when you turn it on you choose how much a write has to prove before it happens —
// the way Claude Code lets you switch between asking for each action and trusting it:
//
//   off     No pipeline can write. The default.
//   ask     Each run that writes shows what it is about to do and waits for a click. Replacing a whole table escalates to typing its name.
//   typed   Every write needs the table's name typed out, so a click can't do it by accident.
//   dryrun  The write is first run for real inside a transaction and rolled back, and what it WOULD have done is shown (rows added, changed, removed). Only exactly those
//           rows can then be applied — the server refuses anything that wasn't previewed.
//   auto    No question, but only for the tables on the list and only up to the row limit. For unattended, scheduled runs.
//
// This file is shared: the server enforces it, and the browser reads it to know what to ask a person for. It decides nothing by itself about WHICH rows are written; it decides
// whether a write may happen and what evidence it must come with.

export const WRITE_MODES = ["off", "ask", "typed", "dryrun", "auto"] as const;
export type WriteMode = (typeof WRITE_MODES)[number];

export const WRITE_KINDS = ["append", "upsert", "replace"] as const;
/** append: add the rows. upsert: replace the row with the same key, add the rest. replace: empty the table and put these rows in. */
export type WriteKind = (typeof WRITE_KINDS)[number];

/** The engines a pipeline can write to. Others read only. */
export const WRITE_ENGINES = ["postgres", "mysql", "mssql"] as const;
export type WriteEngine = (typeof WRITE_ENGINES)[number];

export function canWriteTo(engine: string): engine is WriteEngine {
  return (WRITE_ENGINES as readonly string[]).includes(engine);
}

export interface WritePolicy {
  mode: WriteMode;
  /** The tables a pipeline may write to ("orders" for any schema, or "sales.orders"). Empty: any table — except in auto mode, which needs the list. */
  tables: string[];
  /** The most rows one write may carry. */
  maxRows: number;
}

export const DEFAULT_WRITE_MAX_ROWS = 20_000;
/** A write travels as one request and one transaction; past this it would have to be staged, which isn't built. */
export const MAX_WRITE_ROWS = 200_000;

/** Rows × columns in one write. Row count alone isn't a bound: 200,000 rows of 500 columns would be 100 million values in one request. */
export const MAX_WRITE_CELLS = 5_000_000;
/** The most a write request's body may be, declared up front, so an oversized one is refused before it is read. */
export const MAX_WRITE_BODY_BYTES = 64 * 1024 * 1024;

export const DEFAULT_WRITE_POLICY: WritePolicy = { mode: "off", tables: [], maxRows: DEFAULT_WRITE_MAX_ROWS };

/** What a person sees for each mode. */
export const WRITE_MODE_INFO: Record<WriteMode, { label: string; summary: string }> = {
  off: { label: "Off", summary: "Pipelines can read from this connection but never write to it." },
  ask: { label: "Ask each time", summary: "A run that writes stops and shows what it is about to do. You approve it with a click; replacing a whole table makes you type the table's name." },
  typed: { label: "Type to confirm", summary: "Every write needs the table's name typed out, so it can't be approved by accident." },
  dryrun: {
    label: "Dry run first",
    summary: "The write is tried inside a transaction and rolled back, and you see exactly what it would add, change and remove. Only those rows can then be applied.",
  },
  auto: { label: "Auto", summary: "Writes without asking, only to the tables you list, only up to the row limit. For scheduled runs that nobody is watching." },
};

/** Whatever arrives as a policy (a database document, a request body) as one that can be trusted to have the right shape. */
export function normalizeWritePolicy(raw: unknown): WritePolicy {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof WritePolicy, unknown>>;
  const mode = (WRITE_MODES as readonly unknown[]).includes(value.mode) ? (value.mode as WriteMode) : "off";
  const seen = new Set<string>();
  const tables: string[] = [];
  for (const entry of Array.isArray(value.tables) ? value.tables : []) {
    if (typeof entry !== "string") continue;
    const name = entry.trim().slice(0, 300);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    tables.push(name);
    if (tables.length >= 50) break;
  }
  const rows = Math.floor(Number(value.maxRows));
  const maxRows = Number.isFinite(rows) && rows >= 1 ? Math.min(rows, MAX_WRITE_ROWS) : DEFAULT_WRITE_MAX_ROWS;
  return { mode, tables, maxRows };
}

/** The table a write names. For Postgres and SQL Server `schema` is the schema; for MySQL it is the database. */
export interface WriteTarget {
  schema?: string;
  name: string;
}

/** How a table is written, and what has to be typed to confirm a write to it. */
export function confirmationText(target: WriteTarget): string {
  return target.schema ? `${target.schema}.${target.name}` : target.name;
}

/** Whether the list of tables lets this one through. An empty list lets every table through. */
export function tableListed(tables: string[], target: WriteTarget): boolean {
  if (tables.length === 0) return true;
  const full = confirmationText(target).toLowerCase();
  const bare = target.name.toLowerCase();
  return tables.some((entry) => {
    const wanted = entry.toLowerCase();
    return wanted === full || wanted === bare;
  });
}

/** What a write has to be accompanied by before it may happen. */
export type WriteRequirement = "ask" | "typed" | "dryrun";

export type WriteApproval = { kind: "ask" } | { kind: "typed"; typed: string } | { kind: "dryrun"; fingerprint: string };

export type WriteDecision = { allowed: true; requirement: WriteRequirement | null } | { allowed: false; reason: string };

/** Whether a write of this kind to this table may go ahead under the policy, and the evidence it needs. */
export function decideWrite(policy: WritePolicy, write: { kind: WriteKind; target: WriteTarget; rows: number }): WriteDecision {
  if (policy.mode === "off") return { allowed: false, reason: "Writing is off for this connection. Turn it on in Data Hub → Database connections → Pipeline writes." };
  if (!tableListed(policy.tables, write.target)) return { allowed: false, reason: `"${confirmationText(write.target)}" isn't on this connection's list of tables a pipeline may write to.` };
  if (write.rows > policy.maxRows)
    return { allowed: false, reason: `This write has ${write.rows.toLocaleString()} rows; this connection allows up to ${policy.maxRows.toLocaleString()} in one write.` };
  switch (policy.mode) {
    case "auto":
      // Writing without asking is only for tables that were named; an empty list would mean every table.
      if (policy.tables.length === 0) return { allowed: false, reason: "Auto mode needs the list of tables it may write to. Add them in the connection's pipeline-write settings." };
      return { allowed: true, requirement: null };
    case "dryrun":
      return { allowed: true, requirement: "dryrun" };
    case "typed":
      return { allowed: true, requirement: "typed" };
    case "ask":
      // Emptying a table and refilling it is the one write that can't be undone by writing again.
      return { allowed: true, requirement: write.kind === "replace" ? "typed" : "ask" };
  }
}

/** Why the evidence that came with a write doesn't satisfy what it needs, or null when it does. `dryRunSeen` is whether the server has this exact write's preview on record. */
export function approvalProblem(requirement: WriteRequirement, approval: WriteApproval | undefined, check: { target: WriteTarget; fingerprint: string; dryRunSeen: boolean }): string | null {
  if (!approval) return "This write needs an approval.";
  const typedOk = approval.kind === "typed" && approval.typed === confirmationText(check.target);
  const dryRunOk = approval.kind === "dryrun" && approval.fingerprint === check.fingerprint && check.dryRunSeen;
  switch (requirement) {
    case "ask":
      // A stronger approval covers a weaker requirement.
      return approval.kind === "ask" || typedOk || dryRunOk ? null : "This write needs an approval.";
    case "typed":
      return typedOk ? null : `The table's name wasn't typed correctly. It is "${confirmationText(check.target)}".`;
    case "dryrun":
      if (approval.kind !== "dryrun") return "This connection needs a dry run first: the exact rows have to be previewed before they can be applied.";
      if (approval.fingerprint !== check.fingerprint) return "These rows aren't the ones that were previewed. Run the dry run again.";
      return check.dryRunSeen ? null : "The preview has expired or was never made. Run the dry run again.";
  }
}
