export const RESEARCH_LIMITS = Object.freeze({
  documents: 10, pdfBytes: 25 * 1024 * 1024, sourceBytes: 100 * 1024 * 1024,
  documentPages: 200, sessionPages: 500, parsers: 2, aiCalls: 2,
  chunkTokens: 4000, taskBytes: 1024 * 1024, responseBytes: 2 * 1024 * 1024,
  deadlineMs: 120_000, transportRetries: 2, schemaRepairs: 1,
  // A model on this machine writes some tens of tokens a second.
  localDeadlineMs: 600_000,
  archiveEntries: 1000, archiveBytes: 100 * 1024 * 1024,
  artifactBytes: 16 * 1024 * 1024, transferBytes: 64 * 1024 * 1024,
  // One page image sent to the user's own AI provider to be read: a JPEG of about this many pixels on its long edge,
  // at most `ocrImageBytes`, sent as base64 inside a body of at most `ocrBodyBytes`, with the local reading as a hint.
  ocrImagePixels: 1800, ocrImageBytes: 2 * 1024 * 1024, ocrBodyBytes: 3 * 1024 * 1024 + 256 * 1024, ocrHintChars: 16_000, ocrPageChars: 100_000,
});
export const RESEARCH_VERSIONS = Object.freeze({ schema: 1, parser: "2", prompt: "1", compiler: "1", template: "1", figures: "1", export: 1 });
