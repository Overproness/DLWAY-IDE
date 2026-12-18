const NEWLINE = 0x0a; // \n
const QUOTE = 0x22; // "

export interface LineIndexState {
  offsets: number[];
  totalRows: number;
  position: number;
  inQuotes: boolean;
  sawAnyByte: boolean;
  lastByteWasContent: boolean;
  quoteAware: boolean;
  ignoreEmptyLines: boolean;
  lineHasContent: boolean;
}

export interface LineIndexResult {
  offsets: number[];
  totalRows: number;
}

export function createLineIndexState(options?: { quoteAware?: boolean; ignoreEmptyLines?: boolean }): LineIndexState {
  return {
    offsets: [0],
    totalRows: 0,
    position: 0,
    inQuotes: false,
    sawAnyByte: false,
    lastByteWasContent: false,
    quoteAware: options?.quoteAware ?? true,
    ignoreEmptyLines: options?.ignoreEmptyLines ?? false,
    lineHasContent: false,
  };
}

/**
 * Feeds one raw byte chunk into the streaming index. Quote-aware: a newline inside an
 * open quoted field is content, not a row boundary — so quoted embedded newlines survive
 * cursor mode instead of corrupting row offsets. State carries across chunk boundaries.
 */
export function feedLineIndexChunk(state: LineIndexState, chunk: Uint8Array): void {
  for (let i = 0; i < chunk.length; i++) {
    const byte = chunk[i];
    state.sawAnyByte = true;
    if (byte !== NEWLINE && byte !== 0x0d && byte !== 0x20 && byte !== 0x09) state.lineHasContent = true;
    if (byte === QUOTE && state.quoteAware) {
      state.inQuotes = !state.inQuotes;
      state.lastByteWasContent = true;
      continue;
    }
    if (byte === NEWLINE && !state.inQuotes) {
      if (!state.ignoreEmptyLines || state.lineHasContent) {
        state.totalRows++;
        state.offsets.push(state.position + i + 1);
      } else {
        state.offsets[state.offsets.length - 1] = state.position + i + 1;
      }
      state.lastByteWasContent = false;
      state.lineHasContent = false;
      continue;
    }
    state.lastByteWasContent = true;
  }
  state.position += chunk.length;
}

/** Counts a trailing unterminated line (file doesn't end with a newline) as a row too. */
export function finalizeLineIndex(state: LineIndexState): LineIndexResult {
  if (state.sawAnyByte && state.lastByteWasContent && (!state.ignoreEmptyLines || state.lineHasContent)) {
    state.totalRows++;
  }
  return { offsets: state.offsets, totalRows: state.totalRows };
}

export async function buildLineIndex(
  file: File,
  onProgress?: (rowsIndexed: number) => void,
  isCancelled?: () => boolean,
  options?: { quoteAware?: boolean; ignoreEmptyLines?: boolean },
): Promise<LineIndexResult> {
  const state = createLineIndexState(options);
  const reader = file.stream().getReader();
  // Progress at least every quarter second, so a caller can tell a slow file from a reader that stopped.
  let lastReport = Date.now();
  while (true) {
    if (isCancelled?.()) {
      await reader.cancel();
      throw new DOMException("Indexing cancelled", "AbortError");
    }
    const { value, done } = await reader.read();
    if (done) break;
    feedLineIndexChunk(state, value);
    const now = Date.now();
    if (now - lastReport >= 250) {
      lastReport = now;
      onProgress?.(state.totalRows);
    }
  }
  return finalizeLineIndex(state);
}
