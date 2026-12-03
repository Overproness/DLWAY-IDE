// Undo and redo for the pipeline editor, as plain data: a stack of what the editor held, with the rules for when a change
// is a new entry. No React in here — the editor feeds it the state it holds (and a key that says whether it MEANS
// anything different: selection and measured sizes aren't), and applies what undo/redo hand back.

export interface HistoryEntry<S> {
  state: S;
  /** Identifies the content: two entries with the same key are the same state as far as undo is concerned. */
  key: string;
}

export const DEFAULT_HISTORY_LIMIT = 100;

export class EditorHistory<S> {
  private past: HistoryEntry<S>[] = [];
  private future: HistoryEntry<S>[] = [];
  private current: HistoryEntry<S> | null = null;

  constructor(private readonly limit = DEFAULT_HISTORY_LIMIT) {}

  /** Starts over from `state` — a pipeline just loaded has no past. */
  reset(state: S, key: string): void {
    this.past = [];
    this.future = [];
    this.current = { state, key };
  }

  get started(): boolean {
    return this.current !== null;
  }

  /** What the editor holds now, as the history knows it. */
  get present(): HistoryEntry<S> | null {
    return this.current;
  }

  /**
   * The editor now holds `state`. A different key is a new entry: the state before it becomes undoable and anything that
   * could have been redone is gone. The same key only refreshes what is held (so undo returns the latest copy, with
   * whatever a non-meaningful change like selection left on it). Returns whether an entry was added.
   */
  record(state: S, key: string): boolean {
    if (!this.current) {
      this.current = { state, key };
      return false;
    }
    if (this.current.key === key) {
      this.current = { state, key };
      return false;
    }
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.current = { state, key };
    return true;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Steps back; returns the state to put on screen, or null when there is nothing to undo. */
  undo(): S | null {
    const previous = this.past.pop();
    if (!previous || !this.current) return null;
    this.future.push(this.current);
    this.current = previous;
    return previous.state;
  }

  /** Steps forward again after an undo. */
  redo(): S | null {
    const next = this.future.pop();
    if (!next || !this.current) return null;
    this.past.push(this.current);
    this.current = next;
    return next.state;
  }

  get undoDepth(): number {
    return this.past.length;
  }

  get redoDepth(): number {
    return this.future.length;
  }
}
