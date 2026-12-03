// Copilot while Offline AI is on (module plan M12): the page calls the model server on this computer itself. DLWAY's AI routes are refused by the network guard then,
// so what the server route does for an OpenAI-compatible backend happens here, with no key, cookie or DLWAY header sent.

import { getLocalModelName, getLocalModelOrigin, isOfflineAi, type OfflineStorage } from "@/lib/ai/offline";
import { anthropicEventsFrom, postChat, toOpenAIMessages, toOpenAITools } from "./provider-adapter";

export interface LocalTarget {
  origin: string;
  model: string;
}

export const NO_LOCAL_MODEL = "Offline AI is on and no model on this computer is connected. Connect one in Settings → AI → Offline AI, or turn Offline AI off.";

const UNREACHABLE =
  "Could not reach the model on this computer. Check that its server is running and that it allows this page to call it (Ollama: set OLLAMA_ORIGINS to this page's address and restart it).";

/** The model on this computer Copilot uses while Offline AI is on; null while the switch is off. Throws when it is on and nothing is connected. */
export function offlineCopilotTarget(storage?: OfflineStorage | null): LocalTarget | null {
  if (!isOfflineAi(storage)) return null;
  const origin = getLocalModelOrigin(storage);
  const model = getLocalModelName(storage);
  if (!origin || !model) throw new Error(NO_LOCAL_MODEL);
  return { origin, model };
}

async function post(target: LocalTarget, body: Record<string, unknown>, extras: Record<string, unknown>, signal: AbortSignal | undefined): Promise<Response> {
  let response: Response;
  try {
    response = await postChat(
      `${target.origin}/v1/chat/completions`,
      { method: "POST", headers: { "Content-Type": "application/json" }, signal, credentials: "omit", redirect: "error" },
      body,
      extras,
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    // A server that is not running and one that refuses this page's address look the same to a page.
    throw new Error(UNREACHABLE);
  }
  if (response.ok && response.body) return response;
  const text = (await response.text().catch(() => "")).slice(0, 300);
  if (response.status === 404) throw new Error(`The server on this computer has no model called “${target.model}”. Pick another in Settings → AI → Offline AI.`);
  throw new Error(`The model on this computer refused the request (${response.status}). ${text}`.trim());
}

/** One agent-loop request answered by the model on this computer, as the events the loop reads. */
export async function localAgentEvents(
  target: LocalTarget,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  req: { system: any[]; messages: any[]; tools: any[]; maxTokens: number },
  signal: AbortSignal,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<AsyncGenerator<any>> {
  const response = await post(
    target,
    {
      model: target.model,
      messages: toOpenAIMessages(req.system, req.messages),
      tools: req.tools.length > 0 ? toOpenAITools(req.tools) : undefined,
      max_tokens: req.maxTokens,
      stream: true,
    },
    // A thinking model would otherwise be silent for minutes; a server that does not know the fields is asked again without them.
    { stream_options: { include_usage: true }, reasoning_effort: "none" },
    signal,
  );
  return anthropicEventsFrom(response.body!);
}

/** The chat tab's request, answered by the model on this computer: the same chat-completions stream the chat route passes on. */
export function localChatResponse(
  target: LocalTarget,
  messages: readonly { role: string; content: string }[],
  options: { temperature?: number; maxTokens?: number },
  signal?: AbortSignal,
): Promise<Response> {
  return post(
    target,
    { model: target.model, messages, stream: true, temperature: options.temperature ?? 0.2, max_tokens: options.maxTokens ?? 2048 },
    { reasoning_effort: "none" },
    signal,
  );
}
