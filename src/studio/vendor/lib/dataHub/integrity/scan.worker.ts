// The integrity scan off the page's thread (see versionScan.ts).

import { scanIntegrity } from "./scan";
import type { IntegrityInput } from "./types";

self.onmessage = (event: MessageEvent<{ input: IntegrityInput; deep: boolean }>) => {
  try {
    self.postMessage({ report: scanIntegrity(event.data.input, { deep: event.data.deep }) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
