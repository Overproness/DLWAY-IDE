// Sound for a page that listens: a file or a recording made into the numbers a speech model reads (mono, at the rate the model was trained on), the microphone, and
// a few seconds of made-up sound and a made-up picture for the page's own self-test. Everything stays on the page.

type AudioContextConstructor = new (options?: { sampleRate?: number }) => AudioContext;

function contextClass(): AudioContextConstructor {
  const scope = globalThis as unknown as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor };
  const found = scope.AudioContext ?? scope.webkitAudioContext;
  if (!found) throw new Error("This browser cannot read sound files.");
  return found;
}

/** A recording or file as mono samples at `sampleRate`. The browser decodes it and resamples it to the rate asked for. */
export async function decodeAudio(blob: Blob, sampleRate: number): Promise<Float32Array> {
  const context = new (contextClass())({ sampleRate });
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    if (buffer.numberOfChannels === 1) return buffer.getChannelData(0).slice();
    const mixed = new Float32Array(buffer.length);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < mixed.length; i++) mixed[i] += data[i] / buffer.numberOfChannels;
    }
    return mixed;
  } catch (error) {
    throw new Error(`The sound could not be read${error instanceof Error && error.message ? ` (${error.message})` : ""}. Try a WAV or MP3 file.`);
  } finally {
    void context.close().catch(() => undefined);
  }
}

export function recordingAvailable(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

export interface Recording {
  /** Stops and resolves with the sound. */
  stop(): Promise<Blob>;
  /** Stops and throws the sound away. */
  cancel(): void;
}

/** Starts the microphone. Rejects with a sentence about why when it cannot. */
export async function startRecording(): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    throw new Error(name === "NotAllowedError" || name === "SecurityError" ? "access was refused" : name === "NotFoundError" ? "no microphone was found" : error instanceof Error ? error.message : String(error));
  }
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (event) => event.data.size > 0 && chunks.push(event.data));
  const release = () => stream.getTracks().forEach((track) => track.stop());
  recorder.start();
  return {
    stop: () =>
      new Promise<Blob>((resolve) => {
        recorder.addEventListener("stop", () => {
          release();
          resolve(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
        });
        if (recorder.state !== "inactive") recorder.stop();
      }),
    cancel: () => {
      if (recorder.state !== "inactive") recorder.stop();
      release();
    },
  };
}

/** Two seconds of a quiet tone: something for a speech model to be asked about when no one has spoken. */
export function sampleSound(sampleRate: number): Float32Array {
  const samples = new Float32Array(sampleRate * 2);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.1 * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
  return samples;
}

/** A small picture of shapes on a plain ground: something for a picture model to be asked about when no one has chosen one. */
export function samplePicture(): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = 224;
  canvas.height = 224;
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new Error("This browser cannot draw a picture."));
  context.fillStyle = "#e2e8f0";
  context.fillRect(0, 0, 224, 224);
  context.fillStyle = "#6366f1";
  context.fillRect(32, 48, 96, 96);
  context.fillStyle = "#f59e0b";
  context.beginPath();
  context.arc(152, 140, 48, 0, Math.PI * 2);
  context.fill();
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The sample picture could not be made."))), "image/png"));
}
