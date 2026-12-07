// ONNX models served on this computer (Rust: domain/infer/serve.rs, docs/mvs/decisions.md D-35).
import { invoke } from '@tauri-apps/api/core';

export interface ServedModel {
    id: string;
    url: string;
    model: string;
    inputs: string[];
    outputs: string[];
    provider: string;
}

export const serveModel = (model: string) => invoke<ServedModel>('serve_onnx_start', { model, port: null, device: null });
export const stopServedModel = (id: string) => invoke<boolean>('serve_onnx_stop', { id });
export const servedModels = () => invoke<ServedModel[]>('serve_onnx_list');
