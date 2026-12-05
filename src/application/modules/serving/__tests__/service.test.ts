import { describe, it, expect } from 'vitest';
import {
    generateNativeServeScript,
    generateNativeRequirements,
    generateTorchserveHandler,
    buildArchiverArgs,
    generateTfServingConfig,
    isServerCompatible,
    generateNativeDockerfile,
    generateTorchserveDockerfile,
    generateDockerCompose,
    buildNativeStartJobSpec,
    buildArchiverJobSpec,
    buildTorchserveStartJobSpec,
    modelBuilderOnnxPath,
} from '../service';

describe('generateNativeServeScript', () => {
    const code = generateNativeServeScript({ modelPath: '/root/dlway/runs/run1/model.onnx', port: 8080 });

    it('serves the named ONNX model through ONNX Runtime, overridable with --model', () => {
        expect(code).toContain('MODEL_PATH = "/root/dlway/runs/run1/model.onnx"');
        expect(code).toContain('import onnxruntime as ort');
        expect(code).toContain('ort.InferenceSession(MODEL_PATH');
        expect(code).toContain('parser.add_argument("--model", default=MODEL_PATH');
    });

    it('takes {"inputs": rows}: one row on its own is a batch of one, flat rows take the model\'s fixed shape', () => {
        expect(code).toContain('payload.get("inputs")');
        expect(code).toContain('return x[None, ...]');
        expect(code).toContain('x = x.reshape([x.shape[0]] + dims)');
        expect(code).toContain('{first.name: shaped(rows, first)}');
    });

    it('exposes /health, / and /predict routes', () => {
        expect(code).toContain('if self.path == "/health"');
        expect(code).toContain('elif self.path == "/":');
        expect(code).toContain('if self.path != "/predict"');
    });

    it('defaults to the requested port and localhost', () => {
        expect(code).toContain('parser.add_argument("--port", type=int, default=8080)');
        expect(code).toContain('parser.add_argument("--host", default="127.0.0.1")');
    });

    it('never imports fastapi/uvicorn — stdlib only, and says what to install when onnxruntime is missing', () => {
        expect(code).not.toMatch(/^import (fastapi|uvicorn)|^from (fastapi|uvicorn)/im);
        expect(code).toContain('from http.server import BaseHTTPRequestHandler, HTTPServer');
        expect(code).toContain('pip install onnxruntime numpy');
    });

    it('no longer depends on the retired ML Studio inference script', () => {
        expect(code).not.toContain('inference.py');
    });
});

describe('generateNativeRequirements', () => {
    it('is ONNX Runtime and numpy — no web framework, no torch', () => {
        expect(generateNativeRequirements()).toBe('onnxruntime\nnumpy\n');
    });
});

describe('generateTorchserveHandler', () => {
    const handler = generateTorchserveHandler();

    it('loads the archive\'s serialized ONNX file with ONNX Runtime', () => {
        expect(handler).toContain('context.manifest["model"]["serializedFile"]');
        expect(handler).toContain('ort.InferenceSession(');
        expect(handler).not.toContain('class MLP');
    });

    it('extends BaseHandler with the four-stage TorchServe interface', () => {
        expect(handler).toContain('class Handler(BaseHandler):');
        expect(handler).toContain('def initialize(self, context):');
        expect(handler).toContain('def preprocess(self, data):');
        expect(handler).toContain('def inference(self, batches):');
        expect(handler).toContain('def postprocess(self, answers):');
    });
});

describe('buildArchiverArgs', () => {
    it('builds the exact torch-model-archiver argv (vector args, no shell string)', () => {
        const args = buildArchiverArgs({ modelName: 'bold-fox', modelPath: '/runs/run1/model.pt', handlerPath: '/handler.py', exportDir: '/export' });
        expect(args).toEqual([
            '--model-name', 'bold-fox',
            '--version', '1.0',
            '--serialized-file', '/runs/run1/model.pt',
            '--handler', '/handler.py',
            '--export-path', '/export',
            '--force',
        ]);
    });
});

describe('generateTfServingConfig', () => {
    it('generates a valid model_config_list block', () => {
        const cfg = generateTfServingConfig({ modelName: 'my-model', basePath: '/models/my-model' });
        expect(cfg).toContain("name: 'my-model'");
        expect(cfg).toContain("base_path: '/models/my-model'");
        expect(cfg).toContain("model_platform: 'tensorflow'");
    });
});

describe('isServerCompatible', () => {
    it('allows native and torchserve for a Model Builder run and for an .onnx file', () => {
        expect(isServerCompatible('native', 'model-builder', 'run1')).toBe(true);
        expect(isServerCompatible('native', 'file', 'models/a.ONNX')).toBe(true);
        expect(isServerCompatible('torchserve', 'model-builder', 'run1')).toBe(true);
        expect(isServerCompatible('torchserve', 'file', 'a.onnx')).toBe(true);
        expect(isServerCompatible('native', 'file')).toBe(true);
    });

    it('rejects native and torchserve for a file that is not ONNX', () => {
        expect(isServerCompatible('native', 'file', 'model.pt')).toBe(false);
        expect(isServerCompatible('torchserve', 'file', 'saved_model')).toBe(false);
    });

    it('rejects tfserving for Model Builder runs (an ONNX model, never a TF SavedModel)', () => {
        expect(isServerCompatible('tfserving', 'model-builder')).toBe(false);
    });

    it('finds a Model Builder run\'s model.onnx in the project folder', () => {
        expect(modelBuilderOnnxPath('/root/', 'run1')).toBe('/root/dlway/runs/run1/model.onnx');
        expect(modelBuilderOnnxPath('D:\\proj', 'run1')).toBe('D:\\proj/dlway/runs/run1/model.onnx');
    });

    it('allows tfserving only for a user-provided file (could be a real SavedModel)', () => {
        expect(isServerCompatible('tfserving', 'file')).toBe(true);
    });
});

describe('deploy generators', () => {
    it('generates a native Dockerfile that installs ONNX Runtime, serves model.onnx and binds the given port', () => {
        const df = generateNativeDockerfile(8080);
        expect(df).toContain('FROM python:3.11-slim');
        expect(df).toContain('pip install --no-cache-dir onnxruntime numpy');
        expect(df).toContain('"--model", "model.onnx"');
        expect(df).toContain('EXPOSE 8080');
        expect(df).toContain('"--port", "8080"');
    });

    it('generates a torchserve Dockerfile exposing both the inference and management ports', () => {
        const df = generateTorchserveDockerfile(8080, 8081);
        expect(df).toContain('FROM pytorch/torchserve:latest');
        expect(df).toContain('EXPOSE 8080 8081');
    });

    it('generates a docker-compose service bound to the given port', () => {
        const compose = generateDockerCompose('model-serving', 8080);
        expect(compose).toContain('model-serving:');
        expect(compose).toContain('"8080:8080"');
    });
});

describe('start JobSpec builders', () => {
    it('builds a native start job using the detected python program', () => {
        const spec = buildNativeStartJobSpec('python3', '/root', 'bold-fox', '/root/.dlway/modules/model-serving/bold-fox/serve.py', 8080);
        expect(spec.program).toBe('python3');
        expect(spec.args).toEqual(['/root/.dlway/modules/model-serving/bold-fox/serve.py', '--port', '8080']);
        expect(spec.cwd).toBe('/root');
    });

    it('builds a torch-model-archiver job from the given argv', () => {
        const spec = buildArchiverJobSpec('/root', ['--model-name', 'bold-fox']);
        expect(spec.program).toBe('torch-model-archiver');
        expect(spec.args).toEqual(['--model-name', 'bold-fox']);
    });

    it('builds a torchserve start job that stays foregrounded (so it is job-cancellable)', () => {
        const spec = buildTorchserveStartJobSpec('/root', '/root/model-store', 'bold-fox.mar');
        expect(spec.program).toBe('torchserve');
        expect(spec.args).toEqual(['--start', '--model-store', '/root/model-store', '--models', 'bold-fox.mar', '--foreground']);
    });
});
