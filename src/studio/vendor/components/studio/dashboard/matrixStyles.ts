// dashboard/matrixStyles.ts
// Pivot styles: the looks a matrix can be given in one choice, as Excel's PivotTable Styles gallery does — the colour of the header and the total row, the bands between rows and between columns, and
// how the lines are drawn. A style is a handful of colours the matrix code reads; "default" is the look every matrix had before styles were offered.

export type MatrixStyleId = "default" | "light-blue" | "medium-green" | "warm" | "dark" | "minimal" | "gridlines";

export interface MatrixStyle {
  id: MatrixStyleId;
  label: string;
  /** The header row: its background, its text, and the line under it. */
  headerBg: string;
  headerColor: string;
  headerLine: string;
  /** The tint of every other row, of every other column, and the line between rows. */
  rowBand: string;
  columnBand: string;
  line: string;
  /** The vertical line between cells, none when empty. */
  cellLine: string;
  /** The total row: its background and the line over it. */
  totalBg: string;
  totalLine: string;
  /** The rows that hold the subtotal of the rows under them are bold. */
  parentWeight: string;
}

const DEFAULT: MatrixStyle = {
  id: "default",
  label: "Default",
  headerBg: "var(--dlway-chart-panel)",
  headerColor: "var(--dlway-chart-text-dim)",
  headerLine: "2px solid var(--dlway-chart-border)",
  rowBand: "rgba(148,163,184,0.04)",
  columnBand: "rgba(148,163,184,0.05)",
  line: "1px solid rgba(148,163,184,0.08)",
  cellLine: "",
  totalBg: "transparent",
  totalLine: "2px solid var(--dlway-chart-border)",
  parentWeight: "600",
};

export const MATRIX_STYLES: MatrixStyle[] = [
  DEFAULT,
  { ...DEFAULT, id: "light-blue", label: "Light blue", headerBg: "#dbeafe", headerColor: "#1e3a8a", headerLine: "2px solid #3b82f6", rowBand: "rgba(59,130,246,0.08)", columnBand: "rgba(59,130,246,0.07)", line: "1px solid rgba(59,130,246,0.2)", totalBg: "rgba(59,130,246,0.14)", totalLine: "2px solid #3b82f6" },
  { ...DEFAULT, id: "medium-green", label: "Medium green", headerBg: "#15803d", headerColor: "#ffffff", headerLine: "2px solid #14532d", rowBand: "rgba(22,163,74,0.10)", columnBand: "rgba(22,163,74,0.08)", line: "1px solid rgba(22,163,74,0.22)", totalBg: "rgba(22,163,74,0.18)", totalLine: "2px solid #15803d" },
  { ...DEFAULT, id: "warm", label: "Warm", headerBg: "#fed7aa", headerColor: "#7c2d12", headerLine: "2px solid #ea580c", rowBand: "rgba(234,88,12,0.07)", columnBand: "rgba(234,88,12,0.06)", line: "1px solid rgba(234,88,12,0.2)", totalBg: "rgba(234,88,12,0.14)", totalLine: "2px solid #ea580c" },
  { ...DEFAULT, id: "dark", label: "Dark", headerBg: "#0f172a", headerColor: "#f8fafc", headerLine: "2px solid #020617", rowBand: "rgba(15,23,42,0.28)", columnBand: "rgba(15,23,42,0.22)", line: "1px solid rgba(15,23,42,0.4)", totalBg: "rgba(15,23,42,0.5)", totalLine: "2px solid #020617" },
  { ...DEFAULT, id: "minimal", label: "Minimal", headerBg: "transparent", headerLine: "1px solid var(--dlway-chart-border)", rowBand: "transparent", columnBand: "transparent", line: "none", totalBg: "transparent", totalLine: "1px solid var(--dlway-chart-border)", parentWeight: "700" },
  { ...DEFAULT, id: "gridlines", label: "Grid lines", line: "1px solid var(--dlway-chart-border)", cellLine: "1px solid var(--dlway-chart-border)", rowBand: "transparent", columnBand: "transparent" },
];

export function matrixStyleOf(id: string | undefined): MatrixStyle {
  return MATRIX_STYLES.find((s) => s.id === id) ?? DEFAULT;
}
