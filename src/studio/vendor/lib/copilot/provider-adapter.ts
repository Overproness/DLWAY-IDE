// Translates between the Anthropic-shaped wire format the agent loop speaks
// and an OpenAI-compatible chat-completions API (Phase 14 — optional,
// reliability varies a lot across OpenAI-compatible backends). Both
// directions are pure functions so the route can stay a thin caller.
//
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMsg = any;

/**
 * Posts a chat-completions request with some extra fields a server may not know (`reasoning_effort`, `stream_options`).
 * A server that refuses the request is asked again without them.
 */
export async function postChat(endpoint: string, init: Omit<RequestInit, "body">, body: Record<string, unknown>, extras: Record<string, unknown>): Promise<Response> {
  const response = await fetch(endpoint, { ...init, body: JSON.stringify({ ...body, ...extras }) });
  if (!Object.keys(extras).length || (response.status !== 400 && response.status !== 422)) return response;
  await response.body?.cancel().catch(() => {});
  return fetch(endpoint, { ...init, body: JSON.stringify(body) });
}

export interface OpenAIChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  content?: string | any[] | null;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export interface OpenAITool {
  type: "function";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function: { name: string; description: string; parameters: Record<string, any> };
}

/** Anthropic `system` blocks + `messages` (tool_use/tool_result aware) → OpenAI chat messages. */
export function toOpenAIMessages(system: AnyMsg[], messages: AnyMsg[]): OpenAIChatMessage[] {
  const out: OpenAIChatMessage[] = [];
  const systemText = system.map((b) => b.text).join("\n\n");
  if (systemText.trim()) out.push({ role: "system", content: systemText });

  for (const msg of messages) {
    if (msg.role === "assistant") {
      const content = Array.isArray(msg.content) ? msg.content : [{ type: "text", text: msg.content }];
      const text = content
        .filter((b: AnyMsg) => b.type === "text")
        .map((b: AnyMsg) => b.text)
        .join("\n");
      const toolCalls = content
        .filter((b: AnyMsg) => b.type === "tool_use")
        .map((b: AnyMsg) => ({
          id: b.id,
          type: "function" as const,
          function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
        }));
      out.push({
        role: "assistant",
        // Null content is only accepted beside tool calls.
        content: text || (toolCalls.length > 0 ? null : ""),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }

    // role === "user" — may be plain text/images, or one-or-more tool_result blocks.
    const content = Array.isArray(msg.content) ? msg.content : [{ type: "text", text: msg.content }];
    const toolResults = content.filter((b: AnyMsg) => b.type === "tool_result");
    if (toolResults.length > 0) {
      for (const tr of toolResults) {
        const resultText = typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content);
        out.push({ role: "tool", tool_call_id: tr.tool_use_id, content: resultText });
      }
      continue;
    }

    const hasImage = content.some((b: AnyMsg) => b.type === "image");
    if (hasImage) {
      out.push({
        role: "user",
        content: content.map((b: AnyMsg) =>
          b.type === "image"
            ? { type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } }
            : { type: "text", text: b.text },
        ),
      });
      continue;
    }

    const text = content
      .filter((b: AnyMsg) => b.type === "text")
      .map((b: AnyMsg) => b.text)
      .join("\n");
    out.push({ role: "user", content: text });
  }
  return out;
}

/** Anthropic tool definitions ({name, description, input_schema}) → OpenAI function-calling tools. */
export function toOpenAITools(tools: AnyMsg[]): OpenAITool[] {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

const FINISH_REASON_MAP: Record<string, string> = {
  stop: "end_turn",
  length: "max_tokens",
  tool_calls: "tool_use",
  content_filter: "refusal",
};

/** The events of a chat-completions stream, re-emitted in the shape the agent loop reads. Used by the server route and, with Offline AI on, by the page itself. */
export async function* anthropicEventsFrom(body: ReadableStream<Uint8Array>): AsyncGenerator<AnyMsg> {
  const adapter = createOpenAIToAnthropicAdapter();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let chunk: unknown;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue; // a malformed chunk is skipped
        }
        yield* adapter.feed(chunk);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Stateful re-emitter: feed it OpenAI streaming chunks, get back Anthropic-shaped
 * SSE event objects (the same shape agent-loop.ts's streamRequest already parses).
 */
export function createOpenAIToAnthropicAdapter() {
  let started = false;
  let textBlockIndex: number | null = null;
  let thinkingBlockIndex: number | null = null;
  const toolCallBlocks = new Map<number, { anthropicIndex: number; id: string; name: string }>();
  let nextBlockIndex = 0;

  function ensureTextBlock(): AnyMsg[] {
    if (textBlockIndex !== null) return [];
    textBlockIndex = nextBlockIndex++;
    return [{ type: "content_block_start", index: textBlockIndex, content_block: { type: "text", text: "" } }];
  }

  const tokens = (usage: AnyMsg) => ({ input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 });

  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    feed(chunk: any): AnyMsg[] {
      const events: AnyMsg[] = [];
      if (!started) {
        started = true;
        events.push({ type: "message_start", message: { usage: { input_tokens: 0 } } });
      }
      const delta = chunk.choices?.[0]?.delta;
      let finishReason = chunk.choices?.[0]?.finish_reason;

      // A thinking model sends its reasoning in a field of its own. Dropped, a turn that is all reasoning shows nothing.
      const reasoning = delta?.reasoning ?? delta?.reasoning_content;
      if (typeof reasoning === "string" && reasoning) {
        if (thinkingBlockIndex === null) {
          thinkingBlockIndex = nextBlockIndex++;
          events.push({ type: "content_block_start", index: thinkingBlockIndex, content_block: { type: "thinking", thinking: "" } });
        }
        events.push({ type: "content_block_delta", index: thinkingBlockIndex, delta: { type: "thinking_delta", thinking: reasoning } });
      }

      if (delta?.content) {
        events.push(...ensureTextBlock());
        events.push({ type: "content_block_delta", index: textBlockIndex, delta: { type: "text_delta", text: delta.content } });
      }

      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          let block = toolCallBlocks.get(tc.index);
          if (!block && tc.id) {
            const anthropicIndex = nextBlockIndex++;
            block = { anthropicIndex, id: tc.id, name: tc.function?.name ?? "" };
            toolCallBlocks.set(tc.index, block);
            events.push({
              type: "content_block_start",
              index: anthropicIndex,
              content_block: { type: "tool_use", id: block.id, name: block.name },
            });
          }
          if (block && tc.function?.arguments) {
            events.push({
              type: "content_block_delta",
              index: block.anthropicIndex,
              delta: { type: "input_json_delta", partial_json: tc.function.arguments },
            });
          }
        }
      }

      if (finishReason) {
        // Some servers on this computer say "stop" for an answer that asks for a tool; read as the end of the turn, the tool would never run.
        if (finishReason === "stop" && toolCallBlocks.size > 0) finishReason = "tool_calls";
        if (thinkingBlockIndex !== null) events.push({ type: "content_block_stop", index: thinkingBlockIndex });
        if (textBlockIndex !== null) events.push({ type: "content_block_stop", index: textBlockIndex });
        for (const block of toolCallBlocks.values()) events.push({ type: "content_block_stop", index: block.anthropicIndex });
        events.push({
          type: "message_delta",
          delta: { stop_reason: FINISH_REASON_MAP[finishReason] ?? "end_turn" },
          usage: tokens(chunk.usage),
        });
        events.push({ type: "message_stop" });
      } else if (chunk.usage && !chunk.choices?.length) {
        // The counts asked for with stream_options arrive after the answer, in a chunk of their own.
        events.push({ type: "message_delta", delta: {}, usage: tokens(chunk.usage) });
      }
      return events;
    },
  };
}
