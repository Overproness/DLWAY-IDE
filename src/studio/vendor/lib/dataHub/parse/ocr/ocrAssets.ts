/** Where the OCR engine's files are served from (scripts/postinstall-tesseract.mjs puts them there). */
export function ocrAssetBase(origin: string = typeof location === "undefined" ? "" : location.origin): string | null {
  const bundle = process.env.NEXT_PUBLIC_TESSERACT_BUNDLE;
  // Absolute, because the engine's worker is started from a blob: URL and cannot resolve a relative one.
  return bundle && origin ? `${origin}/tesseract/${bundle}` : null;
}

/** The English model is served with the app; any other language is downloaded when first used. */
export function usesBundledLanguages(languages: string[]): boolean {
  return languages.length === 1 && languages[0] === "eng";
}

/** How many pages to read at once: half the cores, and one where memory is the limit. */
export function workerCount(device: { cores: number; memoryGb?: number; mobile: boolean }): number {
  if (device.mobile || (device.memoryGb !== undefined && device.memoryGb <= 2)) return 1;
  return Math.max(1, Math.min(4, Math.floor(device.cores / 2)));
}

export function currentWorkerCount(): number {
  if (typeof navigator === "undefined") return 1;
  return workerCount({
    cores: navigator.hardwareConcurrency || 2,
    memoryGb: (navigator as { deviceMemory?: number }).deviceMemory,
    mobile: /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent),
  });
}
