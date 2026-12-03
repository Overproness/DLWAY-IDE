import { registerFormat } from "../registry";
import type { FormatDescriptor } from "../types";

// WAV/MP3/FLAC/OGG/M4A/AAC all decode via the same music-metadata parser, so they
// share one format id — the parser sniffs the actual container/codec internally.
export const audioFormat: FormatDescriptor = {
  id: "audio",
  label: "Audio",
  category: "audio",
  datasetKind: "manifest",
  extensions: [".wav", ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac"],
  mimeTypes: ["audio/wav", "audio/mpeg", "audio/flac", "audio/ogg", "audio/mp4", "audio/aac"],
  magic: [
    { offset: 8, bytes: [0x57, 0x41, 0x56, 0x45] }, // "WAVE" inside a RIFF container
    { offset: 0, bytes: [0x49, 0x44, 0x33] }, // "ID3" (MP3 with an ID3v2 tag)
    { offset: 0, bytes: [0x66, 0x4c, 0x61, 0x43] }, // "fLaC"
    { offset: 0, bytes: [0x4f, 0x67, 0x67, 0x53] }, // "OggS"
  ],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: true, fullParse: true, streaming: false },
};

// MP4/WebM/MKV/MOV/AVI — metadata-only (duration/codec/bitrate via music-metadata);
// dimensions/poster-frame extraction is deferred (would need ffmpeg.wasm or an
// HTMLVideoElement main-thread path — see the plan's Tier 4 notes).
export const videoFormat: FormatDescriptor = {
  id: "video",
  label: "Video",
  category: "video",
  datasetKind: "manifest",
  extensions: [".mp4", ".webm", ".mkv", ".mov", ".avi"],
  mimeTypes: ["video/mp4", "video/webm", "video/x-matroska", "video/quicktime", "video/x-msvideo"],
  sizeStrategy: "inline",
  parserLocation: "worker",
  workerCategory: "media",
  capabilities: { preview: false, fullParse: true, streaming: false },
  securityNotes: "Video preview isn't available yet. Only container metadata (duration/codec) is read.",
};

registerFormat(audioFormat);
registerFormat(videoFormat);
