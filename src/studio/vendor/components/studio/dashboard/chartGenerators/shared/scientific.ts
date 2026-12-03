import type { ChartDataRow, VisualChartConfig } from '../types';
import { paletteSnippet, TEXT_DIM } from './theme';

/** Scientific behavior in the ordinary, editable chart generators. */
export function scientificCode(kind: 'line' | 'scatter' | 'heatmap', rows: ChartDataRow[], cfg: VisualChartConfig): string {
  const axis = JSON.stringify(cfg.axisLabelColor || TEXT_DIM);
  const lines = [
    paletteSnippet(cfg.palette),
    'const data=' + JSON.stringify(rows) + ',keys=' + JSON.stringify(cfg.measureKeys) + ',labels=' + JSON.stringify(cfg.scientific?.classLabels ?? {}) + ';',
    "const margin={top:30,right:30,bottom:65,left:75},w=Math.max(40,width-margin.left-margin.right),h=Math.max(40,height-margin.top-margin.bottom);",
    "const g=d3.select(svg).attr('width',width).attr('height',height).append('g').attr('transform','translate('+margin.left+','+margin.top+')');",
    "const valid=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));",
    "const expanded=values=>{const e=d3.extent(values);return e[0]===undefined?[0,1]:e[0]===e[1]?[e[0]-0.5,e[1]+0.5]:e;};",
    "const label=(x,y,text)=>g.append('text').attr('x',x).attr('y',y).attr('text-anchor','middle').attr('fill'," + axis + ").attr('font-size'," + (cfg.fontSize ?? 11) + ").text(text);",
    'const opacity=' + (cfg.opacity ?? 90) / 100 + ';',
  ];
  if (kind === 'heatmap') {
    lines.push(
      "const x=d3.scaleBand().domain(keys).range([0,w]),y=d3.scaleBand().domain(data.map(r=>r.name)).range([0,h]);",
      'const domain=' + JSON.stringify(cfg.scientific?.sharedDomain ?? null) + "||[0,d3.max(data.flatMap(r=>keys.filter(k=>valid(r[k])).map(k=>Number(r[k]))))||1];",
      "const color=d3.scaleSequential(d3.interpolateRgbBasis(COLORS.length>1?COLORS:['#f0f5ff',COLORS[0]])).domain(domain);",
      "g.append('g').attr('transform','translate(0,'+h+')').call(d3.axisBottom(x).tickFormat(k=>labels[k]??k));g.append('g').call(d3.axisLeft(y));",
      "data.forEach(r=>keys.forEach(k=>{const defined=valid(r[k]),value=defined?Number(r[k]):null;",
      "const cell=g.append('rect').attr('x',x(k)).attr('y',y(r.name)).attr('width',x.bandwidth()).attr('height',y.bandwidth()).attr('stroke','#666').attr('fill',defined?color(value):'#999').attr('opacity',opacity);",
      "cell.append('title').text(r.name+' → '+(labels[k]??k)+': '+(defined?value:'undefined denominator'));",
      cfg.showLabels ? "label(x(k)+x.bandwidth()/2,y(r.name)+y.bandwidth()/2,defined?d3.format('.3~g')(value):', ');" : '',
      '}));',
    );
  } else {
    const sx = kind === 'scatter' ? 'r[keys[0]]' : 'r.name';
    const vals = kind === 'scatter' ? '[Number(r[keys[1]])]' : 'keys.filter(k=>valid(r[k])).map(k=>Number(r[k]))';
    lines.push(
      "const points=data.filter(r=>" + (kind === 'scatter' ? 'valid(r[keys[0]])&&valid(r[keys[1]])' : 'valid(r.name)') + ");",
      "const x=d3." + (cfg.scientific?.logX ? "scaleLog" : "scaleLinear") + "().domain(" + (cfg.scientific?.xDomain ? JSON.stringify(cfg.scientific.xDomain) : "expanded(points.map(r=>Number(" + sx + ")))") + ").range([0,w]);",
      "const values=points.flatMap(r=>" + vals + ");",
      cfg.scientific?.logX || cfg.scientific?.logY ? "if(" + (cfg.scientific?.logX ? "points.some(r=>Number(" + sx + ")<=0)||x.domain().some(v=>v<=0)" : 'false') + "||" + (cfg.scientific?.logY ? "values.some(v=>v<=0)" : 'false') + ")throw new Error('Log axes require positive observations and domain bounds.');" : '',
      "const y=d3." + (cfg.scientific?.logY ? "scaleLog" : "scaleLinear") + "().domain([" + (cfg.yAxisMin ?? 'expanded(values)[0]') + "," + (cfg.yAxisMax ?? 'expanded(values)[1]') + "]).range([h,0]);",
      "g.append('g').attr('transform','translate(0,'+h+')').call(d3.axisBottom(x));g.append('g').call(d3.axisLeft(y));",
    );
    if (kind === 'line') lines.push(
      "keys.forEach((key,index)=>{const ordered=[...points].sort((a,b)=>Number(a.name)-Number(b.name));const line=d3.line().defined(r=>valid(r[key])).x(r=>x(Number(r.name))).y(r=>y(Number(r[key]))).curve(d3." + (cfg.scientific?.step === 'before' ? 'curveStepBefore' : 'curveLinear') + ");g.append('path').datum(ordered).attr('d',line).attr('fill','none').attr('stroke',COLORS[index%COLORS.length]).attr('stroke-width',2).attr('opacity',opacity);",
      cfg.showLegend !== false ? "label(w-60,12+index*14,key);" : '',
      '});',
    );
    else lines.push("points.forEach(r=>g.append('circle').attr('cx',x(Number(r[keys[0]]))).attr('cy',y(Number(r[keys[1]]))).attr('r',3).attr('fill',COLORS[0]).attr('opacity',opacity).append('title').text(r.name+': '+r[keys[0]]+', '+r[keys[1]]));");
  }
  lines.push('label(w/2,h+50,' + JSON.stringify(cfg.xAxisTitle ?? '') + ');label(0,-12,' + JSON.stringify(cfg.yAxisTitle ?? '') + ');');
  return lines.join('\n');
}
