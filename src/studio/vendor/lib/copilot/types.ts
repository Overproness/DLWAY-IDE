/**
 * @module lib/copilot/types
 *
 * Central type definitions for the DLWAY Copilot agent system.
 *
 * Every other copilot module imports from here so that the type surface
 * area stays in one place and breaking changes are easy to audit.
 *
 * Organisation:
 *  1. Transcript blocks (UI rendering)
 *  2. Agent turn state
 *  3. Usage / cost tracking
 *  4. Diff types
 *  5. Todo types
 *  6. Permission types
 *  7. Tool types & context
 *  8. Bridge interfaces (Pyodide, hooks, MCP, subagents, notebooks)
 *  9. Session types
 * 10. Slash command types
 * 11. Usage types
 * 12. Settings types
 * 13. Hook configuration
 * 14. MCP server configuration
 * 15. Agent callbacks (loop → UI)
 */

// ═══════════════════════════════════════════════════════════════════════
// 1. Transcript blocks — one variant per visual element in the chat
// ═══════════════════════════════════════════════════════════════════════

/**
 * A single renderable block in the copilot transcript.
 *
 * The discriminant is `kind`; each variant carries only the data its
 * corresponding React component needs.
 */
export type TranscriptBlock =
  | TranscriptTextBlock
  | TranscriptThinkingBlock
  | TranscriptToolCallBlock
  | TranscriptFileChangeBlock
  | TranscriptImageBlock
  | TranscriptTodoUpdateBlock
  | TranscriptSubagentBlock
  | TranscriptTurnSummaryBlock;

/** Free-form markdown / text content streamed from the model. */
export interface TranscriptTextBlock {
  kind: "text";
  /** Accumulated text (may be partial while `streaming` is true). */
  text: string;
  /** `true` while the model is still producing tokens for this block. */
  streaming: boolean;
}

/** An extended-thinking summary block (collapsible in the UI). */
export interface TranscriptThinkingBlock {
  kind: "thinking";
  /** Brief summary of the thinking trace shown to the user. */
  summary: string;
  /** Whether the block is currently collapsed in the UI. */
  collapsed: boolean;
}

/** A tool invocation and its result. */
export interface TranscriptToolCallBlock {
  kind: "tool_call";
  /** Unique ID matching the Anthropic `tool_use` block. */
  id: string;
  /** Tool name (e.g. `"file_read"`, `"python_exec"`). */
  name: string;
  /** Raw JSON input sent to the tool. */
  input: unknown;
  /** Lifecycle status of this tool call. */
  status:
    | "pending"
    | "awaiting_approval"
    | "running"
    | "done"
    | "error"
    | "rejected";
  /** Short preview of the tool result (truncated for the UI). */
  resultPreview?: string;
  /** Wall-clock execution time in milliseconds. */
  durationMs?: number;
}

/** A file-change block rendered as a diff view. */
export interface TranscriptFileChangeBlock {
  kind: "file_change";
  /** Workspace-relative file path. */
  path: string;
  /** Structured diff hunks for rendering. */
  diff: DiffHunk[];
  /** Whether the change has been applied to the workspace. */
  applied: boolean;
}

/** An image produced by tool execution (e.g. matplotlib plot). */
export interface TranscriptImageBlock {
  kind: "image";
  /** Base-64 encoded image data. */
  data: string;
  /** MIME type (e.g. `"image/png"`). */
  mimeType: string;
  /** Optional caption shown below the image. */
  caption?: string;
}

/** A todo-list update emitted by the agent. */
export interface TranscriptTodoUpdateBlock {
  kind: "todo_update";
  /** Current snapshot of all session todos. */
  todos: TodoItem[];
}

/** A sub-agent spawned by the orchestrator agent. */
export interface TranscriptSubagentBlock {
  kind: "subagent";
  /** Unique sub-agent run ID. */
  id: string;
  /** The prompt dispatched to the sub-agent. */
  prompt: string;
  /** Lifecycle status. */
  status: "running" | "done" | "error";
  /** Brief result summary shown inline once complete. */
  resultSummary?: string;
}

/** End-of-turn summary with usage, cost, and timing. */
export interface TranscriptTurnSummaryBlock {
  kind: "turn_summary";
  /** Aggregate token usage for this turn. */
  usage: UsageTotals;
  /** Estimated cost breakdown for this turn. */
  cost: CostEstimate;
  /** Number of agentic loop iterations completed. */
  iterations: number;
  /** Fraction of input tokens served from cache (0–1). */
  cacheHitRate: number;
  /** Total wall-clock duration in milliseconds. */
  durationMs: number;
}

// ═══════════════════════════════════════════════════════════════════════
// 2. Agent turn state
// ═══════════════════════════════════════════════════════════════════════

/** Represents a single agent turn (user prompt → final response). */
export interface AgentTurn {
  /** Unique turn identifier (nanoid). */
  id: string;
  /** Ordered list of transcript blocks produced during this turn. */
  blocks: TranscriptBlock[];
  /**
   * Raw Anthropic API messages accumulated during this turn.
   * Typed as `any[]` to avoid coupling to the SDK's generated types;
   * the agent loop is responsible for correct shaping.
   */
  apiMessages: any[];
  /** Current lifecycle status. */
  status: "running" | "done" | "aborted" | "error";
  /** Wire-format model ID used for this turn. */
  model: string;
}

// ═══════════════════════════════════════════════════════════════════════
// 3. Usage / cost tracking
// ═══════════════════════════════════════════════════════════════════════

/** Cumulative token counts for a turn or session. */
export interface UsageTotals {
  /** Non-cached input tokens billed at the full rate. */
  inputTokens: number;
  /** Output tokens billed. */
  outputTokens: number;
  /** Input tokens served from the prompt cache. */
  cacheReadTokens: number;
  /** Input tokens written into the prompt cache (billed at write rate). */
  cacheWriteTokens: number;
}

/** Itemised cost breakdown in USD. */
export interface CostEstimate {
  /** Cost attributable to non-cached input tokens. */
  inputCost: number;
  /** Cost attributable to output tokens. */
  outputCost: number;
  /** Cost attributable to cache-read tokens. */
  cacheReadCost: number;
  /** Sum of all cost components. */
  totalCost: number;
  /** Model used for pricing lookup. */
  modelId: string;
}

// ═══════════════════════════════════════════════════════════════════════
// 4. Diff types
// ═══════════════════════════════════════════════════════════════════════

/** A contiguous hunk within a unified diff. */
export interface DiffHunk {
  /** 1-based starting line in the old file. */
  oldStart: number;
  /** Number of lines from the old file in this hunk. */
  oldLines: number;
  /** 1-based starting line in the new file. */
  newStart: number;
  /** Number of lines from the new file in this hunk. */
  newLines: number;
  /** Individual diff lines within this hunk. */
  lines: DiffLine[];
}

/** A single line inside a {@link DiffHunk}. */
export interface DiffLine {
  /** Whether this line was added, removed, or is context. */
  type: "add" | "remove" | "context";
  /** The textual content of the line (without the leading `+`/`-`/` `). */
  content: string;
  /** 1-based line number in the old file (absent for added lines). */
  oldLineNumber?: number;
  /** 1-based line number in the new file (absent for removed lines). */
  newLineNumber?: number;
}

// ═══════════════════════════════════════════════════════════════════════
// 5. Todo types
// ═══════════════════════════════════════════════════════════════════════

/** A task tracked in the session's todo list. */
export interface TodoItem {
  /** Unique todo identifier. */
  id: string;
  /** Human-readable description. */
  content: string;
  /** Current completion status. */
  status: "pending" | "in_progress" | "done";
  /** Optional priority level used for ordering. */
  priority?: "high" | "medium" | "low";
}

// ═══════════════════════════════════════════════════════════════════════
// 6. Permission types
// ═══════════════════════════════════════════════════════════════════════

/**
 * Controls how the copilot requests user approval for side-effecting tools.
 *
 * - `"ask"` — prompt the user for every mutating action.
 * - `"auto-edits"` — auto-approve file edits but ask for code execution / spawning.
 * - `"auto-all"` — run everything without asking (power-user / CI mode).
 */
export type PermissionMode = "ask" | "auto-edits" | "auto-all";

/** Payload sent to the UI when a tool needs user approval. */
export interface PermissionRequest {
  /** The tool requesting permission. */
  tool: string;
  /** Human-readable one-line summary of what the tool wants to do. */
  summary: string;
  /** Structured detail — shape depends on the tool class. */
  detail: DiffHunk[] | { code: string } | { url: string } | { plan: string };
  /** Correlates this request back to the originating tool_use block, for UI attachment. */
  toolCallId?: string;
}

/** The user's response to a {@link PermissionRequest}. */
export type PermissionDecision = {
  /** Whether the action is allowed. */
  allow: boolean;
  /** If `true`, auto-approve this tool for the rest of the session. */
  always?: boolean;
  /** Optional reason (used when the user rejects). */
  reason?: string;
};

// ═══════════════════════════════════════════════════════════════════════
// 7. Tool types & context
// ═══════════════════════════════════════════════════════════════════════

/**
 * Classification of a tool by the severity of its side effects.
 * Used by the permission system to decide whether to prompt the user.
 *
 * - `"read_only"` — no side effects (e.g. file_read, grep).
 * - `"file_mutating"` — creates or edits workspace files.
 * - `"state_mutating"` — changes non-file state (e.g. git operations).
 * - `"execution"` — runs arbitrary code (Python, shell).
 * - `"spawning"` — creates a sub-agent.
 */
export type ToolClass =
  | "read_only"
  | "file_mutating"
  | "state_mutating"
  | "execution"
  | "spawning";

/** The value returned by every tool executor. */
export interface ToolExecutionResult {
  /**
   * Result content — either a plain string or an array of content blocks
   * (e.g. text + image for Python execution).
   */
  content: string | Array<{ type: string; [key: string]: any }>;
  /** If `true`, the result is surfaced as an error in the transcript. */
  isError?: boolean;
}

/**
 * Schema-level definition of a tool, mirroring the Anthropic API shape.
 * Used to build the `tools` array in API requests.
 */
export interface ToolDefinition {
  /** Wire-format tool name (e.g. `"file_read"`). */
  name: string;
  /** Description sent to the model. */
  description: string;
  /** JSON Schema for the tool's input parameters. */
  input_schema: Record<string, any>;
}

/**
 * Runtime context injected into every tool executor.
 *
 * This is the primary integration surface between tools and the rest of the
 * system — tools should never reach outside this interface.
 */
export interface ToolContext {
  /** Returns the current workspace file map (path → content). */
  getFiles(): Record<string, string>;
  /** Apply file mutations to the workspace. */
  applyChanges(
    files: Record<string, string>,
    deletions?: string[]
  ): Promise<void>;
  /** Open a file in the Monaco editor. */
  openFile(path: string): void;
  /** Active Python bridge (remote Jupyter or Pyodide fallback), or `null` if not ready. */
  pyodide: PyodideBridge | null;
  /** Request user permission for a side-effecting operation. */
  requestPermission(req: PermissionRequest): Promise<PermissionDecision>;
  /** Paths already read during the current turn (dedup / audit). */
  turnReadPaths: Set<string>;
  /** Abort signal tied to the current turn — tools must respect this. */
  abortSignal: AbortSignal;
  /** Mutable session-level todo list. */
  sessionTodos: TodoItem[];
  /** Hook engine for pre/post tool lifecycle callbacks. */
  hooks: HookEngine;
  /** MCP tool registry, or `null` if no MCP servers are connected. */
  mcpTools: MCPToolRegistry | null;
  /** Sub-agent spawner, or `null` if sub-agents are disabled. */
  spawnSubagent: SubagentSpawner | null;
  /** Notebook bridge for Jupyter-style cell manipulation, or `null`. */
  notebookBridge: NotebookBridge | null;
}

// ═══════════════════════════════════════════════════════════════════════
// 8. Bridge interfaces
// ═══════════════════════════════════════════════════════════════════════

/**
 * Abstraction over the active Python runtime. The copilot tools use this
 * instead of importing a concrete Jupyter/Pyodide client so the agent loop
 * can run in tests without a real runtime.
 */
export interface PyodideBridge {
  /**
   * Execute Python code in the Pyodide sandbox.
   * @param code    - Python source code to run.
   * @param options - Callbacks for stdout, stderr, image output, and completion.
   * @returns An opaque run ID that can be passed to {@link stop}.
   */
  runCode(
    code: string,
    options: {
      onOutput: (text: string) => void;
      onError: (text: string) => void;
      onImage?: (base64: string) => void;
      onDone: () => void;
    }
  ): string;
  /** Interrupt the currently running Python code. */
  stop(): void;
  /** Current Pyodide lifecycle status (e.g. `"ready"`, `"loading"`). */
  status: string;
  /** Resolves true once the runtime can run code, false if it could not start. */
  whenReady?(): Promise<boolean>;
  /**
   * Install pip packages into the Pyodide environment.
   * @param packages - Package names (pip-format).
   * @param options  - Optional stdout/stderr callbacks.
   * @returns List of successfully installed package names.
   */
  installPackages(
    packages: string[],
    options?: {
      onOutput?: (text: string) => void;
      onError?: (text: string) => void;
    }
  ): Promise<{ installed: string[] }>;
}

/**
 * Lifecycle hook engine — full Claude Code event parity (copilot-agent-plan.md Phase 11).
 * Hooks are user-configurable (parsed from DLWAY.md's `## Hooks` section) and
 * run in-process (no network, no real shell — see hooks.ts for what's actually executable here).
 */
export interface HookEngine {
  hooks: HookConfig[];
  /** Run pre-tool hooks. If any hook blocks, the tool call is skipped. */
  runPreTool(tool: string, input: unknown): Promise<HookResult>;
  /** Run post-tool hooks (e.g. diagnostics, notifications). */
  runPostTool(
    tool: string,
    input: unknown,
    result: ToolExecutionResult
  ): Promise<void>;
  /** Run before the user's message is added to the turn — can block or annotate. */
  runUserPromptSubmit(userInput: string): Promise<HookResult>;
  /** Runs once per completed turn (natural end_turn). */
  runStop(turn: AgentTurn): Promise<void>;
  /** Runs once per completed subagent (Phase 9). */
  runSubagentStop(subagent: SubagentInstance): Promise<void>;
  /** Runs before context compaction (Phase 6.2) replaces old turns. */
  runPreCompact(): Promise<void>;
  /** Brackets the session lifecycle (panel mount/new/resume, unmount). */
  runSessionStart(): Promise<void>;
  runSessionEnd(): Promise<void>;
  /** Fire-and-forget alert alongside permission prompts, budget warnings, or errors. */
  runNotification(message: string, kind: "permission" | "budget" | "error"): Promise<void>;
}

/** Result of a blocking hook evaluation (PreToolUse / UserPromptSubmit). */
export interface HookResult {
  /** If `true`, the tool call (or turn) is blocked and a rejection is returned to the model. */
  blocked: boolean;
  /** Human-readable reason shown when `blocked` is `true`. */
  reason?: string;
}

/** A subagent run, for hook/UI reporting (Phase 9). */
export interface SubagentInstance {
  id: string;
  prompt: string;
  label: string;
  status: "running" | "done" | "error" | "aborted";
  result: string | null;
}

/**
 * Registry of tools provided by connected MCP servers.
 * The copilot merges these into its own tool list at runtime.
 */
export interface MCPToolRegistry {
  /** Get all tool definitions from connected MCP servers. */
  getToolDefinitions(): ToolDefinition[];
  /**
   * Execute a tool on its originating MCP server.
   * @param name  - Fully-qualified tool name.
   * @param input - JSON-serialisable input.
   */
  executeTool(name: string, input: unknown): Promise<ToolExecutionResult>;
}

/**
 * Spawns a sub-agent with its own conversation context.
 * @param prompt  - The task prompt for the sub-agent.
 * @param options - Optional extra context, tool-subset restriction (named personas),
 *                  a display label, a persona system-prompt override, and a model override.
 * @returns The sub-agent's final text response.
 */
export type SubagentSpawner = (
  prompt: string,
  options?: {
    context?: string;
    toolNames?: string[];
    label?: string;
    personaPrompt?: string;
    model?: string;
  }
) => Promise<string>;

/**
 * Bridge for reading and editing Jupyter-style notebook cells.
 * Used by the `notebook_edit` tool family.
 */
export interface NotebookBridge {
  /** Return all cells in the currently active notebook. */
  getCells(): NotebookCell[];
  /** Apply a batch of cell edits atomically. */
  editCells(edits: NotebookCellEdit[]): Promise<void>;
}

/** A single cell in a Jupyter-style notebook. */
export interface NotebookCell {
  /** 0-based cell index. */
  index: number;
  /** Cell type. */
  type: "code" | "markdown";
  /** Raw source content of the cell. */
  source: string;
  /** Last execution output (if any). */
  output?: string;
}

/** A single edit operation on a notebook cell. */
export type NotebookCellEdit =
  | { action: "add"; index: number; type: "code" | "markdown"; source: string }
  | { action: "edit"; index: number; source: string }
  | { action: "delete"; index: number }
  | { action: "execute"; index: number }
  | { action: "move"; from: number; to: number };

// ═══════════════════════════════════════════════════════════════════════
// 9. Session types
// ═══════════════════════════════════════════════════════════════════════

/** Persistent copilot session stored in localStorage / IndexedDB. */
export interface CopilotSession {
  /** Unique session identifier (nanoid). */
  id: string;
  /** User-visible title (auto-generated or user-renamed). */
  title: string;
  /** Unix epoch ms when the session was created. */
  createdAt: number;
  /** Unix epoch ms of the most recent turn. */
  updatedAt: number;
  /** Ordered list of completed and in-progress turns. */
  turns: AgentTurn[];
  /**
   * Flat Anthropic message history used for API requests.
   * Kept separate from `turns` so compaction can trim it independently.
   */
  apiMessages: any[];
  /** Session-scoped todo list. */
  todos: TodoItem[];
  /** Default model for new turns in this session. */
  model: string;
  /** Cumulative token usage across all turns. */
  usage: UsageTotals;
}

// ═══════════════════════════════════════════════════════════════════════
// 10. Slash command types
// ═══════════════════════════════════════════════════════════════════════

/** Definition of a slash command available in the chat input. */
export interface SlashCommand {
  /** Primary command name (without the leading `/`). */
  name: string;
  /** Alternative names (e.g. `["m"]` for `/model`). */
  aliases: string[];
  /** Short description shown in the autocomplete popover. */
  description: string;
  /** Optional argument placeholder (e.g. `"<model-id>"`). */
  args?: string;
  /** Handler invoked when the command is executed. */
  execute: (
    args: string,
    ctx: SlashCommandContext
  ) => Promise<SlashCommandResult>;
}

/** Context available to slash command handlers. */
export interface SlashCommandContext {
  /** Current session, or `null` if none is active. */
  session: CopilotSession | null;
  /** Path of the file currently open in the editor. */
  activeFile: string | undefined;
  /** Returns the workspace file map. */
  getFiles(): Record<string, string>;
  /** Switch the active model. */
  updateModel(model: string): void;
  /** Clear the current session and start fresh. */
  clearSession(): void;
  /** Open the copilot settings panel. */
  openSettings(): void;
  /** Trigger context compaction with optional custom instructions. */
  triggerCompaction(instructions?: string): Promise<void>;
  /** Get today's usage totals. */
  getCurrentUsage(): DailyUsage;
  /** Current permission mode, for `/permissions` (optional — display-only commands degrade gracefully without it). */
  permissionMode?: PermissionMode;
  /** Tools the user has granted "always allow" this session. */
  sessionAllowlist?: string[];
  /** Current session todo list, for `/todo`. */
  todos?: TodoItem[];
  /** Reverts the most recent turn's file changes, for `/undo`. */
  revertLastTurn?: () => void;
  /** Flips the Composer's plan-mode pill, for `/plan`. */
  togglePlanMode?: () => void;
  /** Downloads the session transcript, for `/export`. */
  exportSession?: (format: "markdown" | "json") => void;
}

/**
 * The value returned by a slash command's `execute` handler.
 *
 * - `"system_action"` — display a system-level notification.
 * - `"agent_prompt"` — inject a synthetic user message into the agent loop.
 * - `"ui_action"` — trigger a side-effect in the UI (e.g. open a panel).
 * - `"display"` — render content inline in the transcript.
 */
export type SlashCommandResult =
  | { type: "system_action"; message: string }
  | { type: "agent_prompt"; prompt: string }
  | { type: "ui_action"; action: () => void }
  | { type: "display"; content: string };

// ═══════════════════════════════════════════════════════════════════════
// 11. Usage types
// ═══════════════════════════════════════════════════════════════════════

/** Aggregated usage for a single calendar day. */
export interface DailyUsage {
  /** ISO date string (e.g. `"2026-07-04"`). */
  date: string;
  /** Number of agent turns executed. */
  turns: number;
  /** Number of raw API requests (multiple per turn in agentic mode). */
  apiRequests: number;
  /** Total non-cached input tokens. */
  inputTokens: number;
  /** Total output tokens. */
  outputTokens: number;
  /** Total cache-read tokens. */
  cacheReadTokens: number;
  /** Total cache-write tokens. */
  cacheWriteTokens: number;
  /** Running cost estimate in USD. */
  estimatedCostUsd: number;
}

// ═══════════════════════════════════════════════════════════════════════
// 12. Settings types
// ═══════════════════════════════════════════════════════════════════════

/** User-configurable agent mode settings. */
export interface AgentModeSettings {
  /** Whether the agentic loop is enabled (vs. single-shot mode). */
  enabled: boolean;
  /** How mutating tool calls are approved. */
  permissionMode: PermissionMode;
  /** Safety cap on loop iterations per turn. */
  maxIterationsPerTurn: number;
  /** Thinking effort level passed to the model. */
  effort: "low" | "medium" | "high";
  /** Model ID used when the session doesn't override. */
  defaultModel: string;
}

/** Budget guardrails for cost tracking. */
export interface CostTrackingSettings {
  /** Maximum USD spend per day, or `null` for unlimited. */
  dailyBudget: number | null;
  /** Maximum USD spend per calendar month, or `null` for unlimited. */
  monthlyBudget: number | null;
  /**
   * Fraction of the budget at which a warning toast is shown (0–1).
   * For example, `0.8` means warn at 80 % of the budget.
   */
  warningThreshold: number;
}

// ═══════════════════════════════════════════════════════════════════════
// 13. Hook configuration
// ═══════════════════════════════════════════════════════════════════════

/**
 * Hook event names — matches Claude Code's own hook events term-for-term.
 * `PreToolUse`/`UserPromptSubmit` can block; the rest are fire-and-forget.
 * Turn/session-level events ignore the `tool` matcher on {@link HookConfig}.
 */
export type HookEvent =
  | "PreToolUse"
  | "PostToolUse"
  | "UserPromptSubmit"
  | "Stop"
  | "SubagentStop"
  | "PreCompact"
  | "SessionStart"
  | "SessionEnd"
  | "Notification";

/** A single hook rule, parsed from DLWAY.md's `## Hooks` section or a built-in template. */
export interface HookConfig {
  /** Tool name to match, or `"*"` for all tools. Ignored for turn/session-level events. */
  tool: string | "*";
  event: HookEvent;
  action: HookAction;
}

/** Discriminated union of hook action types. */
export type HookAction =
  | { type: "run_python"; code: string }
  | { type: "run_diagnostic"; path?: string }
  | { type: "notify"; message: string }
  /** Blocks when `keyword` appears in the tool's relevant string input (code/path). */
  | { type: "block"; keyword: string; message: string };

// ═══════════════════════════════════════════════════════════════════════
// 14. MCP server configuration
// ═══════════════════════════════════════════════════════════════════════

/** Configuration for a single MCP (Model Context Protocol) server. */
export interface MCPServerConfig {
  /** Human-readable server name. */
  name: string;
  /**
   * Transport protocol.
   * Currently only SSE is supported in the browser environment.
   */
  transport: "sse";
  /** Base URL of the MCP server. */
  url: string;
  /** Optional environment variables forwarded to the server. */
  env?: Record<string, string>;
  /** Whether the server is currently enabled. */
  enabled: boolean;
}

// ═══════════════════════════════════════════════════════════════════════
// 15. Agent callbacks (loop → UI)
// ═══════════════════════════════════════════════════════════════════════

/**
 * Callback interface used by the agent loop to push real-time updates
 * to the UI layer.
 *
 * Every method is fire-and-forget except {@link requestPermission}, which
 * awaits the user's decision before the loop continues.
 */
export interface AgentCallbacks {
  /** Append a text delta to the current text block. */
  onTextDelta(text: string): void;
  /** Append a thinking delta to the current thinking block. */
  onThinkingDelta(text: string): void;
  /** Signal that a new tool call has started. */
  onToolCallStart(id: string, name: string): void;
  /** Stream the tool call's input JSON incrementally. */
  onToolCallInput(id: string, inputJson: string): void;
  /** Deliver the completed tool result. */
  onToolCallResult(id: string, result: ToolExecutionResult): void;
  /** Notify of a file change with structured diff. */
  onFileChange(path: string, diff: DiffHunk[]): void;
  /** Push an updated todo list to the UI. */
  onTodoUpdate(todos: TodoItem[]): void;
  /** Signal that a sub-agent has been spawned. */
  onSubagentStart(id: string, prompt: string): void;
  /** Signal that a sub-agent has finished. */
  onSubagentDone(id: string, result: string): void;
  /** Deliver an image produced by tool execution. */
  onImageOutput(data: string, mimeType: string): void;
  /** Push updated cumulative usage totals. */
  onUsageUpdate(usage: UsageTotals): void;
  /** Fired once per loop iteration, right before that iteration's API request goes out (RPM accounting). */
  onApiRequest(): void;
  /** Signal that the turn has completed with a full summary. */
  onTurnComplete(summary: {
    iterations: number;
    usage: UsageTotals;
    cost: CostEstimate;
    durationMs: number;
  }): void;
  /** Report a non-recoverable error. */
  onError(error: string): void;
  /**
   * Request user permission for a side-effecting tool call.
   * The agent loop awaits this — it is the only blocking callback.
   */
  requestPermission(req: PermissionRequest): Promise<PermissionDecision>;
}
