import { buildDocumentTable, type ParsedTable } from "./documentRows";

export interface SubtitleCue {
  index: number;
  start_ms: number;
  end_ms: number;
  text: string;
}

function timeToMs(time: string): number {
  const normalized = time.trim().replace(",", ".");
  const parts = normalized.split(":").map(Number);
  let h = 0;
  let m = 0;
  let s = 0;
  if (parts.length === 3) [h, m, s] = parts;
  else if (parts.length === 2) [m, s] = parts;
  else if (parts.length === 1) [s] = parts;
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

/** Parses SRT-style cue blocks: an optional index line, a `start --> end` line, then text lines. */
export function parseCueBlocks(text: string): SubtitleCue[] {
  const blocks = text.replace(/\r/g, "").trim().split(/\n\n+/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim().length > 0);
    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx === -1) continue;
    const [startRaw, endRaw] = lines[timeLineIdx].split("-->").map((s) => s.trim().split(/\s/)[0]);
    const textLines = lines.slice(timeLineIdx + 1);
    const indexCandidate = timeLineIdx > 0 ? Number(lines[0]) : NaN;
    cues.push({
      index: Number.isFinite(indexCandidate) ? indexCandidate : cues.length + 1,
      start_ms: timeToMs(startRaw),
      end_ms: timeToMs(endRaw),
      text: textLines.join(" ").trim(),
    });
  }
  return cues;
}

export function parseSrt(text: string): SubtitleCue[] {
  return parseCueBlocks(text);
}

// A leading byte-order mark (U+FEFF) is common in .vtt files saved from Windows editors.
// Referenced via fromCharCode to keep this source file plain ASCII.
const BOM = String.fromCharCode(0xfeff);

export function parseVtt(text: string): SubtitleCue[] {
  const withoutBom = text.startsWith(BOM) ? text.slice(1) : text;
  const body = withoutBom.replace(/^WEBVTT[^\n]*\n/, "");
  return parseCueBlocks(body);
}

export function subtitlesToTable(cues: SubtitleCue[], fileName: string): ParsedTable {
  const rows = cues.map((cue) => ({
    doc_id: fileName,
    source_file: fileName,
    location: `${cue.start_ms}-${cue.end_ms}ms`,
    text: cue.text,
    start_ms: cue.start_ms,
    end_ms: cue.end_ms,
  }));
  return buildDocumentTable(rows, ["start_ms", "end_ms"]);
}

export function parseSrtTable(text: string, fileName: string): ParsedTable {
  return subtitlesToTable(parseSrt(text), fileName);
}

export function parseVttTable(text: string, fileName: string): ParsedTable {
  return subtitlesToTable(parseVtt(text), fileName);
}
