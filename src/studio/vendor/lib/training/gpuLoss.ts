// A browser run that ran out of the GPU's memory does not get an error it can catch and carry on from: WebGPU loses the device, WebGL loses its context (measured, M7 §15). The page
// can only say what happened and offer to start again, from the last checkpoint when there is one, with a smaller batch.

export const GPU_LOST_MESSAGE = "The GPU was lost during this run, which running out of its memory is the usual cause of.";

/** Whether a line of a run's output says the GPU went: the worker's own message, or what the browser's WebGPU and WebGL report. */
export function looksLikeGpuLoss(line: string): boolean {
  return line.includes(GPU_LOST_MESSAGE) || /device\s+(is\s+|was\s+)?lost|external Instance reference no longer exists|CheckOutOfMemory|CONTEXT_LOST_WEBGL|webglcontextlost|\bout of (gpu |video )?memory\b|OUT_OF_MEMORY/i.test(line);
}

/** The batch size to try next: half, never below one. */
export const smallerBatch = (batchSize: number): number => Math.max(1, Math.floor((Number.isFinite(batchSize) && batchSize > 0 ? batchSize : 32) / 2));
