// The calls DLWAY makes to the kernel for a LoRA run, as typed functions over the Python in ./snippets.ts. Each is one short call: the kernel
// answers one DLWAY request at a time, so none of these holds it for long, and a run's own work happens in a process the kernel started.
//
// The session it is given is the one the Tune module already uses for Optuna on a kernel (lib/ml/tune/remoteKernelSession.ts): it queues its
// calls, hands data in as base64 of JSON and reads a value back from one marked line.

import { CLEANUP, LAUNCH, LIST, POLL, PREFLIGHT, READ_CHUNK, STOP, UPLOAD } from "./snippets";

/** What the kernel is asked to run: a session that takes Python and answers with the value a variable was left holding. */
export interface KernelCaller {
  run(code: string, options?: { dataIn?: unknown; dataInName?: string; captureVar?: string; signal?: AbortSignal }): Promise<unknown>;
}

/** Another request (the editor, a pipeline, Copilot) has the kernel at this moment. Not a failure: the call can be made again a moment later. */
export class KernelBusy extends Error {
  constructor() {
    super("The kernel is busy with another request.");
    this.name = "KernelBusy";
  }
}

const BUSY = /busy with another run/i;

export interface KernelPreflight {
  python: string;
  platform: string;
  cwd: string;
  packages: Record<string, string | null>;
  gpu: string | null;
  gpuMemoryGB: number | null;
  freeDiskGB: number | null;
  internet: boolean | null;
}

export interface PollAnswer {
  /** The run's folder is not on this kernel (a different kernel, or it was cleaned up). */
  missing: boolean;
  metrics: string;
  offset: number;
  metricsSize: number;
  log: string;
  logOffset: number;
  alive: boolean;
  exit: { code: number; killed?: boolean } | null;
}

export interface RemoteFile {
  name: string;
  size: number;
}

/** A run's folder name, made here: one a person can read in the kernel's file list. */
export function newRunId(now = Date.now(), random = Math.random): string {
  return `ft-${now.toString(36)}-${Math.floor(random() * 36 ** 4).toString(36).padStart(4, "0")}`;
}

export const runFolder = (runId: string) => `dlway-runs/${runId}`;

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** How much of a file goes in one call: about 340 KB of text once it is base64, and again as the code's data. */
export const UPLOAD_PIECE = 256 * 1024;
/** How much of the adapter comes back in one call. A Jupyter server drops output past about 1 MB a second, so a piece is under that. */
export const DOWNLOAD_PIECE = 384 * 1024;

export class KernelApi {
  constructor(
    private readonly caller: KernelCaller,
    /** How many times, and how long apart, a call is made again when the kernel is busy. Starting a run is patient; a look at one is not. */
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  private async call<T>(code: string, params: unknown, signal: AbortSignal | undefined, patience = 0): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const answer = await this.caller.run(code, { dataIn: params, dataInName: "_p", captureVar: "_out", signal });
        return answer as T;
      } catch (error) {
        if (error instanceof Error && BUSY.test(error.message)) {
          if (attempt >= patience) throw new KernelBusy();
          await this.sleep(700, signal);
          continue;
        }
        throw error;
      }
    }
  }

  async preflight(signal?: AbortSignal): Promise<KernelPreflight> {
    return this.call<KernelPreflight>(PREFLIGHT, {}, signal, 8);
  }

  /** Writes a file into the run's folder, a piece at a time. */
  async uploadFile(folder: string, name: string, content: string | Uint8Array, signal?: AbortSignal): Promise<void> {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    let offset = 0;
    do {
      const piece = bytes.subarray(offset, offset + UPLOAD_PIECE);
      await this.call(UPLOAD, { dir: folder, name, b64: toBase64(piece), append: offset > 0 }, signal, 20);
      offset += UPLOAD_PIECE;
    } while (offset < bytes.length);
  }

  async launch(folder: string, signal?: AbortSignal): Promise<{ pid: number }> {
    return this.call<{ pid: number }>(LAUNCH, { dir: folder }, signal, 20);
  }

  /** One look at the run. Not patient: when the kernel is busy this throws KernelBusy and the caller looks again on its next turn. */
  async poll(folder: string, offsets: { offset: number; logOffset: number }, signal?: AbortSignal): Promise<PollAnswer> {
    return this.call<PollAnswer>(POLL, { dir: folder, offset: offsets.offset, logOffset: offsets.logOffset }, signal, 0);
  }

  async stop(folder: string, force: boolean, signal?: AbortSignal): Promise<{ asked: boolean; killed?: boolean }> {
    return this.call(STOP, { dir: folder, force }, signal, 10);
  }

  async list(folder: string, signal?: AbortSignal): Promise<RemoteFile[]> {
    const answer = await this.call<{ files: RemoteFile[] }>(LIST, { dir: folder }, signal, 10);
    return answer.files;
  }

  /**
   * One piece of one adapter file. A piece whose answer never came, or could not be read (a server that drops output sent too fast does exactly
   * that), is asked for again a moment later, a few times, before it is called a failure.
   */
  async readPiece(folder: string, name: string, offset: number, length: number, signal?: AbortSignal): Promise<{ size: number; bytes: Uint8Array }> {
    let last = "The kernel did not answer.";
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await this.sleep(1500 * attempt, signal);
      try {
        const answer = await this.call<{ size: number; b64: string } | undefined>(READ_CHUNK, { dir: folder, name, offset, length }, signal, 10);
        if (answer && typeof answer.size === "number" && typeof answer.b64 === "string") return { size: answer.size, bytes: fromBase64(answer.b64) };
        last = "The kernel's answer was lost on the way.";
      } catch (error) {
        if (!(error instanceof Error) || !/could not be read/i.test(error.message)) throw error;
        last = error.message;
      }
    }
    throw new Error(`${last} (${name}, from byte ${offset})`);
  }

  async cleanup(folder: string, signal?: AbortSignal): Promise<boolean> {
    const answer = await this.call<{ removed: boolean }>(CLEANUP, { dir: folder }, signal, 10);
    return answer.removed;
  }
}
