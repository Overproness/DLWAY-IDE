import { parseBlob } from "music-metadata";

export interface MediaMeta {
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  bitrate?: number;
  codec?: string;
  title?: string;
  artist?: string;
  album?: string;
}

/** Reads container/tag metadata for audio (and, best-effort, video) files. No pixel/waveform decode. */
export async function readMediaMeta(file: Blob): Promise<MediaMeta> {
  const meta = await parseBlob(file);
  return {
    durationSec: meta.format.duration,
    sampleRate: meta.format.sampleRate,
    channels: meta.format.numberOfChannels,
    bitrate: meta.format.bitrate,
    codec: meta.format.codec,
    title: meta.common.title,
    artist: meta.common.artist,
    album: meta.common.album,
  };
}
