import { sniffFormat, type DetectionResult } from "./sniff";

const HEAD_BYTES = 4096; // large enough to usually catch COCO/LabelMe/VOC signature keys near the start
const TAIL_BYTES = 16;

/** Browser glue: reads just the head/tail bytes needed for sniffing, never the whole file. */
export async function detectFileFormat(file: File): Promise<DetectionResult> {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  let tail: Uint8Array | undefined;
  if (file.size > HEAD_BYTES) {
    const tailStart = Math.max(0, file.size - TAIL_BYTES);
    tail = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
  }
  return sniffFormat({ name: file.name, size: file.size, head, tail });
}
