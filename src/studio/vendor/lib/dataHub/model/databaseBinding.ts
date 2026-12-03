import type { DatasetVersion } from "./types";
import type { InlineDataSource } from "../types";
import { fetchWithTimeout } from "@/lib/auth";

type Binding = Pick<InlineDataSource, "sourceKind" | "connectionId" | "tableRef" | "serverDatasetId" | "queryBacked" | "databaseToken" | "rowCountEstimate">;

/** Reconnect a saved live table without ever persisting its short-lived token.
 * A failed reconnect keeps the source live so consumers report the failure
 * instead of silently treating its 200-row preview as the complete dataset. */
export async function restoreDatabaseBinding(ref: DatasetVersion["databaseRef"], datasetId: string, getToken?: () => Promise<string | null>): Promise<Binding> {
  if (!ref || ref.mode === "snapshot") return {};
  const binding: Binding = { sourceKind: "databaseQuery", connectionId: ref.connectionId, tableRef: ref.tableRef, serverDatasetId: datasetId, queryBacked: true, rowCountEstimate: ref.rowCountEstimate ?? null };
  // Older imports did not save the mode or exact table reference. Preserve live
  // semantics, but require re-import instead of guessing from a display name.
  if (ref.mode !== "live" || !ref.tableRef || !ref.connectionId) return binding;
  try {
    const token = await (getToken ? getToken() : (await import("@/lib/account-store")).useAccountStore.getState().getValidToken());
    if (!token) return binding;
    const res = await fetchWithTimeout("/api/studio/database/datasets/token", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ connectionId: ref.connectionId, tableRef: ref.tableRef, rowCountEstimate: ref.rowCountEstimate }) });
    if (!res.ok) return binding;
    const data = await res.json() as { token?: string; binding?: { serverDatasetId?: string } };
    return { ...binding, databaseToken: data.token, serverDatasetId: data.binding?.serverDatasetId ?? datasetId };
  } catch {
    return binding;
  }
}
