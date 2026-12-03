import type { AgentControls } from "../policy";

/** Defense in depth: only bounded, explicitly supplied observations enter model context. */
export function boundAgentContext(value: unknown, controls: AgentControls, maxBytes = 128 * 1024): string {
  const visit = (item: unknown, depth = 0): unknown => {
    if (depth > 15) return "[Depth limit]";
    if (typeof item === "string") {
      if (/^data:(image|audio|video|application)\//i.test(item)) return "[Attachment contents require explicit permission]";
      const redacted = item.replace(/\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g, "[credential redacted]").replace(/(\b(?:api[_-]?key|password|secret|authorization)\s*[:=]\s*)["']?[^\s,"'\n}]+["']?/gi, "$1[redacted]").replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, "$1[credentials redacted]@");
      return redacted.length > 16000 ? redacted.slice(0, 16000) + " [truncated]" : redacted;
    }
    if (typeof item === "bigint") return item.toString();
    if (Array.isArray(item)) return item.slice(0, 500).map(child => visit(child, depth + 1));
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if (typeof record.name === "string" && /authorization|api.?key|cookie|secret|password/i.test(record.name) && "value" in record) return { name: record.name, value: "[credential redacted]" };
      return Object.fromEntries(Object.entries(item).filter(([key, child]) => !/^(apiKey|password|secret|credential|authorization|cookie|encryptedSecrets|fileContents|records|sampleValues|preview|previewRows)$/i.test(key) && !(["rows", "data"].includes(key) && Array.isArray(child)) && !controls.excludedColumns.includes(key)).map(([key, child]) => [key, visit(child, depth + 1)]));
    }
    return item;
  };
  const json = JSON.stringify(visit(value));
  if (new TextEncoder().encode(json).byteLength > maxBytes) throw new Error("Context exceeds the permitted size. Discover a narrower domain or inspect fewer assets.");
  return json;
}
