/**
 * Cheap checks the agent runs on a prompt or model id before it picks a route.
 */

/** Models served through the Highway API. */
export function isHighwayApiModel(model: unknown): boolean {
    return String(model || '').toLowerCase().includes('claude-opus-4-8');
}

const ACTION_REQUEST =
    /^\s*(?:(?:please|pls|can you|could you|would you)\s+)*(?:add|apply|build|change|commit|create|debug|delete|edit|fix|generate|implement|install|make|migrate|modify|move|refactor|remove|rename|replace|run|test|update|upgrade|write)\b\s+\S/i;

/**
 * True when the prompt opens with an instruction to change or run something.
 * Kept strict, because a match can switch Chat mode over to the tool-running
 * Agent mode: a question about an action ("how do I fix this?") does not count.
 */
export function looksLikeActionRequest(prompt: string): boolean {
    return ACTION_REQUEST.test(prompt);
}

const SMALL_TALK =
    /^(?:hi+|hello+|hey+|yo+|sup|howdy|hola|ola|gm|thanks+|thank\s*you|ty|ping|test+|how are you|who are you|what can you do)\s*[.!?]*$/i;

/** True for greetings and small talk, which get one short reply instead of the tool loop. */
export function isTrivialChat(prompt: string, hasAttachments: boolean): boolean {
    return !hasAttachments && SMALL_TALK.test(prompt.trim());
}
