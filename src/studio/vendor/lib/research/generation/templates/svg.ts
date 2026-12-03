export const SVG_PLOTS = String.raw`import {readFile,writeFile,mkdir} from "node:fs/promises";
import {createHash} from "node:crypto";
import {figureMeasurements} from "./src/measurements.mjs";
const esc=value=>String(value??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
export async function plotRun(run,figures){
 const dir="runs/"+run.id+"/figures";await mkdir(dir,{recursive:true});const statuses=[],artifacts=[],colors=["#6366f1","#06b6d4","#10b981","#f59e0b","#ef4444","#8b5cf6"];
 for(const figure of figures.filter(f=>f.included)){
  const data=figureMeasurements(figure,run);statuses.push({figureId:figure.id,status:data.status,...(data.status==="ready"?{}:{reason:data.reason})});if(data.status!=="ready")continue;
  const w=data.chartType==="heatmap"?Math.max(560,data.measures.length*40):560,h=data.chartType==="heatmap"?Math.max(300,data.rows.length*24):300;
  const valid=v=>v!==null&&v!==undefined&&Number.isFinite(Number(v)),extent=vs=>{const lo=Math.min(...vs),hi=Math.max(...vs);return lo===hi?[lo-0.5,hi+0.5]:[lo,hi];};
  let body='<rect width="100%" height="100%" fill="white"/><g transform="translate(80,35)">';
  const label=(x,y,text,anchor="middle")=>{body+='<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'">'+esc(text)+'</text>';};
  if(data.chartType==="heatmap"){
   const cw=w/data.measures.length,ch=h/data.rows.length,max=data.domain?.[1]??1;
   data.rows.forEach((row,i)=>{label(-5,i*ch+ch/2,row[data.columns[0]],"end");data.measures.forEach((key,j)=>{const value=row[key],level=valid(value)?Math.round(240-180*Number(value)/max):160;body+='<rect x="'+j*cw+'" y="'+i*ch+'" width="'+cw+'" height="'+ch+'" fill="'+(valid(value)?'rgb('+level+','+level+',255)':'#aaa')+'" stroke="#888"/>';label(j*cw+cw/2,i*ch+ch/2,valid(value)?Number(value).toPrecision(3):'undefined');});});
   data.measures.forEach((key,j)=>label(j*cw+cw/2,h+20,data.labels?.[key]??key));
  }else if(data.chartType==="column"){
   const max=Math.max(1,...data.rows.map(row=>Number(row[data.measures[0]]))),cell=w/data.rows.length;
   data.rows.forEach((row,i)=>{const value=Number(row[data.measures[0]]),size=h*value/max;body+='<rect x="'+i*cell+'" y="'+(h-size)+'" width="'+cell*0.8+'" height="'+size+'" fill="'+colors[0]+'"/>';label(i*cell,h+20,row[data.columns[0]],"start");label(i*cell,h-size-5,value.toPrecision(5),"start");});
  }else{
   const scatter=data.chartType==="scatter",xkey=scatter?data.measures[0]:data.columns[0],keys=scatter?[data.measures[1]]:data.measures;
   const rows=[...data.rows].filter(row=>valid(row[xkey])).sort((a,b)=>Number(a[xkey])-Number(b[xkey]));
   const xd=data.xDomain??extent(rows.map(row=>Number(row[xkey]))),yd=data.yDomain??extent(rows.flatMap(row=>keys.filter(k=>valid(row[k])).map(k=>Number(row[k]))));
   const x=v=>(Number(v)-xd[0])/(xd[1]-xd[0])*w,y=v=>h-(Number(v)-yd[0])/(yd[1]-yd[0])*h;
   body+='<path d="M0,0V'+h+'H'+w+'" fill="none" stroke="#777"/>';
   for(let i=0;i<=4;i++){const xv=xd[0]+(xd[1]-xd[0])*i/4,yv=yd[0]+(yd[1]-yd[0])*i/4;label(x(xv),h+20,xv.toPrecision(3));label(-5,y(yv),yv.toPrecision(3),"end");}
   keys.forEach((key,index)=>{let path="",previous=false;rows.forEach(row=>{if(!valid(row[key])){previous=false;return;}const px=x(row[xkey]),py=y(row[key]);if(scatter)body+='<circle cx="'+px+'" cy="'+py+'" r="3" fill="'+colors[index%colors.length]+'"><title>'+esc(row[data.columns[0]])+'</title></circle>';else{path+=previous?(data.step==="before"?'V'+py+'H'+px:'L'+px+','+py):'M'+px+','+py;previous=true;}});if(!scatter){body+='<path d="'+path+'" fill="none" stroke="'+colors[index%colors.length]+'" stroke-width="2"/>';label(w-100,12+index*14,key);}});
  }
  label(w/2,-12,figure.title+' ('+run.mode+')');label(w/2,h+50,figure.xLabel);label(-55,-12,figure.yLabel);body+='</g>';
  const name=createHash("sha256").update(figure.id).digest("hex").slice(0,16);
  await writeFile(dir+"/"+name+".svg",'<svg xmlns="http://www.w3.org/2000/svg" width="'+(w+130)+'" height="'+(h+100)+'" style="font:11px sans-serif">'+body+'</svg>');
  await writeFile(dir+"/"+name+".json",JSON.stringify({figure,runId:run.id,specHash:run.specHash,configHash:run.configHash,data},null,2));
  for(const extension of ["svg","json"]){const path=dir+"/"+name+"."+extension,bytes=await readFile(path);artifacts.push({path,hash:createHash("sha256").update(bytes).digest("hex"),size:bytes.byteLength,kind:"figure_"+extension,location:"export",blobHash:null});}
 }
 await writeFile(dir+"/status.json",JSON.stringify(statuses,null,2));await writeFile(dir+"/artifacts.json",JSON.stringify({runId:run.id,specHash:run.specHash,configHash:run.configHash,artifacts},null,2));return statuses;
}
if(process.argv[1]?.endsWith("plot_results.mjs")){const args=process.argv.slice(2),id=args[args.indexOf("--run-id")+1];if(!/^[-\w]+$/.test(id??""))throw Error("Supply --run-id");await plotRun(JSON.parse(await readFile("runs/"+id+"/run.json","utf8")),JSON.parse(await readFile("figures/specs.json","utf8")));}
`;
