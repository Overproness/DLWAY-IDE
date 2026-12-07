// Whether Train runs a portable design on PyTorch (plan 19 L, D4). The website's file of this name says never; on the desktop it follows the engine the Model
// Builder's Train uses (lib/desktop/training/engine.ts), so the layers TF.js has no layer for (Mish, GroupNorm, a TransformerEncoder, …) are built on the canvas
// here, trained by PyTorch and deployed as ONNX, and the Builder says in the browser that it cannot.
import { effectiveEngine, onTrainingChange } from '@/lib/desktop/training/engine';

/** True when Train trains on PyTorch right now. */
export function trainsOnPyTorch(): boolean {
    return effectiveEngine() === 'pytorch';
}

/** Calls `listener` when the answer to `trainsOnPyTorch` may have changed. Returns the way to stop. */
export function onTrainsOnPyTorchChange(listener: () => void): () => void {
    return onTrainingChange(listener);
}
