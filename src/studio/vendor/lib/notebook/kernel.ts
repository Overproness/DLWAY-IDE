// The Python a notebook runs in. The Web Studio backs it with Pyodide or an attached Jupyter server, the desktop IDE
// with the project's own Python; the notebook editor only knows this.

export type KernelStatus = "off" | "starting" | "idle" | "busy" | "dead";

export interface Completion {
  matches: string[];
  /** What each match is (function, module…), when the kernel says. */
  types?: string[];
  /** The part of the code the matches replace, as string offsets. */
  start: number;
  end: number;
}

export interface NotebookKernel {
  /** Runs code and passes on Jupyter messages (stream, display_data, execute_result, error). Resolves when it is done;
   *  `execution_count` comes as an "execute_reply" message. */
  run(code: string, onMessage: (type: string, content: Record<string, unknown>) => void): Promise<void>;
  complete?(code: string, cursor: number): Promise<Completion | null>;
  interrupt(): void | Promise<void>;
  restart(): void | Promise<void>;
  status(): KernelStatus;
  label(): string;
  /** Calls `listener` when the status or label changes; returns how to stop. */
  subscribe(listener: () => void): () => void;
}

// Jupyter counts the cursor in characters; JavaScript strings count UTF-16 units.
export const toCodePoints = (text: string, offset: number) => Array.from(text.slice(0, offset)).length;
export const fromCodePoints = (text: string, count: number) => Array.from(text).slice(0, count).join("").length;
