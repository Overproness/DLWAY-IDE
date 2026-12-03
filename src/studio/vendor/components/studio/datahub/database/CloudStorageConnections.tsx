"use client";

// The cloud buckets this browser knows, beside the database connections: what each is, whether its key is here, how many datasets came from it, and the few things a person does with one (try
// it, forget its key, remove it). Database connections are kept on DLWAY's server with the credentials encrypted there; these are not: the key stays in this browser, and this section says so,
// so the difference is visible. Adding a bucket opens the wizard's cloud source, which is where it is connected and tried.

import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { forgetSecret, getSecret, isSecretRemembered, recordTest, removeConnection, saveConnection } from "@/lib/objectStore/connections";
import { testRead } from "@/lib/objectStore/client";
import { accountName } from "@/lib/objectStore/azureClient";
import { useBucketConnections } from "@/lib/objectStore/useBucketConnections";
import type { ObjectStoreConnection } from "@/lib/objectStore/types";
import { Dot, HubButton, TypeBadge } from "../ui/hub";

type KeyState = "public" | "device" | "session" | "none";
type Tried = { status: "testing" } | { status: "ok" | "failed"; detail: string };

const KEY_TEXT: Record<KeyState, string> = {
  public: "public bucket, no key",
  device: "key on this device",
  session: "key held for this session",
  none: "no key in this browser",
};

const GOOGLE_ENDPOINT = "https://storage.googleapis.com";

const where = (c: ObjectStoreConnection): string => {
  if (c.provider === "azure") return `Azure · ${accountName(c)}`;
  if (c.provider === "gcs") return "Google Cloud Storage";
  if (c.endpoint === GOOGLE_ENDPOINT) return "Google Cloud Storage · HMAC key";
  if (!c.endpoint) return `Amazon S3 · ${c.region}`;
  try {
    return new URL(c.endpoint).host;
  } catch {
    return c.endpoint;
  }
};

export function CloudStorageConnections({ onAddBucket }: { onAddBucket: () => void }) {
  const connections = useBucketConnections();
  const versions = useDatasetStore((s) => s.versions);
  const datasets = useDatasetStore((s) => s.datasets);
  const [keys, setKeys] = useState<Record<string, KeyState>>({});
  const [tried, setTried] = useState<Record<string, Tried>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [writeEdit, setWriteEdit] = useState<{ id: string; prefix: string } | null>(null);

  // Writing is off until it is turned on: a connection made to read is not a licence to write. It can be limited to one folder of the bucket.
  const setWriting = async (c: ObjectStoreConnection, allow: boolean, prefix?: string) => {
    const folder = (prefix ?? c.writePrefix ?? "").split("/").map((p) => p.trim()).filter(Boolean).join("/");
    const { writePrefix: _previous, ...rest } = c;
    void _previous;
    await saveConnection({ ...rest, allowWrites: allow, ...(folder ? { writePrefix: folder } : {}) }, null, { remember: true });
    setWriteEdit(null);
  };

  // whether each key is kept on this device, held for the session, or not here at all
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, KeyState> = {};
      for (const c of connections) {
        next[c.id] = c.anonymous ? "public" : (await isSecretRemembered(c.id)) ? "device" : (await getSecret(c.id)) ? "session" : "none";
      }
      if (!cancelled) setKeys(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [connections]);

  const linked = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dataset of Object.values(datasets)) {
      if (dataset.deletedAt) continue;
      const ref = versions[dataset.currentVersionId]?.bucketRef;
      if (ref) counts.set(ref.connectionId, (counts.get(ref.connectionId) ?? 0) + 1);
    }
    return counts;
  }, [datasets, versions]);

  const test = async (c: ObjectStoreConnection) => {
    setTried((prev) => ({ ...prev, [c.id]: { status: "testing" } }));
    try {
      const secret = c.anonymous ? null : await getSecret(c.id);
      if (!c.anonymous && !secret) return setTried((prev) => ({ ...prev, [c.id]: { status: "failed", detail: "There is no key for this bucket in this browser. Open Add data → Cloud bucket and enter it again." } }));
      const result = await testRead({ connection: c, secret });
      setTried((prev) => ({ ...prev, [c.id]: { status: result.ok ? "ok" : "failed", detail: result.detail } }));
      await recordTest(c.id, result);
    } catch (error) {
      setTried((prev) => ({ ...prev, [c.id]: { status: "failed", detail: error instanceof Error ? error.message : String(error) } }));
    }
  };

  return (
    <section aria-label="Cloud storage" className="mt-[34px]">
      <div className="mb-4 flex items-center gap-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/80">cloud storage · kept on this device</span>
        <span className="h-px flex-1 bg-border" />
        <HubButton variant="outline" size="sm" onClick={onAddBucket}>
          ＋ Add a bucket
        </HubButton>
      </div>
      <p className="mb-3 max-w-[640px] text-[11.5px] leading-snug text-muted-foreground">
        Buckets your browser reads (and, if you allow it, a pipeline writes to) directly. Unlike the database connections above, nothing here goes through DLWAY&apos;s server: the key (an access key, a SAS or a token) stays in this browser.
      </p>
      {connections.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-border px-6 py-6 text-center text-[12.5px] text-muted-foreground">No bucket yet. Amazon S3, R2, MinIO, Backblaze, Wasabi, Google Cloud Storage and Azure Blob Storage can be added.</div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {connections.map((c, i) => {
            const key = keys[c.id];
            const result = tried[c.id];
            const count = linked.get(c.id) ?? 0;
            return (
              <div key={c.id} className={cn("overflow-hidden rounded-[14px] border border-border bg-gradient-to-b to-transparent to-60%", i % 2 === 0 ? "from-primary/[0.1]" : "from-accent/[0.09]")}>
                <div className="flex items-center gap-3 px-[17px] py-[15px]">
                  <TypeBadge label={c.provider === "azure" ? "AZ" : c.provider === "gcs" || c.endpoint === GOOGLE_ENDPOINT ? "GC" : "S3"} size={38} tone={i % 2 === 0 ? "accent" : "magenta"} />
                  <span className="flex min-w-0 flex-col gap-px">
                    <span className="truncate text-[14.5px] font-semibold">{c.name}</span>
                    <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                      {c.bucket} · {where(c)} · {c.allowWrites ? `pipelines may write${c.writePrefix ? ` under ${c.writePrefix}/` : ""}` : "read-only"}
                    </span>
                  </span>
                  <span className={cn("ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[10.5px]", key === "none" ? "text-hub-warn" : "text-muted-foreground")}>
                    <Dot tone={key === "none" ? "warn" : key ? "success" : "neutral"} size={7} />
                    {key ? KEY_TEXT[key] : "…"}
                  </span>
                </div>
                <div className="grid grid-cols-2 border-t border-border/80">
                  <div className="flex flex-col gap-px px-[17px] py-2">
                    <span className={cn("font-mono text-[13px] font-semibold", count > 0 && "text-primary")}>{count.toLocaleString()}</span>
                    <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">datasets from here</span>
                  </div>
                  <div className="flex flex-col gap-px px-[17px] py-2" title={c.lastTest?.detail}>
                    <span className={cn("font-mono text-[13px] font-semibold", c.lastTest && !c.lastTest.ok && "text-hub-danger")}>
                      {c.lastTest ? `${c.lastTest.ok ? "worked" : "failed"} · ${new Date(c.lastTest.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : "not yet"}
                    </span>
                    <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">last tried</span>
                  </div>
                </div>
                {result && result.status !== "testing" && (
                  <div className={cn("border-t px-[17px] py-1.5 font-mono text-[10.5px]", result.status === "ok" ? "border-hub-success/30 bg-hub-success/[0.06] text-hub-success" : "border-hub-danger/30 bg-hub-danger/[0.06] text-hub-danger")}>{result.detail}</div>
                )}
                <div className="flex items-center gap-3.5 border-t border-border/80 px-[17px] py-[11px]">
                  <button type="button" disabled={result?.status === "testing"} onClick={() => void test(c)} className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
                    {result?.status === "testing" ? "Trying…" : "Test"}
                  </button>
                  {key === "device" || key === "session" ? (
                    <button type="button" onClick={() => void forgetSecret(c.id)} className="text-xs text-muted-foreground hover:text-foreground" title="Keeps the connection, forgets its key">
                      Forget key
                    </button>
                  ) : null}
                  {c.anonymous ? null : writeEdit?.id === c.id ? (
                    <span className="flex items-center gap-1.5 text-xs">
                      <span className="text-muted-foreground">write only under</span>
                      <input
                        aria-label="Folder writes are limited to"
                        value={writeEdit.prefix}
                        onChange={(e) => setWriteEdit({ id: c.id, prefix: e.target.value })}
                        placeholder="(anywhere)"
                        className="w-32 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]"
                      />
                      <button type="button" className="font-semibold text-primary" onClick={() => void setWriting(c, true, writeEdit.prefix)}>
                        Allow writing
                      </button>
                      <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setWriteEdit(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : c.allowWrites ? (
                    <button type="button" onClick={() => void setWriting(c, false)} className="text-xs text-muted-foreground hover:text-foreground" title="Pipelines and exports may no longer put files here">
                      Stop writing
                    </button>
                  ) : (
                    <button type="button" onClick={() => setWriteEdit({ id: c.id, prefix: c.writePrefix ?? "" })} className="text-xs text-muted-foreground hover:text-foreground" title="Let pipelines and exports put files in this bucket">
                      Allow writing…
                    </button>
                  )}
                  {removing === c.id ? (
                    <span className="flex items-center gap-2 text-xs">
                      <span className="text-muted-foreground">Remove? Datasets stay; they ask for a key next time.</span>
                      <button type="button" className="font-semibold text-hub-danger" onClick={() => void removeConnection(c.id).then(() => setRemoving(null))}>
                        Remove
                      </button>
                      <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setRemoving(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button type="button" onClick={() => setRemoving(c.id)} className="text-xs text-muted-foreground hover:text-hub-danger">
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
