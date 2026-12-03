"use client";

// The cloud buckets this browser knows: add one (its address, region, bucket and an access key), try it, say whether a pipeline may write to it, and take it away. The key is kept on this
// device only, and is not part of any pipeline: a step names a connection, and an exported or shared pipeline carries neither.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { forgetSecret, getSecret, isSecretRemembered, newConnectionId, removeConnection, saveConnection } from "@/lib/objectStore/connections";
import { corsHelp } from "@/lib/objectStore/corsHelp";
import { useBucketConnections } from "@/lib/objectStore/useBucketConnections";
import { checkEndpoint, testConnection } from "@/lib/objectStore/s3Client";
import type { ObjectStoreConnection } from "@/lib/objectStore/types";

const Field = ({ label, htmlFor, children, hint }: { label: string; htmlFor: string; children: React.ReactNode; hint?: string }) => (
  <div className="space-y-1">
    <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {label}
    </Label>
    {children}
    {hint && <p className="text-[10px] text-muted-foreground">{hint}</p>}
  </div>
);

/** The setting a bucket needs so that this site may talk to it, ready to paste (this dialog is for writing too, so it asks for the write methods as well). */
const corsRule = (origin: string): string => corsHelp({ target: "s3", origin, write: true }).rule;

export { useBucketConnections };

interface Draft {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  remember: boolean;
  allowWrites: boolean;
  writePrefix: string;
  privacy: "public" | "organizational" | "private";
  /** The key that is already kept, for a connection being edited: leaving the key fields empty keeps it. */
  hasKey: boolean;
}

const blank = (): Draft => ({ id: newConnectionId(), name: "", endpoint: "", region: "us-east-1", bucket: "", accessKeyId: "", secretAccessKey: "", sessionToken: "", remember: true, allowWrites: false, writePrefix: "", privacy: "organizational", hasKey: false });

export function BucketConnectionsDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; onSaved?: (connection: ObjectStoreConnection) => void }) {
  const connections = useBucketConnections();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  // Radix does not fire onOpenChange for a parent-driven open, so what a fresh dialog shows is set when it opens.
  useEffect(() => {
    if (open) {
      /* eslint-disable react-hooks/set-state-in-effect -- a dialog that is opened starts from its list, not from what it showed last time */
      setDraft(null);
      setMessage(null);
      /* eslint-enable react-hooks/set-state-in-effect */
    }
  }, [open]);

  const edit = useCallback(async (connection: ObjectStoreConnection) => {
    const secret = await getSecret(connection.id);
    setMessage(null);
    setDraft({
      id: connection.id,
      name: connection.name,
      endpoint: connection.endpoint ?? "",
      region: connection.region,
      bucket: connection.bucket,
      accessKeyId: "",
      secretAccessKey: "",
      sessionToken: "",
      remember: await isSecretRemembered(connection.id),
      allowWrites: connection.allowWrites,
      writePrefix: connection.writePrefix ?? "",
      privacy: connection.privacy ?? "organizational",
      hasKey: !!secret || !!connection.anonymous,
    });
  }, []);

  const toConnection = (d: Draft, existing?: ObjectStoreConnection): ObjectStoreConnection => ({
    id: d.id,
    name: d.name.trim(),
    provider: "s3",
    ...(d.endpoint.trim() ? { endpoint: d.endpoint.trim() } : {}),
    region: d.region.trim() || "us-east-1",
    bucket: d.bucket.trim(),
    allowWrites: d.allowWrites,
    ...(d.writePrefix.trim() ? { writePrefix: d.writePrefix.trim().replace(/^\/+|\/+$/g, "") } : {}),
    privacy: d.privacy,
    ...(existing?.anonymous ? { anonymous: true } : {}),
    createdAt: existing?.createdAt ?? Date.now(),
  });

  const problem = (d: Draft): string | null => {
    if (!d.name.trim()) return "Give the connection a name.";
    if (!d.bucket.trim()) return "Give the bucket's name.";
    if (d.endpoint.trim()) {
      const bad = checkEndpoint(d.endpoint.trim());
      if (bad) return bad;
    }
    if (!d.hasKey && (!d.accessKeyId.trim() || !d.secretAccessKey.trim())) return "Enter the access key id and its secret.";
    if (d.accessKeyId.trim() !== "" !== (d.secretAccessKey.trim() !== "")) return "Enter both the access key id and its secret, or neither to keep the key that is saved.";
    return null;
  };

  const test = async () => {
    if (!draft) return;
    const bad = problem(draft);
    if (bad) return setMessage({ tone: "bad", text: bad });
    const keyed = draft.accessKeyId.trim() ? { accessKeyId: draft.accessKeyId.trim(), secretAccessKey: draft.secretAccessKey.trim(), ...(draft.sessionToken.trim() ? { sessionToken: draft.sessionToken.trim() } : {}) } : await getSecret(draft.id);
    if (!keyed) return setMessage({ tone: "bad", text: "There is no key to try." });
    setBusy(true);
    setMessage({ tone: "ok", text: "Trying it…" });
    try {
      const result = await testConnection({ connection: toConnection(draft), secret: keyed });
      setMessage({ tone: result.ok ? "ok" : "bad", text: result.detail });
    } catch (error) {
      setMessage({ tone: "bad", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!draft) return;
    const bad = problem(draft);
    if (bad) return setMessage({ tone: "bad", text: bad });
    setBusy(true);
    try {
      const connection = toConnection(draft, connections.find((c) => c.id === draft.id));
      const secret = draft.accessKeyId.trim() ? { accessKeyId: draft.accessKeyId.trim(), secretAccessKey: draft.secretAccessKey.trim(), ...(draft.sessionToken.trim() ? { sessionToken: draft.sessionToken.trim() } : {}) } : null;
      await saveConnection(connection, secret, { remember: draft.remember });
      onSaved?.(connection);
      setDraft(null);
      setMessage({ tone: "ok", text: `"${connection.name}" is saved on this device.` });
    } catch (error) {
      setMessage({ tone: "bad", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Cloud storage</DialogTitle>
          <DialogDescription>
            Buckets this browser can save files to: Amazon S3, or any store that speaks its protocol (Cloudflare R2, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces, Google Cloud Storage). The browser talks to the bucket directly; the key is kept on this
            device and is never part of a pipeline, an export or anything DLWAY&rsquo;s server sees.
          </DialogDescription>
        </DialogHeader>

        {!draft && (
          <div className="space-y-2">
            {connections.length === 0 && <p className="text-xs text-muted-foreground">No bucket yet.</p>}
            {connections.map((c) => (
              <div key={c.id} className="flex items-start justify-between gap-2 rounded-md border border-border p-2 text-xs">
                <div className="min-w-0">
                  <p className="font-medium">{c.name}</p>
                  <p className="text-muted-foreground">
                    {c.bucket} · {c.provider === "azure" ? `Azure Blob, ${c.endpoint ?? ""}` : c.provider === "gcs" ? "Google Cloud Storage" : c.endpoint || `Amazon S3, ${c.region}`}
                  </p>
                  <p className="text-[10px] text-muted-foreground">{c.allowWrites ? `Pipelines may write${c.writePrefix ? ` under ${c.writePrefix}/` : ""}` : "Pipelines may not write here"}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  {/* an Azure or Google connection is set up in Data Hub (Add data → Cloud bucket; writing on the Connections screen): this form speaks S3 */}
                  {c.provider === "s3" && (
                    <Button size="sm" variant="outline" onClick={() => void edit(c)}>
                      Edit
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => void forgetSecret(c.id)} title="Keeps the connection, forgets its key">
                    Forget key
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void removeConnection(c.id)}>
                    Remove
                  </Button>
                </div>
              </div>
            ))}
            <Button size="sm" onClick={() => (setMessage(null), setDraft(blank()))}>
              Add a bucket
            </Button>
          </div>
        )}

        {draft && (
          <div className="space-y-3">
            <Field label="Name" htmlFor="bucket-name">
              <Input id="bucket-name" className="h-8 text-xs" value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="Weekly exports" />
            </Field>
            <Field label="Store address" htmlFor="bucket-endpoint" hint="Leave empty for Amazon S3. For another store, its S3 address, such as https://<account>.r2.cloudflarestorage.com or https://s3.us-west-004.backblazeb2.com.">
              <Input id="bucket-endpoint" className="h-8 text-xs" value={draft.endpoint} onChange={(e) => set("endpoint", e.target.value)} placeholder="https://s3.example.com" />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Region" htmlFor="bucket-region" hint="Use auto for Cloudflare R2.">
                <Input id="bucket-region" className="h-8 text-xs" value={draft.region} onChange={(e) => set("region", e.target.value)} />
              </Field>
              <Field label="Bucket" htmlFor="bucket-bucket">
                <Input id="bucket-bucket" className="h-8 text-xs" value={draft.bucket} onChange={(e) => set("bucket", e.target.value)} />
              </Field>
            </div>
            <Field label="Access key id" htmlFor="bucket-key" hint={draft.hasKey ? "A key is saved. Leave both fields empty to keep it, or enter a new one." : "Use a key that may only do what the pipeline needs: put files under one folder."}>
              <Input id="bucket-key" className="h-8 text-xs" value={draft.accessKeyId} onChange={(e) => set("accessKeyId", e.target.value)} autoComplete="off" />
            </Field>
            <Field label="Secret access key" htmlFor="bucket-secret">
              <Input id="bucket-secret" type="password" className="h-8 text-xs" value={draft.secretAccessKey} onChange={(e) => set("secretAccessKey", e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label="Session token (only for temporary keys)" htmlFor="bucket-token">
              <Input id="bucket-token" type="password" className="h-8 text-xs" value={draft.sessionToken} onChange={(e) => set("sessionToken", e.target.value)} autoComplete="off" />
            </Field>
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" className="mt-0.5" checked={draft.remember} onChange={(e) => set("remember", e.target.checked)} />
              <span>
                Remember the key on this device
                <span className="block text-[10px] text-muted-foreground">A scheduled run can only use a key that is kept. Unticked, it is held for this session and forgotten when the tab closes.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" className="mt-0.5" checked={draft.allowWrites} onChange={(e) => set("allowWrites", e.target.checked)} />
              <span>
                A pipeline may put files here
                <span className="block text-[10px] text-muted-foreground">Off, a Save to bucket step refuses this connection. Nothing is ever deleted by a pipeline.</span>
              </span>
            </label>
            {draft.allowWrites && (
              <Field label="Only under this folder (optional)" htmlFor="bucket-prefix" hint="A step that saves anywhere else in the bucket is refused.">
                <Input id="bucket-prefix" className="h-8 text-xs" value={draft.writePrefix} onChange={(e) => set("writePrefix", e.target.value)} placeholder="exports" />
              </Field>
            )}
            <Field label="How private is what goes here" htmlFor="bucket-privacy" hint="A pipeline refuses to send a dataset more private than this.">
              <select id="bucket-privacy" className={`${hubSelectClass} w-full`} value={draft.privacy} onChange={(e) => set("privacy", e.target.value as Draft["privacy"])}>
                <option value="public">Public</option>
                <option value="organizational">Organizational</option>
                <option value="private">Private</option>
              </select>
            </Field>
            <details className="rounded-md border border-border p-2 text-xs">
              <summary className="cursor-pointer font-medium">The bucket has to allow this site (CORS)</summary>
              <p className="mt-1 text-[10px] text-muted-foreground">
                A browser may only read a bucket&rsquo;s answers if the bucket says so. Put this in its CORS setting (for Amazon S3: the bucket&rsquo;s Permissions → Cross-origin resource sharing); the address is this site&rsquo;s own.
              </p>
              <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 text-[10px]">{corsRule(origin)}</pre>
              <Button size="sm" variant="outline" className="mt-1" onClick={() => void navigator.clipboard?.writeText(corsRule(origin))}>
                Copy
              </Button>
            </details>
            {message && <p className={`text-xs ${message.tone === "bad" ? "text-destructive" : "text-muted-foreground"}`}>{message.text}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => void save()}>
                Save
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void test()}>
                Try it
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => (setDraft(null), setMessage(null))}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {!draft && message && <p className={`text-xs ${message.tone === "bad" ? "text-destructive" : "text-muted-foreground"}`}>{message.text}</p>}
      </DialogContent>
    </Dialog>
  );
}
