import { TEXT_DIM, GRID_DASH } from "./theme";

// Axis style applied after .call(d3.axis...())
// Usage: paste into generated D3 code strings
export const axisStyleSnippet = (selection = "a") => `
  .call(${selection} => {
    ${selection}.select(".domain").remove();
    ${selection}.selectAll("text").style("font-size","10px").style("fill","${TEXT_DIM}");
  })`.trim();

export function gridLinesSnippet(ticks = 5): string {
  return `
g.append("g").attr("class","grid")
  .call(d3.axisLeft(y).ticks(${ticks}).tickSize(-w).tickFormat(()=>""))
  .call(a => {
    a.select(".domain").remove();
    a.selectAll("line").style("stroke","${GRID_DASH}").style("stroke-dasharray","3,3");
  });`.trim();
}

export function rotateXLabels(threshold = 8): string {
  return `
if (data.length > ${threshold}) {
  xAxisG.selectAll("text")
    .attr("transform","rotate(-35)")
    .attr("text-anchor","end")
    .attr("dx","-0.5em").attr("dy","0.5em");
}`.trim();
}