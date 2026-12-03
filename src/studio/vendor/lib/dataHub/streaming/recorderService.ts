"use client";

// The recorder as a Studio service. A recording is not a screen: it goes on while the student opens PrepFlow or the Model Builder,
// so it lives here, outside any component, and the screens only look at it. It joins a device (device.ts) to a Recording
// (recording.ts), keeps the samples safe in IndexedDB every couple of seconds (staging.ts), and on stop saves them into the project
// as a dataset (recordingSave.ts). A pulled cable ends the recording and keeps what was recorded.
//
// Several boards can be read at once. Each has its own connection, its own samples and its own safekeeping copy; a label or a marker goes
// on all of them at the same moment; and each is saved as its own session ("morning · left wrist"). A board that drops out stops on its
// own while the others go on.

import { create } from "zustand";
import { getActiveProjectId } from "@/lib/project-store";
import { track } from "@/lib/analytics/track";
import { connectDevice, type DeviceConfig, type DeviceConnection } from "./device";
import type { FormatSpec } from "./parsers";
import { Recording, type BadLine, type RecordingStats } from "./recording";
import { saveRecordingAsDataset, type SavedRecording } from "./recordingSave";
import { KEEP_ROWS, LONG_MAX_ROWS, PIECE_ROWS, RecordingPieces, type PiecesProgress } from "./recordingPieces";
import { LivePredictor, type LiveSetup, type LiveState } from "./livePredictor";
import { resolveLiveModel } from "./liveModel";
import { Stager, defaultStagingStore, findRecoverable, recoverRecording, type StagedRecordingInfo, type StagingStore } from "./staging";
import type { TimebaseConfig } from "./timebase";

export type RecorderPhase = "idle" | "connecting" | "recording" | "saving" | "saved" | "error";

export interface StartOptions {
  device: DeviceConfig;
  format: FormatSpec | "auto";
  time: TimebaseConfig | "auto";
  session: string;
  /** The name of the dataset a new recording is saved into. */
  datasetName: string;
  /** Add the recording as a session to this dataset instead. */
  appendToDatasetId?: string;
  /** Label buttons, in order: keys 1 to 9 press them. */
  labels: string[];
  /** Text to send to the board as soon as the port is open (for a sketch that waits for a command). */
  sendOnConnect?: string;
  /** Seconds after opening in which a board that resets prints its boot text; those lines are dropped. */
  settleSeconds?: number;
  maxRows?: number;
  /** More boards to read at the same time, each opened without a prompt (a port or device already chosen). */
  extra?: { name: string; device: DeviceConfig }[];
  /** What the first board is called when there are others. */
  boardName?: string;
  /**
   * A long recording: it is written out in pieces as it goes and only the latest samples stay in memory, so it is not limited by memory. `publishEveryMinutes` also makes the dataset current
   * every so often (a pipeline can read it while the recording goes on); null leaves that to the Publish button and the end.
   */
  long?: { publishEveryMinutes: number | null; /** Samples in a piece (for tests; the default is PIECE_ROWS). */ pieceRows?: number; /** Samples kept in memory once written (for tests). */ keepRows?: number };
}

/** One board of a recording that reads several. */
export interface BoardStatus {
  name: string;
  deviceLabel: string;
  rows: number;
  sampleRateHz: number | null;
  parseErrors: number;
  /** Why it stopped, when it dropped out while the others go on. */
  ended: string | null;
}

interface RecorderState {
  phase: RecorderPhase;
  /** The boards of a recording that reads several; empty for one board. */
  boards: BoardStatus[];
  /** Which board the live view, the model and "send to the board" are about. */
  selectedBoard: number;
  /** The screen (the live view) is showing. The recording goes on whether it is or not. */
  screenOpen: boolean;
  /** The setup form is showing. */
  setupOpen: boolean;
  deviceLabel: string | null;
  canWrite: boolean;
  stats: RecordingStats | null;
  labels: string[];
  currentLabel: string | null;
  hint: string | null;
  badLines: BadLine[];
  sampleLines: string[];
  formatFailure: string | null;
  datasetName: string;
  message: string | null;
  saved: SavedRecording | null;
  /** A long recording: how much is written out and how much is in the dataset. Null for an ordinary one. */
  storage: PiecesProgress | null;
  /** A model run on the live signal: what it says now. Null when none is running. */
  live: LiveState | null;
  recoverable: StagedRecordingInfo[];
  openScreen(): void;
  closeScreen(): void;
  openSetup(): void;
  closeSetup(): void;
  start(options: StartOptions): Promise<void>;
  /** Stops the recording and saves it. */
  stop(): Promise<void>;
  /** Stops and throws the recording away. */
  discard(): Promise<void>;
  setLabel(name: string | null): void;
  addLabel(name: string): void;
  mark(text: string): void;
  selectBoard(index: number): void;
  send(text: string): Promise<void>;
  /** A long recording: writes what is held and makes it the dataset's newest version, and the recording goes on. */
  publishNow(): Promise<void>;
  /** Runs a trained model on the live signal, and (if asked) sends its answers back to the board. */
  startLive(modelAssetId: string, setup: LiveSetup): Promise<void>;
  stopLive(): void;
  dismiss(): void;
  refreshRecoverable(projectId: string): Promise<void>;
  recover(info: StagedRecordingInfo, options?: { datasetName?: string; appendToDatasetId?: string }): Promise<SavedRecording>;
  forget(info: StagedRecordingInfo): Promise<void>;
}

interface Board {
  id: string;
  /** Null when there is only one board. */
  name: string | null;
  recording: Recording;
  connection: DeviceConnection;
  stager: Stager | null;
  /** Set for a long recording. */
  pieces: RecordingPieces | null;
  reading: Promise<unknown>;
  /** Why it stopped, once it has. */
  ended: string | null;
}

interface ActiveSession {
  projectId: string;
  boards: Board[];
  selected: number;
  /** A model running on the signal. */
  predictor: LivePredictor | null;
  /** Pieces and publishes happen one after another through this. */
  chain: Promise<void>;
  queued: boolean;
  lastPublishAt: number;
  statsTimer: ReturnType<typeof setInterval>;
  stageTimer: ReturnType<typeof setInterval>;
  options: StartOptions;
  finishing: boolean;
}

let active: ActiveSession | null = null;
let stagingStore: StagingStore | null | undefined;

const staging = (): StagingStore | null => (stagingStore === undefined ? (stagingStore = defaultStagingStore()) : stagingStore);

/** For tests: use a store of their own. */
export function setStagingStoreForTests(store: StagingStore | null | undefined): void {
  stagingStore = store;
}

/** The recording being made (of the board being looked at), for the live view to draw from. */
export function getActiveRecording(): Recording | null {
  return active?.boards[active.selected]?.recording ?? null;
}

const isFull = (session: ActiveSession): boolean => session.boards.some((b) => b.recording.full);
const named = (board: Board, message: string): string => (board.name ? `${board.name}: ${message}` : message);

const beforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = "";
};

const newId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);

export const useRecorder = create<RecorderState>((set, get) => {
  const publish = () => {
    if (!active) return;
    const { recording, connection, pieces } = active.boards[active.selected];
    set({
      stats: recording.stats(),
      hint: connection.hint(),
      currentLabel: recording.currentLabelName,
      badLines: recording.badLines.slice(-20),
      sampleLines: recording.sampleLines,
      formatFailure: recording.failure,
      storage: pieces ? pieces.progress : null,
      deviceLabel: connection.info.label,
      canWrite: connection.canWrite,
      boards:
        active.boards.length < 2
          ? []
          : active.boards.map((b) => {
              const stats = b.recording.stats();
              return { name: b.name!, deviceLabel: b.connection.info.label, rows: stats.rows, sampleRateHz: stats.sampleRateHz, parseErrors: stats.parseErrors, ended: b.ended };
            }),
      selectedBoard: active.selected,
    });
  };

  /** One round of looking after a long recording: safekeeping first, then a piece if enough has come in, a publish if one is due, then letting go of what is written. */
  const tendOnce = async (session: ActiveSession, force: boolean): Promise<void> => {
    const every = session.options.long?.publishEveryMinutes;
    const due = force || (every != null && every > 0 && Date.now() - session.lastPublishAt >= every * 60_000);
    const published: string[] = [];
    for (const { recording, stager, pieces } of session.boards) {
      if (!pieces) continue;
      try {
        await stager?.flush(recording);
        if (recording.rowCount - pieces.progress.writtenRows >= (session.options.long?.pieceRows ?? PIECE_ROWS)) await pieces.writePiece(recording);
        if (due) {
          const saved = await pieces.publish(recording);
          const state = pieces.state;
          if (saved && state) await stager?.published(recording, state);
          if (saved) published.push(`${saved.totalRows.toLocaleString()} samples to "${saved.datasetName}"`);
        }
        // What is written can be let go of: the live view and the safekeeping copy need only the latest.
        recording.release(pieces.progress.writtenRows, { keep: session.options.long?.keepRows ?? KEEP_ROWS, force: !stager });
      } catch (error) {
        set({ message: `Writing the recording in pieces failed: ${error instanceof Error ? error.message : String(error)} The recording goes on and its samples are kept; they are saved when it ends.` });
      }
    }
    if (due) session.lastPublishAt = Date.now();
    if (force && published.length > 0) set({ message: `Published ${published.join(", ")}. The recording goes on.` });
  };
  /** Queues a round of looking after the recording. A timer's round is dropped when one is already waiting; a person's Publish never is. */
  const tend = (session: ActiveSession, force = false): Promise<void> => {
    if (!session.options.long) return session.chain;
    if (!force && session.queued) return session.chain;
    if (!force) session.queued = true;
    session.chain = session.chain.then(async () => {
      if (!force) session.queued = false;
      await tendOnce(session, force);
    });
    return session.chain;
  };

  /** Saves what the boards recorded: one dataset with a session for each board, or, for a long recording, each board's pieces. */
  const save = async (session: ActiveSession, kept: Board[]): Promise<SavedRecording> => {
    const { options, projectId } = session;
    if (!options.long) {
      const [first, ...others] = kept;
      return saveRecordingAsDataset({ projectId, recording: first.recording, datasetName: options.datasetName, appendToDatasetId: options.appendToDatasetId, ...(others.length > 0 ? { others: others.map((b) => b.recording) } : {}) });
    }
    const saved: SavedRecording[] = [];
    for (const board of kept) {
      saved.push(await board.pieces!.finish(board.recording));
      // This board is in its dataset now. Its safekeeping copy goes at once: if a later board fails, recovering must not write this one's samples twice.
      await board.stager?.clear();
    }
    for (const board of session.boards) if (!kept.includes(board)) await board.pieces?.close();
    return saved.length > 1 ? { ...saved[0], otherDatasets: saved.slice(1).map((s) => s.datasetName) } : saved[0];
  };

  /** Ends the session: stops reading, then saves (or throws away) what was recorded. */
  const finalize = async (mode: "save" | "discard", why: string | null): Promise<void> => {
    const session = active;
    if (!session || session.finishing) return;
    session.finishing = true;
    session.predictor?.stop();
    session.predictor = null;
    set({ live: null });
    clearInterval(session.statsTimer);
    clearInterval(session.stageTimer);
    if (typeof window !== "undefined") window.removeEventListener("beforeunload", beforeUnload);
    const { boards, projectId } = session;
    await Promise.all(boards.map((b) => b.connection.close().catch(() => {})));
    await Promise.all(boards.map((b) => b.reading.catch(() => {})));
    for (const board of boards) board.recording.finish(Date.now());
    const clearStaged = () => Promise.all(boards.map((b) => b.stager?.clear()));
    if (mode === "discard") {
      await clearStaged();
      active = null;
      set({ phase: "idle", stats: null, saved: null, message: null, deviceLabel: null, hint: null, currentLabel: null, boards: [] });
      return;
    }
    const looking = boards[session.selected];
    set({ phase: "saving", stats: looking.recording.stats(), message: why });
    await session.chain.catch(() => {});
    await Promise.all(boards.map((b) => b.stager?.flush(b.recording)));
    const kept = boards.filter((b) => b.recording.rowCount > 0);
    if (kept.length === 0) {
      await clearStaged();
      await Promise.all(boards.map((b) => b.pieces?.close()));
      active = null;
      const failure = boards.map((b) => b.recording.failure).find((f) => f !== null);
      set({ phase: "error", message: why ?? (failure ? `Nothing could be recorded. ${failure}` : "Nothing was recorded."), boards: [] });
      return;
    }
    if (getActiveProjectId() !== projectId) {
      // Saving would load another project's data store. The staged copy is kept, and can be recovered from the project it was made in.
      active = null;
      set({ phase: "error", message: "The project was changed while recording. The samples are kept; open the project you recorded in and choose Recover.", boards: [] });
      void get().refreshRecoverable(projectId);
      return;
    }
    try {
      const saved = await save(session, kept);
      await clearStaged();
      active = null;
      const silent = boards.filter((b) => !kept.includes(b)).map((b) => b.name);
      const note = silent.length > 0 ? `Nothing arrived from ${silent.join(" or ")}.` : null;
      set({ phase: "saved", saved, storage: null, boards: [], message: [why, note].filter(Boolean).join(" ") || null });
    } catch (error) {
      // The staged copy stays, so nothing is lost: the student can try again from Recover.
      await Promise.all(boards.map((b) => b.pieces?.close()));
      active = null;
      set({ phase: "error", message: `Could not save the recording: ${error instanceof Error ? error.message : String(error)} The samples are kept; choose Recover to try again.`, boards: [] });
      void get().refreshRecoverable(projectId);
    }
  };

  return {
    phase: "idle",
    screenOpen: false,
    setupOpen: false,
    deviceLabel: null,
    canWrite: false,
    stats: null,
    labels: [],
    currentLabel: null,
    hint: null,
    badLines: [],
    sampleLines: [],
    formatFailure: null,
    datasetName: "Sensor recording",
    message: null,
    saved: null,
    storage: null,
    live: null,
    recoverable: [],
    boards: [],
    selectedBoard: 0,

    openScreen: () => set({ screenOpen: true }),
    closeScreen: () => set({ screenOpen: false }),
    openSetup: () => set({ setupOpen: true }),
    closeSetup: () => set({ setupOpen: false }),

    async start(options) {
      if (active) throw new Error("A recording is already running. Stop it first.");
      const projectId = getActiveProjectId();
      if (!projectId) throw new Error("Open a project first: the recording is saved into it.");
      set({ phase: "connecting", message: null, saved: null, stats: null, deviceLabel: null, labels: options.labels, datasetName: options.datasetName, badLines: [], sampleLines: [], formatFailure: null, currentLabel: null, boards: [], selectedBoard: 0 });
      const several = (options.extra?.length ?? 0) > 0;
      const wanted = [{ name: several ? options.boardName?.trim() || "board 1" : null, device: options.device }, ...(options.extra ?? [])];
      const connections: DeviceConnection[] = [];
      try {
        // The first board's prompt needs the click that called this, so nothing is awaited before it. The others are opened without one.
        for (const board of wanted) {
          try {
            connections.push(await connectDevice(board.device));
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(board.name ? `${board.name}: ${message}` : message);
          }
          // The simulated board is a demonstration, not a device someone connected.
          if (board.device.kind !== "simulator") track("device_connected", { transport: board.device.kind });
        }
      } catch (error) {
        // All or nothing: a recording that is missing one of its boards is not the one that was asked for.
        await Promise.all(connections.map((c) => c.close().catch(() => {})));
        set({ phase: "error", message: error instanceof Error ? error.message : String(error) });
        throw error;
      }
      const store = staging();
      const boards: Board[] = wanted.map((board, index) => {
        const session = board.name ? `${options.session} · ${board.name}` : options.session;
        const recording = new Recording({
          session,
          format: options.format,
          time: options.time,
          skipSeconds: board.device.kind === "serial" ? options.settleSeconds ?? 1 : 0,
          // A stream may be joined part-way through a line, so the first is dropped. An MQTT message is always whole.
          ...(board.device.kind === "mqtt" ? { skipLines: 0 } : {}),
          maxRows: options.long ? LONG_MAX_ROWS : options.maxRows,
        });
        for (const label of options.labels) {
          const clean = label.trim();
          if (clean && !recording.labels.includes(clean)) recording.labels.push(clean);
        }
        const id = newId();
        // A long recording of several boards writes each into its own dataset: two writers of pieces cannot share one.
        const datasetName = index > 0 && board.name ? `${options.datasetName} · ${board.name}` : options.datasetName;
        const appendToDatasetId = index === 0 ? options.appendToDatasetId : undefined;
        return {
          id,
          name: board.name,
          recording,
          connection: connections[index],
          stager: store ? new Stager(store, id, { projectId, datasetName, startedAt: Date.now(), datasetId: appendToDatasetId }) : null,
          pieces: options.long ? new RecordingPieces({ projectId, datasetName, appendToDatasetId, session }) : null,
          reading: Promise.resolve(),
          ended: null,
        };
      });
      const session: ActiveSession = {
        projectId,
        boards,
        selected: 0,
        predictor: null,
        chain: Promise.resolve(),
        queued: false,
        lastPublishAt: Date.now(),
        options,
        finishing: false,
        statsTimer: setInterval(() => {
          publish();
          if (active && isFull(active)) void finalize("save", "The recording reached its limit of samples and was saved.");
        }, 250),
        stageTimer: setInterval(() => {
          if (options.long) void tend(session);
          else for (const b of boards) void b.stager?.flush(b.recording);
        }, 2000),
      };
      active = session;
      if (typeof window !== "undefined") window.addEventListener("beforeunload", beforeUnload);
      set({ phase: "recording", deviceLabel: boards[0].connection.info.label, canWrite: boards[0].connection.canWrite, screenOpen: true, setupOpen: false });
      publish();
      if (options.sendOnConnect) {
        for (const b of boards) {
          if (b.connection.canWrite) await b.connection.write(`${options.sendOnConnect}\n`).catch((error) => set({ message: named(b, `Could not send to the board: ${error instanceof Error ? error.message : String(error)}`) }));
        }
      }
      for (const board of boards) {
        const { recording, connection } = board;
        board.reading = connection
          .read({ onBytes: (bytes, at) => recording.push(bytes, at), onMessage: (text, at) => recording.pushMessage(text, at), onPacket: (bytes, at) => recording.pushPacket(bytes, at) })
          .then((end) => {
            if (end.reason === "closed") return;
            board.ended = end.message;
            // The cable was pulled or the feed dropped: keep what there is. With other boards still going, only this one stops.
            if (session.boards.every((b) => b.ended !== null)) return void finalize("save", named(board, end.message));
            set({ message: `${named(board, end.message)} The other boards go on.` });
            void board.connection.close().catch(() => {});
            publish();
          });
      }
    },

    stop: () => finalize("save", null),
    discard: () => finalize("discard", null),

    setLabel(name) {
      for (const board of active?.boards ?? []) board.recording.setLabel(name);
      publish();
    },
    addLabel(name) {
      const clean = name.trim();
      if (!clean) return;
      set((s) => (s.labels.includes(clean) ? s : { labels: [...s.labels, clean] }));
    },
    mark(text) {
      for (const board of active?.boards ?? []) board.recording.mark(text);
    },
    selectBoard(index) {
      if (!active || index < 0 || index >= active.boards.length) return;
      active.selected = index;
      publish();
    },
    async send(text) {
      if (!active) return;
      await active.boards[active.selected].connection.write(`${text}\n`);
    },
    async startLive(modelAssetId, setup) {
      const session = active;
      if (!session || session.finishing) throw new Error("Start a recording first: the model runs on the signal as it comes in.");
      session.predictor?.stop();
      set({ live: { status: "starting", message: "Loading the model…", latest: null, predictions: 0, sent: 0, lastSent: null } });
      const resolved = await resolveLiveModel(session.projectId, modelAssetId);
      if (!resolved.ok) {
        set({ live: { status: "error", message: resolved.message, latest: null, predictions: 0, sent: 0, lastSent: null } });
        return;
      }
      const { connection, recording } = session.boards[session.selected];
      const predictor = new LivePredictor({
        recording,
        model: resolved.model,
        setup,
        write: connection.canWrite ? (text) => connection.write(`${text}\n`) : undefined,
        onChange: (live) => {
          if (active?.predictor === predictor) set({ live });
        },
      });
      session.predictor = predictor;
      void predictor.start();
    },
    stopLive() {
      active?.predictor?.stop();
      if (active) active.predictor = null;
      set({ live: null });
    },
    async publishNow() {
      const session = active;
      if (!session?.options.long || session.finishing) return;
      await tend(session, true);
      publish();
    },
    dismiss() {
      if (active) return;
      set({ phase: "idle", message: null, saved: null, stats: null, deviceLabel: null, boards: [] });
    },

    async refreshRecoverable(projectId) {
      const store = staging();
      if (!store) return;
      const found = await findRecoverable(store, projectId);
      // The one being recorded right now is not "left behind".
      set({ recoverable: found.filter((i) => !active?.boards.some((b) => b.id === i.id)) });
    },
    async recover(info, options = {}) {
      const store = staging();
      if (!store) throw new Error("This browser cannot keep recordings across a restart.");
      const recording = await recoverRecording(store, info);
      // A long recording carries on where it left off: what was published stays, and the rest is added to the same dataset as the same session.
      if (info.sink) {
        const finished = await new RecordingPieces({ projectId: info.projectId, datasetName: info.datasetName, session: info.sink.session }, { resume: info.sink }).finish(recording);
        await store.remove(info.id);
        set((s) => ({ recoverable: s.recoverable.filter((i) => i.id !== info.id), saved: finished, phase: "saved", message: "Recovered a recording that was left behind." }));
        return finished;
      }
      const saved = await saveRecordingAsDataset({
        projectId: info.projectId,
        recording,
        datasetName: options.datasetName ?? info.datasetName,
        // Left out: the dataset it was recording into. Given as empty: a new dataset instead.
        appendToDatasetId: options.appendToDatasetId === undefined ? info.datasetId : options.appendToDatasetId || undefined,
      });
      await store.remove(info.id);
      set((s) => ({ recoverable: s.recoverable.filter((i) => i.id !== info.id), saved, phase: "saved", message: "Recovered a recording that was left behind." }));
      return saved;
    },
    async forget(info) {
      await staging()?.remove(info.id);
      set((s) => ({ recoverable: s.recoverable.filter((i) => i.id !== info.id) }));
    },
  };
});
