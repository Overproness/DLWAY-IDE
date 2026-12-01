/**
 * Code fence info-string parsing for chat code blocks.
 *
 * A model can pin a target file on the fence so "Apply" writes to it:
 *   ```tsx:src/Foo.tsx      ```ts src/foo.ts      ```ts file=src/foo.ts
 */
export interface FenceInfo {
    lang: string;
    path: string | null;
}

export function parseFenceInfo(raw: string | null | undefined): FenceInfo {
    const info = (raw || '').trim();
    if (!info) return { lang: '', path: null };

    const colon = info.match(/^([\w+#.-]+)\s*[:|]\s*(\S.*)$/);
    if (colon) return { lang: colon[1], path: colon[2].trim() };

    const eq = info.match(/^([\w+#.-]+)\s+(?:file|path)=["']?([^"'\s]+)["']?$/i);
    if (eq) return { lang: eq[1], path: eq[2] };

    const spaced = info.match(/^([\w+#.-]+)\s+(\S+\.\w+)$/);
    if (spaced) return { lang: spaced[1], path: spaced[2] };

    return { lang: info.split(/\s+/)[0], path: null };
}

/** True for fenced bodies that are tool-call / tool-result JSON, not user code. */
export function looksLikeToolPayload(body: string): boolean {
    const t = body.trim();
    if (!t.startsWith('{')) return false;
    return /"(name|tool|tool_name)"\s*:\s*"/.test(t) && /"(arguments|args|parameters|input)"\s*:/.test(t)
        || /^\{\s*"(status|success)"\s*:/.test(t);
}
