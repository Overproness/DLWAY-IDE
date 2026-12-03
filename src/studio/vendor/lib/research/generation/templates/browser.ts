export const TFJS_RUNTIME = String.raw`export function buildModel(tf, doc) {
  const c = doc.values, input = tf.input({shape: doc.architecture.inputShape}), tensors = {input};
  for (const node of doc.compiled.operations) {
    const op = node.operation, args = {}, prefix = "model."+op.id+".";
    for (const [key,value] of Object.entries(c)) if (key.startsWith(prefix)) args[key.slice(prefix.length)] = value;
    const inputs = op.inputs.map(id => tensors[id]); let layer;
    const init = tf.initializers.glorotUniform({seed: c.seed + doc.compiled.operations.indexOf(node)});
    if (op.kind === "pad_channels") {
      // Every stride-th pixel, then channels of zeros after the ones there are, made of built-in layers so the saved model loads anywhere.
      let sampled = args.stride > 1 ? tf.layers.maxPooling2d({poolSize: 1, strides: args.stride, padding: "valid", dataFormat: "channelsLast"}).apply(inputs[0]) : inputs[0];
      const extra = args.channels - inputs[0].shape[3];
      if (extra > 0) {
        const zeros = tf.layers.conv2d({filters: extra, kernelSize: 1, useBias: false, kernelInitializer: "zeros", trainable: false, dataFormat: "channelsLast"}).apply(sampled);
        sampled = tf.layers.concatenate({axis: -1}).apply([sampled, zeros]);
      }
      tensors[op.id] = sampled; continue;
    }
    switch(op.kind) {
      case "dense": layer=tf.layers.dense({units: args.units, useBias: args.bias, kernelInitializer: init, biasInitializer: "zeros"}); break;
      case "conv2d": layer=tf.layers.conv2d({filters: args.filters, kernelSize: args.kernelSize, strides: args.stride, padding: args.padding, dataFormat: "channelsLast", dilationRate: 1, useBias: args.bias, kernelInitializer: init, biasInitializer: "zeros"}); break;
      case "maxpool2d": layer=tf.layers.maxPooling2d({poolSize: args.kernelSize, strides: args.stride, padding: args.padding, dataFormat: "channelsLast"}); break;
      case "avgpool2d": layer=tf.layers.averagePooling2d({poolSize: args.kernelSize, strides: args.stride, padding: args.padding, dataFormat: "channelsLast"}); break;
      case "flatten": layer=tf.layers.flatten({dataFormat: "channelsLast"}); break;
      case "globalavgpool2d": layer=tf.layers.globalAveragePooling2d({dataFormat: "channelsLast"}); break;
      case "dropout": layer=tf.layers.dropout({rate: args.rate, seed: c.seed}); break;
      case "batchnorm": layer=tf.layers.batchNormalization({axis: -1, epsilon: args.epsilon, momentum: 1-args.momentum, center: args.affine, scale: args.affine}); break;
      case "add": layer=tf.layers.add({}); break;
      case "concat": layer=tf.layers.concatenate({axis: args.axis+1}); break;
      case "relu": case "sigmoid": case "tanh": case "softmax": layer=tf.layers.activation({activation: op.kind}); break;
      default: throw Error("Unsupported operation: "+op.kind);
    }
    tensors[op.id] = layer.apply(inputs.length===1 ? inputs[0] : inputs);
  }
  return tf.model({inputs: input, outputs: tensors[doc.architecture.outputId]});
}
function randomGenerator(seed) { let state=seed>>>0; return () => { state=(1664525*state+1013904223)>>>0; return state/4294967296; }; }
function shuffle(values, random) { for(let i=values.length-1;i>0;i--) {const j=Math.floor(random()*(i+1)); [values[i],values[j]]=[values[j],values[i]];} return values; }
function pixelsOf(text, width) { const binary=atob(text); if(binary.length!==width) throw Error("A picture does not match the model input; bind the dataset again."); return Array.from({length:width},(_,i)=>binary.charCodeAt(i)/255); }
// Training pictures only: shift by up to augmentCrop pixels (zeros filling in) and mirror half of them, as pad-and-crop and a horizontal flip do.
export function augmentRows(rows, shape, c, random) {
  const [h,w,ch]=shape, pad=c.augmentCrop|0;
  return rows.map(row=>{
    const dy=pad?Math.floor(random()*(2*pad+1))-pad:0, dx=pad?Math.floor(random()*(2*pad+1))-pad:0, flip=!!c.augmentFlip&&random()<0.5, out=new Array(row.length).fill(0);
    for(let y=0;y<h;y++){const sy=y+dy;if(sy<0||sy>=h)continue;for(let x=0;x<w;x++){const sx=(flip?w-1-x:x)+dx;if(sx<0||sx>=w)continue;for(let k=0;k<ch;k++)out[(y*w+x)*ch+k]=row[(sy*w+sx)*ch+k];}}
    return out;
  });
}
export function prepareData(doc, supplied) {
  const c=doc.values, shape=doc.architecture.inputShape, width=shape.reduce((a,b)=>a*b,1), classification=doc.task.includes("classification"), random=randomGenerator(c.seed);
  let x=[], y=[], explicit=null, classes=[...c.classOrder], identity=null;
  if(doc.mode==="smoke") {
    classes=classification?Array.from({length:doc.outputSize},(_,i)=>String(i)):[];
    for(let i=0;i<96;i++){const row=Array.from({length:width},()=>random()*2-1); const target=classification?i%doc.outputSize:row[0]*0.7+0.1; if(classification)row[0]+=target*0.4; x.push(row); y.push(target);}
  } else if(supplied?.[0]&&typeof supplied[0].__pixels==="string") {
    if(classification&&classes.length!==doc.outputSize)throw Error("Set class order to match the output head.");
    x=supplied.map(row=>pixelsOf(row.__pixels,width));
    y=supplied.map(row=>classes.indexOf(String(row[c.label])));
    if(c.splitColumn)explicit=supplied.map(row=>String(row[c.splitColumn]));
    identity=supplied.map(row=>row.__pixels);
  } else {
    if(!supplied?.length)throw Error("Bind an explicit full dataset; synthetic data is smoke-only.");
    if(c.features.length!==width)throw Error("Feature count differs from model input.");
    if(classification&&classes.length!==doc.outputSize)throw Error("Set class order to match the output head.");
    x=supplied.map(row=>c.features.map(key=>{if(row[key]===""||row[key]===null||row[key]===undefined)throw Error("Missing feature: "+key);return Number(row[key]);}));
    y=supplied.map(row=>{if(row[c.label]===""||row[c.label]===null||row[c.label]===undefined)throw Error("Missing target: "+c.label);return classification?classes.indexOf(String(row[c.label])):Number(row[c.label]);});
    if(c.splitColumn)explicit=supplied.map(row=>String(row[c.splitColumn]));
  }
  if(x.some(row=>row.some(value=>!Number.isFinite(value)))||y.some(value=>!Number.isFinite(value)||classification&&value<0))throw Error("Invalid/nonfinite features or unknown classes.");
  const splits={train:[],validation:[],test:[]};
  if(explicit)explicit.forEach((split,i)=>{if(!splits[split])throw Error("Unknown split label.");splits[split].push(i);});
  else {
    const groups=classification?classes.map((_,label)=>y.map((value,i)=>value===label?i:-1).filter(i=>i>=0)):[y.map((_,i)=>i)];
    for(const group of groups){shuffle(group,random);const nt=Math.max(1,Math.round(group.length*c.testFraction)),nv=Math.max(1,Math.round(group.length*c.validationFraction)); splits.test.push(...group.slice(0,nt));splits.validation.push(...group.slice(nt,nt+nv));splits.train.push(...group.slice(nt+nv));}
  }
  if(Object.values(splits).some(split=>split.length===0))throw Error("Each split must contain observations.");
  const mean=Array(width).fill(0),scale=Array(width).fill(1);
  if(c.normalization==="standard"||c.normalization==="pixel_mean")for(let col=0;col<width;col++){mean[col]=splits.train.reduce((sum,i)=>sum+x[i][col],0)/splits.train.length; if(c.normalization==="standard")scale[col]=Math.sqrt(splits.train.reduce((sum,i)=>sum+(x[i][col]-mean[col])**2,0)/splits.train.length)||1;}
  if(c.normalization==="per_channel"){
    // Pictures are height, width, channel: value j belongs to channel j % channels.
    const channels=shape[2],given=text=>String(text??"").trim()?String(text).split(",").map(Number):null,givenMean=given(c.channelMean),givenStd=given(c.channelStd),count=splits.train.length*width/channels;
    for(let k=0;k<channels;k++){
      let m=givenMean?givenMean[k]:0;
      if(!givenMean){for(const i of splits.train)for(let j=k;j<width;j+=channels)m+=x[i][j];m/=count;}
      let s=givenStd?givenStd[k]:0;
      if(!givenStd){for(const i of splits.train)for(let j=k;j<width;j+=channels)s+=(x[i][j]-m)**2;s=Math.sqrt(s/count)||1;}
      for(let j=k;j<width;j+=channels){mean[j]=m;scale[j]=s;}
    }
  }
  const normalized=x.map(row=>row.map((v,i)=>(v-mean[i])/scale[i]));
  return {x:normalized,y,classes,splits,preprocessing:{mean,scale},raw:identity??x,values:x};
}
export async function trainEvaluate(tf, doc, supplied, onObservation=()=>{}, cancelled=()=>false) {
  const c=doc.values,data=prepareData(doc,supplied),classification=doc.task.includes("classification"),model=buildModel(tf,doc),history=[];
  if(doc.architecture.layout==="NCHW")throw Error("Browser CNN requires NHWC; select native PyTorch for NCHW.");
  if(c.weightDecay!==0||c.gradientClip!==0||c.accumulationSteps!==1)throw Error("Unsupported browser optimizer option.");
  const optimizer=c.optimizer==="adam"?tf.train.adam(c.learningRate,c.beta1,c.beta2,c.epsilon):c.momentum===0?tf.train.sgd(c.learningRate):tf.train.momentum(c.learningRate,c.momentum,false);
  const loss=classification ? ((actual,output)=>doc.architecture.output==="logits"?tf.losses.softmaxCrossEntropy(actual,output):tf.metrics.categoricalCrossentropy(actual,output)) : "meanSquaredError";
  model.compile({optimizer,loss});
  const x=(split)=>tf.tensor(data.splits[split].flatMap(i=>data.x[i]),[data.splits[split].length,...doc.architecture.inputShape]);
  const y=(split)=>classification?tf.tidy(()=>tf.oneHot(tf.tensor1d(data.splits[split].map(i=>data.y[i]),"int32"),doc.outputSize)):tf.tensor2d(data.splits[split].map(i=>[data.y[i]]));
  const trainX=x("train"),trainY=y("train"),valX=x("validation"),valY=y("validation");
  const initial=model.getWeights().map(weight=>weight.clone());let best=Infinity,stale=0,bestWeights=null;
  try {
    for(let epoch=0;epoch<c.epochs;epoch++) {
      if(cancelled())throw Error("CANCELLED");
      const order=Array.from({length:data.splits.train.length},(_,i)=>i);if(c.shuffle)shuffle(order,randomGenerator(c.seed+epoch+1));
      const augmented=(c.augmentFlip===true||c.augmentCrop>0)&&doc.architecture.inputShape.length===3;
      const epochX=augmented
        ? tf.tensor(augmentRows(order.map(i=>data.values[data.splits.train[i]]),doc.architecture.inputShape,c,randomGenerator((c.seed+1)*7919+epoch)).flatMap(row=>row.map((v,i)=>(v-data.preprocessing.mean[i])/data.preprocessing.scale[i])),[order.length,...doc.architecture.inputShape])
        : tf.tidy(()=>tf.gather(trainX,tf.tensor1d(order,"int32")));
      const epochY=tf.tidy(()=>tf.gather(trainY,tf.tensor1d(order,"int32")));
      let observed;try{observed=await model.fit(epochX,epochY,{epochs:1,batchSize:c.batchSize,shuffle:false,validationData:[valX,valY],verbose:0,yieldEvery:"batch",callbacks:{onBatchEnd:()=>{if(cancelled())model.stopTraining=true;}}});}finally{epochX.dispose();epochY.dispose();}
      for(const [split,key]of [["train","loss"],["validation","val_loss"]]){const value=Number(observed.history[key][0]);if(!Number.isFinite(value))throw Error("Nonfinite training loss.");const row={epoch:epoch+1,split,metric:"loss",value,unit:"value"};history.push(row);onObservation(row);}
      const validation=Number(observed.history.val_loss[0]);
      if(validation<best){best=validation;stale=0;if(c.checkpointSelection==="best_validation"){bestWeights?.forEach(t=>t.dispose());bestWeights=model.getWeights().map(t=>t.clone());}}else stale++;
      if(c.scheduler==="step"&&(epoch+1)%c.scheduleStep===0)optimizer.setLearningRate(c.learningRate*c.scheduleGamma**Math.floor((epoch+1)/c.scheduleStep));
      else if(c.scheduler==="multistep"){const passed=String(c.scheduleMilestones).split(",").map(part=>Number(part.trim())).filter(milestone=>milestone>0&&milestone<=epoch+1).length;optimizer.setLearningRate(c.learningRate*c.scheduleGamma**passed);}
      else if(c.scheduler==="cosine")optimizer.setLearningRate(c.scheduleMinimum+(c.learningRate-c.scheduleMinimum)*(1+Math.cos(Math.PI*(epoch+1)/c.epochs))/2);
      if(c.earlyStoppingPatience&&stale>=c.earlyStoppingPatience)break;
    }
    if(cancelled())throw Error("CANCELLED");
    const current=model.getWeights();let changed=false;
    // Read asynchronously: a graphics backend cannot always be read at once.
    for(let i=0;i<current.length&&!changed;i++){const a=await current[i].data(),b=await initial[i].data();changed=a.some((v,j)=>Math.abs(v-b[j])>1e-9);}
    if(!changed)throw Error("No trainable weights changed.");
    if(bestWeights)model.setWeights(bestWeights);
    let checkpoint;await model.save(tf.io.withSaveHandler(async artifacts=>{checkpoint=artifacts;return {modelArtifactsInfo:{dateSaved:new Date(),modelTopologyType:"JSON"}};}));
    const restored=await tf.loadLayersModel(tf.io.fromMemory(checkpoint));
    const testX=x(c.evaluationSplit),output=model.predict(testX),again=restored.predict(testX);
    const gap=tf.tidy(()=>tf.max(tf.abs(tf.sub(output,again))));const roundtrip=(await gap.data())[0];gap.dispose(); if(roundtrip>1e-5)throw Error("Checkpoint reload predictions differ.");
    const values=await output.array(),classes=data.classes,confusion=classification?classes.map(()=>classes.map(()=>0)):[],predictions=[];
    let correct=0,mse=0,mae=0;
    data.splits[c.evaluationSplit].forEach((index,i)=>{const raw=values[i],scores=classification?doc.architecture.output==="logits"?(()=>{const max=Math.max(...raw),exp=raw.map(v=>Math.exp(v-max)),sum=exp.reduce((a,b)=>a+b,0);return exp.map(v=>v/sum);})():raw:[];const predicted=classification?scores.indexOf(Math.max(...scores)):raw[0],actual=data.y[index];if(classification){confusion[actual][predicted]++;if(actual===predicted)correct++;}else{mse+=(actual-predicted)**2;mae+=Math.abs(actual-predicted);}predictions.push({rowId:String(index),actual,predicted,scores});});
    const metric=(name,definition,unit,averaging="none")=>({name,definition,unit,split:c.evaluationSplit,averaging,direction:classification?"higher":"lower"});
    const n=predictions.length;let metrics;
    if(classification){const supports=confusion.map(row=>row.reduce((a,b)=>a+b,0)),f1=confusion.map((row,i)=>{const denom=supports[i]+confusion.reduce((sum,r)=>sum+r[i],0);return denom?2*row[i]/denom:0;});const score=c.averaging==="micro"?correct/n:c.averaging==="weighted"?f1.reduce((sum,v,i)=>sum+v*supports[i],0)/n:f1.reduce((a,b)=>a+b,0)/classes.length;metrics=[{metric:metric("accuracy","Correct predictions / full split size","fraction"),value:correct/n},{metric:metric(c.averaging+"_f1","F1 over the declared complete class vocabulary","fraction",c.averaging),value:score}];}
    else metrics=[{metric:metric("mse","Mean squared error","value"),value:mse/n},{metric:metric("mae","Mean absolute error","value"),value:mae/n}];
    output.dispose();again.dispose();testX.dispose();restored.dispose();
    return {history,metrics,classes,confusion,predictions,preprocessing:data.preprocessing,dataIdentity:{source:doc.mode==="smoke"?"tfjs-synthetic-v1":"bound-rows",features:data.raw,targets:data.y,classes:data.classes,splits:data.splits},checkpoint,checks:[{name:"model_contract",passed:true,detail:"Output shape and finite loss verified"},{name:"training",passed:true,detail:"Trainable weights changed"},{name:"checkpoint_roundtrip",passed:true,detail:"Fresh model predictions agree within 1e-5"},{name:"evaluation",passed:true,detail:"Full held-out split, no fit during evaluation"}]};
  } finally {initial.forEach(t=>t.dispose());bestWeights?.forEach(t=>t.dispose());trainX.dispose();trainY.dispose();valX.dispose();valY.dispose();model.dispose();optimizer.dispose();}
}
`;
export const TFJS_CLI = String.raw`import * as tf from "@tensorflow/tfjs";
import {readFile,writeFile,mkdir,readdir} from "node:fs/promises";
import {createHash} from "node:crypto";
import {trainEvaluate} from "./src/runtime.mjs";
import {plotRun} from "./plot_results.mjs";
const args=process.argv.slice(2),get=(key,fallback)=>args.includes(key)?args[args.indexOf(key)+1]:fallback;
const configPath=get("--config","configs/smoke.json"),id=get("--run-id",null);
if(!id||!/^[-\w]+$/.test(id))throw Error("Supply a safe --run-id");
const doc=JSON.parse(await readFile(configPath,"utf8"));await tf.setBackend("cpu");await tf.ready();
if(doc.values.device==="gpu")console.log("device gpu is the browser's graphics card; this Node runner uses the CPU.");
const schema=JSON.parse(await readFile("configs/schema.json","utf8"));
for(const [key,value] of Object.entries(doc.values)){
  const rule=schema.properties[key];if(!rule)throw Error("Unknown config field: "+key);
  const type=Array.isArray(value)?"array":typeof value;
  if(rule.type==="integer"?!Number.isInteger(value):type!==rule.type)throw Error("Invalid config type: "+key);
  if(type==="number"&&(!Number.isFinite(value)||value<(rule.minimum??-Infinity)||value>(rule.maximum??Infinity)||value>=(rule.exclusiveMaximum??Infinity)))throw Error("Invalid config range: "+key);
  if(rule.enum&&!rule.enum.includes(value))throw Error("Invalid config choice: "+key);
  if(type==="array"&&value.some(item=>typeof item!=="string"))throw Error("Invalid config list: "+key);
}
for(const key of [...schema.required,...(schema.allOf??[]).flatMap(rule=>Object.entries(rule.if.properties).every(([key,test])=>test.enum.includes(doc.values[key]))?rule.then.required:[])])if(!(key in doc.values))throw Error("Missing config field: "+key);
if(doc.values.testFraction+doc.values.validationFraction>=1)throw Error("No training split remains.");
const spec=JSON.parse(await readFile("research/spec.json","utf8")),generation=JSON.parse(await readFile(".dlway/research/generation.json","utf8"));
if(doc.specHash!==spec.hash)throw Error("Config/spec identity mismatch.");
const startedAt=Date.now();let sequence=0;
const root="runs/"+id;await mkdir("runs",{recursive:true});await mkdir(root,{recursive:false});
let supplied=null;if(doc.mode==="full")supplied=JSON.parse(await readFile(doc.values.dataPath,"utf8"));
const result=await trainEvaluate(tf,doc,supplied,row=>console.log("DLWAY_RESEARCH_EVENT "+JSON.stringify({schemaVersion:1,runId:id,sequence:++sequence,type:"epoch_metric",observation:row})));
await writeFile(root+"/config.json",JSON.stringify(doc,null,2));
await writeFile(root+"/metrics.json",JSON.stringify(result.metrics,null,2));await writeFile(root+"/history.json",JSON.stringify(result.history,null,2));
await writeFile(root+"/predictions.json",JSON.stringify(result.predictions,null,2));
await writeFile(root+"/model.json",JSON.stringify({modelTopology:result.checkpoint.modelTopology,weightSpecs:result.checkpoint.weightSpecs}));
await writeFile(root+"/weights.bin",Buffer.from(result.checkpoint.weightData));
await writeFile(root+"/preprocessing.json",JSON.stringify(result.preprocessing,null,2));
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const canonical=value=>Array.isArray(value)?"["+value.map(canonical).join(",")+"]":value&&typeof value==="object"?"{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}":JSON.stringify(value);
const code={};async function collect(path=""){for(const entry of await readdir(path||".",{withFileTypes:true})){if(["node_modules","runs",".venv",".git"].includes(entry.name))continue;const name=path?path+"/"+entry.name:entry.name;if(entry.isDirectory())await collect(name);else if(name.endsWith(".mjs"))code[name]=await readFile(name,"utf8");}}await collect();
const artifacts=[];for(const name of ["config.json","metrics.json","history.json","predictions.json","model.json","weights.bin","preprocessing.json"]){const bytes=await readFile(root+"/"+name);artifacts.push({path:root+"/"+name,hash:hash(bytes),size:bytes.byteLength,kind:name==="weights.bin"?"checkpoint":name.split(".")[0],location:"export",blobHash:null});}
const run={schemaVersion:1,id,projectId:spec.projectId,sessionId:spec.sessionId,experimentId:doc.experimentId,generationId:generation.id,specHash:spec.hash,configHash:hash(canonical(doc.values)),codeHash:hash(canonical(code)),dataHash:hash(canonical(result.dataIdentity)),config:doc.values,mode:doc.mode,runtime:"TensorFlow.js 4.22 CPU CLI",environment:{node:process.version,tfjs:tf.version.tfjs,backend:"cpu"},status:"completed",history:result.history,metrics:result.metrics,classes:result.classes,confusion:result.confusion,predictions:result.predictions,artifacts,checks:result.checks,diagnostic:null,startedAt,finishedAt:Date.now()};
await writeFile(root+"/run.json",JSON.stringify(run,null,2));
await plotRun(run,JSON.parse(await readFile("figures/specs.json","utf8")));
await writeFile(root+"/validation.json",JSON.stringify({checks:result.checks,config:doc.values,weightsHash:hash(Buffer.from(result.checkpoint.weightData))},null,2));
console.log("Completed real train/evaluate/save/load. Metrics: "+JSON.stringify(result.metrics));
`;
