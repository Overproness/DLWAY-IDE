// Data saver: when a connection costs by the megabyte, large optional downloads wait and say their size first. It is on when the browser says the person asked for less data
// (Save-Data) or the connection is 2G, or when the person turns it on (desktop browsers rarely report a metered connection, so the manual switch is for everyone else).

export interface ConnectionLike {
  saveData?: boolean;
  effectiveType?: string;
}

export type DataSaverReason = "manual" | "save-data" | "slow-connection";

export interface DataSaverState {
  active: boolean;
  /** Why, for the line that says so; null when it is off. */
  reason: DataSaverReason | null;
}

const SLOW = new Set(["slow-2g", "2g"]);

/** Whether Data saver is on, and why. A manual choice of "off" wins over what the browser reports; "on" always counts. `manual` is null for "follow the browser". */
export function dataSaverState(manual: boolean | null, connection: ConnectionLike | null | undefined): DataSaverState {
  if (manual === true) return { active: true, reason: "manual" };
  if (manual === false) return { active: false, reason: null };
  if (connection?.saveData) return { active: true, reason: "save-data" };
  if (connection?.effectiveType && SLOW.has(connection.effectiveType)) return { active: true, reason: "slow-connection" };
  return { active: false, reason: null };
}

export const DATA_SAVER_TEXT: Record<DataSaverReason, string> = {
  manual: "Data saver is on, as you chose.",
  "save-data": "Data saver is on because this browser is asking sites to use less data.",
  "slow-connection": "Data saver is on because this connection is slow.",
};

/** Whether a download should wait for the person's say-so: only when Data saver is on and the download is optional and large enough to matter (default 5 MB). */
export function shouldAskFirst(state: DataSaverState, bytes: number | null, optional: boolean, thresholdBytes = 5 * 1024 * 1024): boolean {
  return state.active && optional && (bytes === null || bytes >= thresholdBytes);
}
