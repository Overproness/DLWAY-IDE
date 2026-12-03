import { paletteSnippet, fmtSnippet, tooltipDiv, titleSnippet, TEXT_DIM, TEXT_BRIGHT, GRID_DASH, BORDER } from "../shared/theme";
import { applySortOrder } from "../shared/dataOps";
import type { ChartDataRow } from "../types";
import type { GanttChartConfig } from "./types";

interface Task {
  lane: string;
  label: string;
  start: number;
  end: number;
}

export function buildGanttCode(
  data: ChartDataRow[],
  rawRecords: Record<string, unknown>[],
  cfg: GanttChartConfig,
): string {
  const keyStart = cfg.measureKeys[0];
  if (!keyStart) return `// Gantt needs at least one measure`;
  const keyEnd = cfg.measureKeys[1];
  const groupField = cfg.rawGroupByField;

  // Determines lane order (lanes below preserve `data`'s row order).
  data = applySortOrder(data, keyStart, cfg.sortOrder, cfg.customSortValues);

  const op = (cfg.opacity ?? 90) / 100;
  const showTooltip = cfg.showTooltip ?? true;

  let tasks: Task[];
  const rich = !!groupField && !!keyEnd && rawRecords.length > 0;
  if (rich) {
    const byCat: Record<string, Record<string, unknown>[]> = {};
    for (const row of rawRecords) {
      const cat = String(row[groupField!] ?? "");
      (byCat[cat] ??= []).push(row);
    }
    tasks = [];
    data.forEach((d) => {
      const rows = byCat[d.name] ?? [];
      rows.forEach((row, i) => {
        const start = Number(row[keyStart]);
        const end = Number(row[keyEnd!]);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return;
        tasks.push({ lane: d.name, label: `Task ${i + 1}`, start, end });
      });
    });
  } else {
    tasks = [];
  }
  const degenerate = tasks.length === 0;
  const finalTasks: Task[] = degenerate
    ? data.map((d) => ({ lane: d.name, label: d.name, start: 0, end: +d[keyStart] || 0 }))
    : tasks;

  const lanes = Array.from(new Set(finalTasks.map((t) => t.lane)));
  const maxLabelLen = Math.max(...lanes.map((l) => l.length), 4);
  const marginLeft = Math.min(24 + maxLabelLen * 6, 160);

  return `
${paletteSnippet(cfg.palette)}
${fmtSnippet}
${showTooltip ? tooltipDiv : "const showTip=()=>{}; const hideTip=()=>{}; const tip={style:()=>tip};"}

const tasks = ${JSON.stringify(finalTasks)};
const lanes = ${JSON.stringify(lanes)};
const degenerate = ${degenerate};

const marginTop = 24 + ${cfg.title?.trim() ? 20 : 0}, marginRight = 20, marginBottom = 24, marginLeft = ${marginLeft};
const rowH = 26;
const svgWidth = Math.max(width, 320);
const svgHeight = Math.max(height, lanes.length * (rowH * (degenerate ? 1 : 1.6)) + marginTop + marginBottom);
d3.select(svg).attr("width", svgWidth).attr("height", svgHeight);
const w = svgWidth - marginLeft - marginRight;
const h = svgHeight - marginTop - marginBottom;

const svg_ = d3.select(svg);
svg_.selectAll("*").remove();
${titleSnippet(cfg.title, cfg.fontSize, cfg.titleColor)}
const g = svg_.append("g").attr("transform", \`translate(\${marginLeft},\${marginTop})\`);

const xExtent = [0, d3.max(tasks, t => t.end) || 1];
const x = d3.scaleLinear().domain(xExtent).nice().range([0, w]);
const laneScale = d3.scaleBand().domain(lanes).range([0, h]).padding(0.3);

g.append("g").attr("class", "grid").attr("transform", \`translate(0,\${h})\`)
  .call(d3.axisBottom(x).ticks(6).tickSize(-h).tickFormat(() => ""))
  .call(a => { a.select(".domain").remove(); a.selectAll("line").style("stroke", "${GRID_DASH}").style("stroke-dasharray", "3,3"); });

const xAxisG = g.append("g").attr("transform", \`translate(0,\${h})\`).call(d3.axisBottom(x).ticks(6).tickFormat(fmt));
xAxisG.select(".domain").remove();
xAxisG.selectAll("text").style("font-size", "10px").style("fill", "${TEXT_DIM}");

g.selectAll(".lane-label").data(lanes).join("text")
  .attr("class", "lane-label")
  .attr("x", -8).attr("y", l => laneScale(l) + laneScale.bandwidth() / 2)
  .attr("text-anchor", "end").attr("dy", "0.32em")
  .style("font-size", "10px").style("fill", "${TEXT_DIM}").text(l => l);

g.selectAll(".lane-track").data(lanes).join("rect")
  .attr("class", "lane-track")
  .attr("x", 0).attr("width", w)
  .attr("y", l => laneScale(l)).attr("height", laneScale.bandwidth())
  .attr("fill", "rgba(148,163,184,0.05)");

// stack overlapping tasks within a lane into sub-rows
const laneTaskIndex = {};
const positioned = tasks.map(t => {
  laneTaskIndex[t.lane] = laneTaskIndex[t.lane] || [];
  const row = laneTaskIndex[t.lane];
  let slot = row.findIndex(endAt => endAt <= t.start);
  if (slot === -1) { slot = row.length; row.push(t.end); } else { row[slot] = t.end; }
  return { ...t, slot };
});
const maxSlots = {};
positioned.forEach(t => { maxSlots[t.lane] = Math.max(maxSlots[t.lane] || 1, t.slot + 1); });

const subH = t => laneScale.bandwidth() / (degenerate ? 1 : (maxSlots[t.lane] || 1));

const bars = g.selectAll(".task")
  .data(positioned)
  .join("rect")
  .attr("class", "task interactive-mark")
  .attr("x", t => x(t.start))
  .attr("width", t => Math.max(2, x(t.end) - x(t.start)))
  .attr("y", t => laneScale(t.lane) + t.slot * subH(t) + subH(t) * 0.12)
  .attr("height", t => subH(t) * 0.76)
  .attr("rx", 3)
  .attr("fill", (t, i) => COLORS[lanes.indexOf(t.lane) % COLORS.length])
  .attr("opacity", ${op});

${showTooltip ? `
bars
  .on("mouseover", function(event, t) {
    d3.select(this).attr("opacity", 1).attr("stroke", "${TEXT_BRIGHT}").attr("stroke-width", 1);
    bars.filter(function() { return this !== event.currentTarget; }).attr("opacity", 0.25);
    showTip(\`<div style="font-weight:600;margin-bottom:4px;color:${TEXT_BRIGHT};border-bottom:1px solid ${BORDER};padding-bottom:4px">\${t.lane}</div>\${t.label}<br/><span style="color:${TEXT_DIM}">Span</span>: <span style="color:${TEXT_BRIGHT};font-weight:600">\${fmt(t.start)}, \${fmt(t.end)}</span>\`, event);
  })
  .on("mousemove", event => tip.style("left", (event.clientX + 14) + "px").style("top", (event.clientY - 32) + "px"))
  .on("mouseout", function() {
    bars.attr("opacity", ${op}).attr("stroke", "none");
    hideTip();
  });` : ""}

if (degenerate) {
  g.append("text").attr("x", w / 2).attr("y", -8).attr("text-anchor", "middle")
    .style("font-size", "9px").style("fill", "${TEXT_DIM}")
    .text("Add a second measure (end) plus a loaded dataset for per-task bars, showing one bar per category for now");
}

window.addEventListener("message", function(e) {
  if (e.data === "export-svg") {
    const s = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([s], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "gantt-chart.svg"; a.click();
    URL.revokeObjectURL(url);
  }
  if (e.data === "export-csv") {
    const rows = tasks.map(t => \`\${t.lane},\${t.label},\${t.start},\${t.end}\`);
    navigator.clipboard.writeText(["lane,label,start,end", ...rows].join("\\n")).catch(() => {});
  }
});

svg_.attr("role", "img").attr("aria-label", \`Gantt chart with \${tasks.length} tasks across \${lanes.length} lanes\`);
`.trim();
}
