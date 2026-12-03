// dashboard/chartGenerators/shared/sparkline.ts
// A mini chart in a table cell: one small line or column chart per row, drawn over the row's values (a matrix's pivoted columns, a table's measures, in the
// order they are shown). Emits `makeSparkline(values, kind, color)`, which returns an <svg> to put in a <td>.
export type SparklineKind = "none" | "line" | "bars";

export const SPARKLINE_KINDS: { id: SparklineKind; label: string }[] = [
  { id: "none", label: "None" },
  { id: "line", label: "Line" },
  { id: "bars", label: "Columns" },
];

export const sparklineSnippet = `
const makeSparkline = (values, kind, color) => {
  const W = 76, H = 20, pad = 2;
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("width", W); el.setAttribute("height", H); el.setAttribute("class", "sparkline"); el.setAttribute("data-kind", kind);
  const nums = values.map(v => (v === null || v === undefined || v === "" || isNaN(+v)) ? null : +v);
  const known = nums.filter(v => v !== null);
  el.setAttribute("data-points", known.length);
  if (known.length < 2) return el;
  const lo = Math.min(...known), hi = Math.max(...known);
  const floor = kind === "bars" ? Math.min(0, lo) : lo, ceil = kind === "bars" ? Math.max(0, hi) : hi;
  const y = v => ceil === floor ? H / 2 : H - pad - (v - floor) / (ceil - floor) * (H - 2 * pad);
  const add = (name, attrs) => { const n = document.createElementNS(ns, name); Object.keys(attrs).forEach(k => n.setAttribute(k, attrs[k])); el.appendChild(n); return n; };
  if (kind === "bars") {
    const bw = (W - 2 * pad) / nums.length;
    nums.forEach((v, i) => {
      if (v === null) return;
      const top = Math.min(y(v), y(0)), height = Math.max(1, Math.abs(y(v) - y(0)));
      add("rect", { class: "spark-bar", x: pad + i * bw + 0.5, y: top, width: Math.max(1, bw - 1.5), height: height, fill: color, opacity: v === hi ? 1 : 0.6 });
    });
    return el;
  }
  const x = i => pad + i * (W - 2 * pad) / (nums.length - 1);
  let path = "", pen = false;
  nums.forEach((v, i) => { if (v === null) { pen = false; return; } path += (pen ? "L" : "M") + x(i) + "," + y(v); pen = true; });
  add("path", { class: "spark-line", d: path, fill: "none", stroke: color, "stroke-width": 1.5, "stroke-linejoin": "round", "stroke-linecap": "round" });
  const last = nums.length - 1 - [...nums].reverse().findIndex(v => v !== null);
  add("circle", { class: "spark-end", cx: x(last), cy: y(nums[last]), r: 2, fill: color });
  return el;
};`.trim();
