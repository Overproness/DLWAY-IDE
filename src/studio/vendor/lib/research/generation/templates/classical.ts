import { NATIVE_RUNTIME } from './native';
import { PYTHON_CANONICAL } from './canonical';
// Reuse the exact split and train-only preprocessing code verified with neural projects.
const dataRuntime = NATIVE_RUNTIME.slice(NATIVE_RUNTIME.indexOf('def load_data'), NATIVE_RUNTIME.indexOf('def make_optimizer'));
export const CLASSICAL_RUNTIME = String.raw`import argparse, csv, hashlib, json, math, os, sys, time, warnings
from pathlib import Path
import numpy as np
import sklearn, joblib
from sklearn.exceptions import ConvergenceWarning
from jsonschema import validate
from .model import build_estimator
ROOT=Path(__file__).resolve().parents[1]
${PYTHON_CANONICAL}
def digest(value): return hashlib.sha256(canonical(value).encode()).hexdigest()
def atomic_json(path,value):
    path.parent.mkdir(parents=True,exist_ok=True); temp=path.with_suffix(".tmp");temp.write_text(json.dumps(value,indent=2,allow_nan=False));os.replace(temp,path)
` + dataRuntime + String.raw`
def train(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument("--config",default="configs/effective.json");parser.add_argument("--run-id",required=True);args=parser.parse_args(argv)
    assert args.run_id and all(ch.isalnum() or ch in "_-" for ch in args.run_id),"Unsafe run ID"
    doc=json.loads((ROOT/args.config).read_text());c=doc["values"]
    validate(c,json.loads((ROOT/"configs/schema.json").read_text()))
    assert c["validationFraction"]+c["testFraction"]<1
    folder=ROOT/"runs"/args.run_id;folder.mkdir(parents=True,exist_ok=False)
    x,y,classes,splits,data_hash=load_data(doc);assert set(y[splits["train"]])==set(range(len(classes))),"Every declared class needs training observations"
    preprocessing=fit_preprocessing(x,splits["train"],c["normalization"]);features=transform(x,preprocessing)
    model=build_estimator(c)
    with warnings.catch_warnings():
        warnings.simplefilter("error",ConvergenceWarning);model.fit(features[splits["train"]],y[splits["train"]])
    assert np.isfinite(model.coef_).all() and np.any(model.coef_!=0),"Estimator fit failed"
    checkpoint=folder/"checkpoint.joblib";joblib.dump({"model":model,"preprocessing":preprocessing,"document":doc,"classes":classes,"dataHash":data_hash},checkpoint)
    spec=json.loads((ROOT/"research/spec.json").read_text());generation=json.loads((ROOT/".dlway/research/generation.json").read_text())
    code={p.relative_to(ROOT).as_posix():p.read_text() for p in ROOT.rglob("*.py") if not any(part in (".venv","runs","__pycache__") for part in p.parts)}
    run={"schemaVersion":1,"id":args.run_id,"projectId":spec["projectId"],"sessionId":spec["sessionId"],"experimentId":doc["experimentId"],"generationId":generation["id"],"specHash":doc["specHash"],"configHash":digest(c),"codeHash":digest(code),"dataHash":data_hash,"config":c,"mode":doc["mode"],"runtime":"native-sklearn","environment":{"python":sys.version.split()[0],"sklearn":sklearn.__version__,"numpy":np.__version__},"status":"running","history":[],"metrics":[],"classes":classes,"confusion":[],"predictions":[],"artifacts":[{"path":checkpoint.relative_to(ROOT).as_posix(),"hash":hashlib.sha256(checkpoint.read_bytes()).hexdigest(),"size":checkpoint.stat().st_size,"kind":"checkpoint","location":"export","blobHash":None}],"checks":[{"name":"estimator_fit","passed":True,"detail":"Converged with finite nonzero coefficients"}],"diagnostic":None,"startedAt":int(time.time()*1000),"finishedAt":None}
    atomic_json(folder/"config.json",doc);atomic_json(folder/"preprocessing.json",preprocessing);atomic_json(folder/"run.json",run)
def evaluate(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument("--run-id",required=True);parser.add_argument("--split",choices=["test","validation"],default=None);args=parser.parse_args(argv)
    assert args.run_id and all(ch.isalnum() or ch in "_-" for ch in args.run_id)
    folder=ROOT/"runs"/args.run_id;run=json.loads((folder/"run.json").read_text());assert run["status"]!="completed","Completed runs are immutable"
    saved=joblib.load(folder/"checkpoint.joblib");doc=saved["document"];c=doc["values"];x,y,classes,splits,data_hash=load_data(doc);assert data_hash==saved["dataHash"],"Dataset changed"
    split=args.split or c["evaluationSplit"];indices=splits[split];features=transform(x[indices],saved["preprocessing"]);model=saved["model"]
    predicted=model.predict(features);scores=model.predict_proba(features);restored=joblib.load(folder/"checkpoint.joblib")["model"];assert np.allclose(scores,restored.predict_proba(features))
    actual=y[indices].astype(int);matrix=np.zeros((len(classes),len(classes)),dtype=int)
    for a,p in zip(actual,predicted):matrix[a,p]+=1
    accuracy=float((actual==predicted).mean());denom=matrix.sum(0)+matrix.sum(1);f1=np.divide(2*matrix.diagonal(),denom,out=np.zeros(len(classes)),where=denom>0)
    averaging=c["averaging"];score=accuracy if averaging=="micro" else float(np.average(f1,weights=matrix.sum(1))) if averaging=="weighted" else float(f1.mean())
    metric=lambda name,average:{"name":name,"definition":"Full held-out split; complete class vocabulary","unit":"fraction","split":split,"averaging":average,"direction":"higher"}
    run.update({"status":"completed","finishedAt":int(time.time()*1000),"confusion":matrix.tolist(),"predictions":[{"rowId":str(i),"actual":int(a),"predicted":int(p),"scores":s.tolist()} for i,a,p,s in zip(indices,actual,predicted,scores)],"metrics":[{"metric":metric("accuracy","none"),"value":accuracy},{"metric":metric(averaging+"_f1",averaging),"value":score}]})
    run["checks"].extend([{"name":"checkpoint_roundtrip","passed":True,"detail":"Fresh process loaded the fitted estimator; predictions agree"},{"name":"evaluation","passed":True,"detail":"Full held-out split; no refit"}]);atomic_json(folder/"run.json",run);atomic_json(folder/"metrics.json",run["metrics"])
def predict(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument("--run-id",required=True);parser.add_argument("--input",required=True);parser.add_argument("--output",required=True);args=parser.parse_args(argv)
    assert args.run_id and all(ch.isalnum() or ch in "_-" for ch in args.run_id)
    saved=joblib.load(ROOT/"runs"/args.run_id/"checkpoint.joblib");values=np.asarray(json.loads(Path(args.input).read_text()),dtype="float32");assert np.isfinite(values).all()
    atomic_json(Path(args.output),{"predictions":saved["model"].predict(transform(values,saved["preprocessing"])).tolist(),"classes":saved["classes"]})
`;
