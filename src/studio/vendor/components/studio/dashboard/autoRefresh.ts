// A dashboard that keeps itself up to date: every few minutes it asks the datasets it draws whether their rows have changed (by a fingerprint of the rows read, not by trusting a version number that a source outside this
// browser does not bump) and brings in only what changed, so a screen left open on a wall or a second monitor shows the data as it is now. It stops asking while the tab is hidden, backs off when a check fails, and gives up
// after a few failures in a row, saying so. The checks are the dashboard's own reads; nothing here talks to a server of its own.
export interface AutoRefreshSettings {
  enabled: boolean;
  /** Minutes between checks, 1 to 1440. */
  everyMinutes: number;
  /** Bring in only the datasets whose rows changed (default); off: re-read every dataset at every check. */
  onlyWhenChanged: boolean;
  /** Do not check while the tab is hidden; check at once when it is shown again if a check was missed. */
  pauseWhenHidden: boolean;
}

export const DEFAULT_AUTO_REFRESH: AutoRefreshSettings = { enabled: false, everyMinutes: 5, onlyWhenChanged: true, pauseWhenHidden: true };
export const REFRESH_CHOICES = [1, 5, 15, 30, 60];
export const MAX_FAILURES = 3;

export function normalizeAutoRefresh(value: Partial<AutoRefreshSettings> | null | undefined): AutoRefreshSettings {
  const minutes = Number(value?.everyMinutes);
  return {
    enabled: value?.enabled === true,
    everyMinutes: Number.isFinite(minutes) ? Math.max(1, Math.min(1440, Math.round(minutes))) : DEFAULT_AUTO_REFRESH.everyMinutes,
    onlyWhenChanged: value?.onlyWhenChanged !== false,
    pauseWhenHidden: value?.pauseWhenHidden !== false,
  };
}

/** A short fingerprint of rows read: the same rows in the same order give the same text, any changed cell, added, removed or moved row gives another. */
export function signatureOfRows(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1b873593;
  const mix = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = (Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13)) >>> 0;
    }
    h1 = Math.imul(h1 ^ 0x1f, 0x01000193) >>> 0; // a separator, so ["ab","c"] and ["a","bc"] differ
    h2 = (Math.imul(h2 + 0x1f, 0x85ebca6b) ^ (h2 >>> 13)) >>> 0;
  };
  mix(headers.join("\u0001"));
  for (const row of rows) {
    for (const cell of row) mix(cell === null || cell === undefined ? "\u0000" : String(cell));
    mix("\u0002");
  }
  return `${rows.length}:${h1.toString(16)}${h2.toString(16)}`;
}

export interface AutoRefreshState {
  /** A check is running. */
  running: boolean;
  checks: number;
  /** Checks that found something new. */
  changes: number;
  lastCheckedAt: number | null;
  lastChangedAt: number | null;
  nextCheckAt: number | null;
  /** Failures in a row. */
  failures: number;
  lastError: string | null;
  /** Gave up after too many failures: it asks again only when switched off and on. */
  stopped: boolean;
  /** The ids that changed at the last check that found anything. */
  lastChangedIds: string[];
}

export const INITIAL_REFRESH_STATE: AutoRefreshState = { running: false, checks: 0, changes: 0, lastCheckedAt: null, lastChangedAt: null, nextCheckAt: null, failures: 0, lastError: null, stopped: false, lastChangedIds: [] };

export interface ProbeResult<T> {
  id: string;
  signature: string;
  data: T;
}

export interface AutoRefresherOptions<T> {
  /** Reads the datasets the dashboard draws and fingerprints them. */
  probe(): Promise<ProbeResult<T>[]>;
  /** Brings in the datasets to take (the changed ones, or all of them when "only when changed" is off). */
  apply(changed: ProbeResult<T>[]): void;
  onState?(state: AutoRefreshState): void;
  now?: () => number;
  isHidden?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class AutoRefresher<T> {
  private settings: AutoRefreshSettings = DEFAULT_AUTO_REFRESH;
  private known = new Map<string, string>();
  private handle: unknown = null;
  private missed = false;
  state: AutoRefreshState = INITIAL_REFRESH_STATE;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private handlers: { probe: AutoRefresherOptions<T>["probe"]; apply: AutoRefresherOptions<T>["apply"] };

  constructor(private readonly options: AutoRefresherOptions<T>) {
    this.handlers = { probe: options.probe, apply: options.apply };
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  private set(patch: Partial<AutoRefreshState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState?.(this.state);
  }

  /** Hands over the newest way to read the datasets and take in what changed: the dashboard's own functions change as it is edited, and the timer must call the newest. */
  setHandlers(probe: AutoRefresherOptions<T>["probe"], apply: AutoRefresherOptions<T>["apply"]): void {
    this.handlers = { probe, apply };
  }

  /** The fingerprints the dashboard already holds (what it loaded), so the first check compares against them. */
  seed(known: Record<string, string>): void {
    for (const [id, signature] of Object.entries(known)) this.known.set(id, signature);
  }

  /** Applies new settings: switching on starts the timer, off stops it, a new interval restarts it. */
  configure(settings: Partial<AutoRefreshSettings>): void {
    const next = normalizeAutoRefresh(settings);
    const restart = next.enabled !== this.settings.enabled || next.everyMinutes !== this.settings.everyMinutes;
    this.settings = next;
    if (restart || !next.enabled) this.cancel();
    if (!next.enabled) {
      this.set({ nextCheckAt: null });
      return;
    }
    if (restart) {
      this.set({ failures: 0, stopped: false, lastError: null });
      this.schedule();
    }
  }

  private cancel(): void {
    if (this.handle !== null) this.clearTimer(this.handle);
    this.handle = null;
  }

  private schedule(extraMs = 0): void {
    this.cancel();
    if (!this.settings.enabled || this.state.stopped) return;
    const ms = this.settings.everyMinutes * 60_000 + extraMs;
    this.set({ nextCheckAt: this.now() + ms });
    this.handle = this.setTimer(() => void this.tick(), ms);
  }

  /** The tab was shown again: a check that was skipped while hidden is made now. */
  visibilityChanged(): void {
    if (!this.options.isHidden?.() && this.missed && this.settings.enabled && !this.state.stopped) {
      this.missed = false;
      void this.tick();
    }
  }

  /** One check, now. Does nothing if one is already running. */
  async tick(): Promise<void> {
    if (this.state.running) return;
    if (this.settings.pauseWhenHidden && this.options.isHidden?.()) {
      this.missed = true;
      this.schedule();
      return;
    }
    this.set({ running: true });
    try {
      const probed = await this.handlers.probe();
      const changed = probed.filter((p) => this.known.get(p.id) !== p.signature);
      for (const p of probed) this.known.set(p.id, p.signature);
      const take = this.settings.onlyWhenChanged ? changed : probed;
      const at = this.now();
      if (take.length > 0) this.handlers.apply(take);
      this.set({
        running: false,
        checks: this.state.checks + 1,
        changes: this.state.changes + (changed.length > 0 ? 1 : 0),
        lastCheckedAt: at,
        ...(changed.length > 0 ? { lastChangedAt: at, lastChangedIds: changed.map((c) => c.id) } : {}),
        failures: 0,
        lastError: null,
      });
      this.schedule();
    } catch (err) {
      const failures = this.state.failures + 1;
      const stopped = failures >= MAX_FAILURES;
      this.set({ running: false, checks: this.state.checks + 1, lastCheckedAt: this.now(), failures, stopped, lastError: err instanceof Error ? err.message : String(err), ...(stopped ? { nextCheckAt: null } : {}) });
      // each failure waits twice as long as the one before
      if (!stopped) this.schedule(this.settings.everyMinutes * 60_000 * (2 ** failures - 1));
    }
  }

  dispose(): void {
    this.cancel();
    this.settings = { ...this.settings, enabled: false };
  }
}

/** "Updated 12:03" for the status line: the time of day, or how long ago when it is today and recent. */
export function describeRefresh(state: AutoRefreshState, now: number): string {
  if (state.stopped) return `Stopped after ${MAX_FAILURES} failed checks${state.lastError ? `: ${state.lastError}` : ""}`;
  if (state.lastCheckedAt === null) return "Not checked yet";
  const ago = Math.max(0, Math.round((now - state.lastCheckedAt) / 60_000));
  const checked = ago < 1 ? "checked just now" : `checked ${ago} min ago`;
  if (state.lastChangedAt === null) return `${checked}, no change seen`;
  const changed = Math.max(0, Math.round((now - state.lastChangedAt) / 60_000));
  return `${checked}, data changed ${changed < 1 ? "just now" : `${changed} min ago`}`;
}
