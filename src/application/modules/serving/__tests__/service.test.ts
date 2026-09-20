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
} from '../service';

describe('generateNativeServeScript', () => {
    const code = generateNativeServeScript({ scriptsDir: '/root/.dlway/ml/scripts', modelPath: '/root/.dlway/ml/runs/run1/model.pt', port: 8080 });

    it('embeds the real inference.py path and model path', () => {
        expect(code).toContain('INFERENCE_SCRIPT = "/root/.dlway/ml/scripts/inference.py"');
        expect(code).toContain('MODEL_PATH = "/root/.dlway/ml/runs/run1/model.pt"');
    });

    it('invokes inference.py with the exact real CLI contract (model_path, then json payload)', () => {
        expect(code).toContain('[sys.executable, INFERENCE_SCRIPT, MODEL_PATH, body]');
    });

    it('exposes /health and /predict routes', () => {
        expect(code).toContain('if self.path == "/health"');
        expect(code).toContain('if self.path != "/predict"');
    });

    it('defaults to the requested port and localhost', () => {
        expect(code).toContain('parser.add_argument("--port", type=int, default=8080)');
        expect(code).toContain('parser.add_argument("--host", default="127.0.0.1")');
    });

    it('never imports fastapi/uvicorn — stdlib only', () => {
        expect(code).not.toMatch(/^import (fastapi|uvicorn)|^from (fastapi|uvicorn)/im);
        expect(code).toContain('from http.server import BaseHTTPRequestHandler, HTTPServer');
    });
});

describe('generateNativeRequirements', () => {
    it('is just torch — no web-framework dependency', () => {
        expect(generateNativeRequirements()).toBe('torch\n');
    });
});

describe('generateTorchserveHandler', () => {
    const handler = generateTorchserveHandler();

    it('reconstructs the exact same MLP class inference.py uses', () => {
        expect(handler).toContain('class MLP(nn.Module):');
        expect(handler).toContain('nn.Linear(in_dim, hidden)');
    });

    it('loads the same checkpoint keys as inference.py', () => {
        expect(handler).toContain('ckpt["feature_cols"]');
        expect(handler).toContain('ckpt["classes"]');
        expect(handler).toContain('ckpt["state_dict"]');
    });

    it('extends BaseHandler with the four-stage TorchServe interface', () => {
        expect(handler).toContain('class Handler(BaseHandler):');
        expect(handler).toContain('def initialize(self, context):');
        expect(handler).toContain('def preprocess(self, data):');
        expect(handler).toContain('def inference(self, x):');
        expect(handler).toContain('def postprocess(self, probs):');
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
    it('allows native and torchserve for both model sources', () => {
        expect(isServerCompatible('native', 'ml-studio')).toBe(true);
        expect(isServerCompatible('native', 'file')).toBe(true);
        expect(isServerCompatible('torchserve', 'ml-studio')).toBe(true);
        expect(isServerCompatible('torchserve', 'file')).toBe(true);
    });

    it('rejects tfserving for ML Studio models (always a .pt, never a TF SavedModel)', () => {
        expect(isServerCompatible('tfserving', 'ml-studio')).toBe(false);
    });

    it('allows tfserving only for a user-provided file (could be a real SavedModel)', () => {
        expect(isServerCompatible('tfserving', 'file')).toBe(true);
    });
});

describe('deploy generators', () => {
    it('generates a native Dockerfile that installs torch and binds the given port', () => {
        const df = generateNativeDockerfile(8080);
        expect(df).toContain('FROM python:3.11-slim');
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
