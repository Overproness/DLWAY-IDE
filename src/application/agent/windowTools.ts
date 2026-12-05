// Runs, in the window, the tools the agent's loop asks for (src-tauri/src/domain/ai/engine/tool_loop.rs). With a local
// Ollama model the loop runs in Rust but the tools live here (src/tool_registry.ts: the IDE's tools and the Studio's
// dlway_* ones), so the loop queues each call and waits; the agent's turn polls the queue
// (`ai_tool_requests_drain`), runs the call with `executeToolCall` and sends the result back (`ai_tool_result`).
// Tools that change files or run commands come with a level: the person is asked first (the tool-permission dialog,
// which modes that accept everything skip), and modes that only read refuse them.
import { invoke } from '@tauri-apps/api/core';

export type ApprovalLevel = 'caution' | 'dangerous';

export interface WindowToolRequest {
    callId: string;
    name: string;
    arguments: Record<string, unknown> | null;
    level: ApprovalLevel | null;
    readOnly: boolean;
}

export interface WindowToolDeps {
    /** Runs the tool and shows it as a step of the agent's reply. */
    run: (name: string, args: Record<string, unknown>, callId: string) => Promise<string>;
    /** Asks the person (the tool-permission dialog). */
    ask: (name: string, args: unknown, level: ApprovalLevel) => Promise<boolean>;
    /** Sends the result back to the loop. */
    answer: (callId: string, result: string) => Promise<void>;
    /** Keeps the agent's idle watchdog quiet while a tool runs. */
    activity?: () => void;
    /** Shows a call that was not run (declined, or refused in a mode that only reads) as a step of the reply. */
    notRun?: (name: string, args: Record<string, unknown>, callId: string, why: string) => void;
}

const running = new Set<string>();

/** Runs one request and answers it, once (a request seen twice is run once). */
export async function runWindowTool(request: WindowToolRequest, deps: WindowToolDeps): Promise<void> {
    if (running.has(request.callId)) return;
    running.add(request.callId);
    deps.activity?.();
    const args = request.arguments ?? {};
    let result: string;
    try {
        if (request.level && request.readOnly) {
            result = `Not run: ${request.name} changes files or runs commands, and this mode only reads. Say what you would do instead, or ask the person to switch to Agent mode.`;
            deps.notRun?.(request.name, args, request.callId, 'Not run: this mode only reads');
        } else if (request.level && !(await deps.ask(request.name, args, request.level))) {
            result = `The person declined ${request.name}. Do not try it again; carry on without it or ask what they want.`;
            deps.notRun?.(request.name, args, request.callId, 'Declined');
        } else {
            result = await deps.run(request.name, args, request.callId);
        }
    } catch (error) {
        result = `Tool execution error: ${error instanceof Error ? error.message : String(error)}`;
    }
    try {
        await deps.answer(request.callId, result);
    } finally {
        running.delete(request.callId);
        deps.activity?.();
    }
}

/** Takes the queued requests and starts each (the loop asks for one at a time). Returns how many there were. */
export async function drainWindowTools(deps: WindowToolDeps): Promise<number> {
    const requests = await invoke<WindowToolRequest[]>('ai_tool_requests_drain').catch(() => [] as WindowToolRequest[]);
    for (const request of requests) void runWindowTool(request, deps);
    return requests.length;
}

/** The answer side, for `WindowToolDeps.answer`. */
export const answerWindowTool = (callId: string, result: string) => invoke<void>('ai_tool_result', { callId, result });
