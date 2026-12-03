// Number/size/time formatting shared by the DataHub screens — the design's own conventions:
// "214 MB", "1.2M × 48", "2 h ago", "Aug 19".

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = -1;
  do {
    value /= 1024;
    unitIndex++;
  } while (value >= 1024 && unitIndex < units.length - 1);
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`;
}

/** 1,180,000 → "1.18M", 340,210 → "340k", 812 → "812". */
export function formatCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "-";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${trimZeros((n / 1e9).toFixed(abs >= 1e10 ? 1 : 2))}B`;
  if (abs >= 1e6) return `${trimZeros((n / 1e6).toFixed(abs >= 1e7 ? 1 : 2))}M`;
  if (abs >= 1e4) return `${Math.round(n / 1e3)}k`;
  return n.toLocaleString();
}

function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

export function toTimestamp(ts: number | string | null | undefined): number | null {
  if (ts == null) return null;
  const t = typeof ts === "number" ? ts : Date.parse(ts);
  return Number.isFinite(t) ? t : null;
}

/** "just now", "12 m ago", "2 h ago", "4 d ago", "3 w ago". */
export function formatRelativeTime(ts: number | string | null | undefined): string {
  const t = toTimestamp(ts);
  if (t == null) return "";
  const seconds = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days} d ago`;
  return `${Math.round(days / 7)} w ago`;
}

/** "today" / "Aug 19". */
export function formatShortDate(ts: number): string {
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) return "today";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "today · 14:02" / "Aug 19". */
export function formatVersionDate(ts: number): string {
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) {
    return `today · ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "1 m 12 s", "6 m 40 s", "3 h 05 m". */
/** "12.4 MB/s" — a transfer rate for a job moving bytes. */
export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(Math.round(bytesPerSec))}/s`;
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes} m ${String(seconds).padStart(2, "0")} s`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, "0")} m`;
}

export function formatNumber(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString();
  return Math.abs(n) >= 1000 ? Math.round(n).toLocaleString() : n.toFixed(Math.abs(n) >= 10 ? 1 : 2);
}

/** "+5.6%" / "−1.7%" — a real minus sign, like the design's diff ledger. Empty when undefined. */
export function formatPctDelta(before: number, after: number): string {
  if (before === 0) return "";
  const pct = ((after - before) / Math.abs(before)) * 100;
  if (Math.abs(pct) < 0.05) return "0%";
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct).toFixed(1)}%`;
}

/** 0 → "0%", 8.43 → "8.4%", 31.2 → "31%". */
export function formatPercent(pct: number): string {
  if (!Number.isFinite(pct) || pct === 0) return "0%";
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
