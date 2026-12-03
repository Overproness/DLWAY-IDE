"use client";

// Cloud bucket source step of the Add-data wizard, laid out like the Kaggle and Hugging Face steps (artboard 7a): connect on the left, then browse and tick what to bring in; what is picked,
// where it goes and the button on the right. (There is no artboard for this step; it is built on the shared parts of ui/hub.tsx and can be restyled when one exists.)
//
// The browser talks to the bucket directly. The key (an S3 access key, an Azure SAS, a Google access token) is used here, on this device, and is kept in this browser only
// (lib/objectStore/connections.ts): it is never part of the import job, which names the connection by id and is saved to IndexedDB. A bucket has to allow this site (CORS); when it does
// not, the step says so and shows the rule. Google's JSON interface (public buckets and access tokens) needs no rule at all.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { detectTemplates } from "@/lib/dataHub/structure/detectTemplate";
import { forgetSecret, getSecret, hasRawSecret, isSecretRemembered, newConnectionId, removeConnection, saveConnection } from "@/lib/objectStore/connections";
import { canQueryInPlace } from "@/lib/objectStore/linkJob";
import type { BucketImportJobInput } from "@/lib/objectStore/importJob";
import { wantsParseStep } from "@/lib/objectStore/reviewDownload";
import { folderOf, parseLocation, type ParsedLocation } from "@/lib/objectStore/parseLocation";
import { checkEndpoint } from "@/lib/objectStore/s3Client";
import { listAll, listObjects, testRead } from "@/lib/objectStore/client";
import { accountName, sasProblem } from "@/lib/objectStore/azureClient";
import { tokenLikelyExpired } from "@/lib/objectStore/gcsClient";
import { fitsInStorage, summarize, suggestName } from "@/lib/objectStore/selection";
import { isArchived, isTokenSecret, ObjectStoreError, type ObjectEntry, type ObjectStoreConnection, type ObjectStoreProvider, type StoredSecret } from "@/lib/objectStore/types";
import { useBucketConnectionsState } from "@/lib/objectStore/useBucketConnections";
import { Callout, CenterMessage, FieldLabel, HubButton, LoadingMessage, Segmented, Spacer, Tag, hubInputClass } from "../ui/hub";
import { formatBytes, formatShortDate } from "../ui/format";
import { CorsHelpPanel } from "./CorsHelpPanel";

/** The tab: which company's store. Google's tab has three ways in (`googleAuth`), one of which (an HMAC key) is spoken to as S3. */
type Provider = "s3" | "gcs" | "azure";
type GoogleAuth = "public" | "token" | "hmac";
const GOOGLE_ENDPOINT = "https://storage.googleapis.com";

/** An S3 directory bucket (S3 Express One Zone): named `name--zone--x-s3`, kept in one Availability Zone, and listed differently. */
export const isDirectoryBucket = (bucket: string) => /--x-s3$/.test(bucket.trim());

/** An Azure storage account given by name or by address, as its Blob address. */
export function azureEndpoint(account: string): string {
  const text = account.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(text) ? text : `https://${text}.blob.core.windows.net`;
}

/** What a connection is shown as: "S3", "Azure", "Google". */
export function storeLabel(connection: Pick<ObjectStoreConnection, "provider" | "endpoint">): string {
  if (connection.provider === "azure") return "Azure";
  if (connection.provider === "gcs" || connection.endpoint === GOOGLE_ENDPOINT) return "Google";
  return "S3";
}

/** Which CORS rule a connection needs, for the help panel. */
const corsTargetOf = (connection: Pick<ObjectStoreConnection, "provider" | "endpoint">) => (connection.provider === "azure" ? "azure" : connection.provider === "gcs" || connection.endpoint === GOOGLE_ENDPOINT ? "gcs" : "s3");
/** More than this many files under one pick is offered a narrower folder, not a download. */
const MAX_FILES = 100_000;
const PAGE = 500;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Draft {
  id: string;
  name: string;
  provider: Provider;
  endpoint: string;
  region: string;
  bucket: string;
  /** The folder to open first (from a pasted link). */
  prefix: string;
  anonymous: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  /** Google: no key (a public bucket), a pasted access token, or an HMAC key through the S3-compatible interface. */
  googleAuth: GoogleAuth;
  /** Google: the pasted access token. */
  token: string;
  /** Azure: the storage account, by name or by its Blob address. */
  account: string;
  /** Azure: the SAS (a SAS link's query string, or the whole link). */
  sas: string;
  remember: boolean;
  /** S3: keep the secret itself (not only a key that signs), so private Parquet files can be queried in place: the data engine signs its own requests. */
  keepSecret: boolean;
  /** An existing connection being given its key again: the id, name and address stay. */
  existing: boolean;
}

const blankDraft = (): Draft => ({
  id: newConnectionId(),
  name: "",
  provider: "s3",
  endpoint: "",
  region: "us-east-1",
  bucket: "",
  prefix: "",
  anonymous: false,
  accessKeyId: "",
  secretAccessKey: "",
  sessionToken: "",
  googleAuth: "token",
  token: "",
  account: "",
  sas: "",
  remember: true,
  keepSecret: false,
  existing: false,
});

/** The SAS out of whatever was pasted: the whole link, its query string, or the query string with its "?". */
const sasOf = (text: string) => {
  const trimmed = text.trim();
  const at = trimmed.indexOf("?");
  return at >= 0 ? trimmed.slice(at + 1) : trimmed;
};

/** The provider a draft is saved as, and whether it reads with no key. */
const kindOf = (d: Pick<Draft, "provider" | "googleAuth">): ObjectStoreProvider => (d.provider === "azure" ? "azure" : d.provider === "gcs" && d.googleAuth !== "hmac" ? "gcs" : "s3");
const anonymousOf = (d: Pick<Draft, "provider" | "googleAuth" | "anonymous">): boolean => (d.provider === "gcs" ? d.googleAuth === "public" : d.anonymous);
const blankConnection: ObjectStoreConnection = { id: "", name: "", provider: "azure", region: "auto", bucket: "", allowWrites: false, createdAt: 0 };

/** The form, filled in from a pasted address. */
function draftFromLink(parsed: ParsedLocation, base: Draft): Draft {
  if (parsed.provider === "azure") {
    return { ...base, provider: "azure", bucket: parsed.bucket, prefix: folderOf(parsed.prefix), name: base.name || parsed.bucket, endpoint: "", region: "auto", account: parsed.account ?? base.account, ...(parsed.sas ? { sas: parsed.sas, anonymous: false } : {}) };
  }
  if (parsed.provider === "gcs") return { ...base, provider: "gcs", bucket: parsed.bucket, prefix: folderOf(parsed.prefix), name: base.name || parsed.bucket, endpoint: "", region: "auto" };
  return {
    ...base,
    provider: "s3",
    bucket: parsed.bucket,
    prefix: folderOf(parsed.prefix),
    name: base.name || parsed.bucket,
    endpoint: parsed.endpoint ?? "",
    region: parsed.region ?? (parsed.endpoint ? "auto" : base.region === "auto" ? "us-east-1" : base.region),
  };
}

const linkNoteFor = (parsed: ParsedLocation) => `${parsed.store}${parsed.prefix ? ` · opens ${folderOf(parsed.prefix) || "at the top"}` : ""}${parsed.sas ? " · the SAS from the link is filled in" : ""}`;

type TestState = { status: "idle" } | { status: "testing" } | { status: "failed"; kind: ObjectStoreError["kind"]; detail: string };

interface Listing {
  /** Which connection and folder this is the listing of, so a listing that has arrived can be told from one still on its way. */
  key: string;
  folders: string[];
  objects: ObjectEntry[];
  nextToken: string | null;
}

export function CloudBucketSource({
  onImport,
  onConnectionChange,
  initialLink,
}: {
  onImport: (input: BucketImportJobInput) => Promise<void>;
  onConnectionChange?: (label: string | null) => void;
  /** A bucket address handed over (From URL): the form opens filled in from it. */
  initialLink?: string;
}) {
  const { connections, loaded } = useBucketConnectionsState();
  const [activeId, setActiveId] = useState<string | null>(null);
  // A form being filled in. With nothing saved a blank one is shown without anyone asking for it; an address handed over opens one filled in.
  const [blank] = useState(blankDraft);
  const [handedOver] = useState(() => (initialLink ? parseLocation(initialLink) : null));
  const [draft, setDraft] = useState<Draft | null>(() => (handedOver ? draftFromLink(handedOver, blankDraft()) : null));
  const [link, setLink] = useState(initialLink ?? "");
  const [linkNote, setLinkNote] = useState<string | null>(() => (handedOver ? linkNoteFor(handedOver) : null));
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [startPrefix, setStartPrefix] = useState("");
  // A connection saved a moment ago, which the list has not caught up with yet.
  const [pending, setPending] = useState<string | null>(null);

  const [secretState, setSecretState] = useState<{ id: string; secret: StoredSecret | null } | null>(null);

  const [prefix, setPrefix] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [listingError, setListingError] = useState<{ key: string; kind: ObjectStoreError["kind"]; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [filter, setFilter] = useState("");
  const listingSeq = useRef(0);

  const [selected, setSelected] = useState<Map<string, ObjectEntry>>(new Map());
  const [pickedFolders, setPickedFolders] = useState<Set<string>>(new Set());
  const [folderBusy, setFolderBusy] = useState<{ prefix: string; count: number } | null>(null);
  const [folderNote, setFolderNote] = useState<string | null>(null);

  const [datasetName, setDatasetName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);
  const [how, setHow] = useState<"import" | "live">("import");
  const [importError, setImportError] = useState<string | null>(null);

  const form = draft ?? (loaded && connections.length === 0 ? blank : null);
  // The one that is open: the one chosen, else the first saved (which is also what follows removing the open one), unless it is one saved a moment ago that has not shown up yet.
  const connection = form ? null : (connections.find((c) => c.id === activeId) ?? (activeId !== null && activeId === pending ? null : (connections[0] ?? null)));
  const connectionId = connection?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    void navigator.storage?.estimate?.().then((e) => !cancelled && e.quota !== undefined && setFreeBytes(e.quota - (e.usage ?? 0)));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => onConnectionChange?.(connection ? connection.bucket : null), [connection, onConnectionChange]);

  // The key of the open connection: held here, not in any state that is saved.
  useEffect(() => {
    if (!connectionId) return;
    let cancelled = false;
    void getSecret(connectionId).then((found) => {
      if (!cancelled) setSecretState({ id: connectionId, secret: found });
    });
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  const secretReady = !!connection && secretState?.id === connection.id;
  const secret = secretReady ? secretState.secret : null;
  const usable = !!connection && secretReady && (connection.anonymous || !!secret);
  const requestFor = useCallback((c: ObjectStoreConnection, key: StoredSecret | null) => ({ connection: c, secret: c.anonymous ? null : key }), []);
  const tokenStale = !!connection && connection.provider === "gcs" && isTokenSecret(secret) && tokenLikelyExpired(secret.givenAt);

  const listingKey = connection ? `${connection.id}|${prefix}` : "";
  const shown = listing?.key === listingKey ? listing : null;
  const shownError = listingError?.key === listingKey ? listingError : null;

  const loadMore = async () => {
    if (!connection || !shown?.nextToken) return;
    const seq = ++listingSeq.current;
    const at = shown.key;
    setLoadingMore(true);
    try {
      const page = await listObjects(requestFor(connection, secret), { prefix, delimiter: "/", maxKeys: PAGE, continuationToken: shown.nextToken });
      if (seq === listingSeq.current) setListing((prev) => (prev?.key === at ? { key: at, folders: [...prev.folders, ...page.folders], objects: [...prev.objects, ...page.objects], nextToken: page.nextToken } : prev));
    } catch (err) {
      if (seq === listingSeq.current) setListingError({ key: at, kind: err instanceof ObjectStoreError ? err.kind : "other", message: errorMessage(err) });
    } finally {
      setLoadingMore(false);
    }
  };

  // The first page of a folder. Nothing is set until the answer arrives: what is on screen is the listing whose key matches, so a folder still loading simply has none yet.
  useEffect(() => {
    if (!connection || !usable) return;
    const seq = ++listingSeq.current;
    const at = `${connection.id}|${prefix}`;
    void (async () => {
      try {
        const page = await listObjects(requestFor(connection, secret), { prefix, delimiter: "/", maxKeys: PAGE });
        if (seq === listingSeq.current) setListing({ key: at, ...page });
      } catch (err) {
        if (seq === listingSeq.current) setListingError({ key: at, kind: err instanceof ObjectStoreError ? err.kind : "other", message: errorMessage(err) });
      }
    })();
  }, [connection, secret, usable, prefix, requestFor]);

  const openConnection = (id: string, folder = "") => {
    setActiveId(id);
    setDraft(null);
    setPrefix(folder);
    setFilter("");
    setSelected(new Map());
    setPickedFolders(new Set());
    setFolderNote(null);
    setImportError(null);
    setNameTouched(false);
    setTest({ status: "idle" });
  };

  // ── connecting ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  const update = (change: (d: Draft) => Draft) => setDraft((d) => change(d ?? blank));
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => update((d) => ({ ...d, [key]: value }));

  const setProvider = (provider: Provider) =>
    update((d) => {
      if (provider === "s3") return { ...d, provider, region: d.region === "auto" ? "us-east-1" : d.region };
      return { ...d, provider, endpoint: "", region: "auto" };
    });

  const applyLink = () => {
    const parsed = parseLocation(link);
    if (!parsed) {
      setLinkNote("That is not a bucket address. Try s3://bucket/folder, gs://bucket/folder, or the https address of one.");
      return;
    }
    setLinkNote(linkNoteFor(parsed));
    update((base) => draftFromLink(parsed, base));
    setTest({ status: "idle" });
  };

  const problem = (d: Draft): string | null => {
    const kind = kindOf(d);
    const anonymous = anonymousOf(d);
    if (!d.bucket.trim()) return d.provider === "azure" ? "Give the container's name." : "Give the bucket's name.";
    if (kind === "azure") {
      if (!d.account.trim() && !d.existing) return "Give the storage account (its name, or its https://<account>.blob.core.windows.net address).";
      if (d.account.trim()) {
        const bad = checkEndpoint(azureEndpoint(d.account));
        if (bad) return bad;
      }
      if (!anonymous && !d.existing && !d.sas.trim()) return "Paste a SAS for the container (Read and List), or tick “No key (public container)”.";
      if (!anonymous && d.sas.trim()) return sasProblem(sasOf(d.sas));
      return null;
    }
    if (kind === "gcs") {
      if (!anonymous && !d.existing && !d.token.trim()) return "Paste an access token (gcloud auth print-access-token), or choose “Public bucket”.";
      return null;
    }
    if (isDirectoryBucket(d.bucket)) return "S3 directory buckets (names ending in --x-s3) are not supported: they are kept in one Availability Zone and list differently. Copy the files to a general purpose bucket, or download them with the AWS CLI and drop the folder here.";
    if (d.provider === "s3" && d.endpoint.trim()) {
      const bad = checkEndpoint(d.endpoint.trim());
      if (bad) return bad;
    }
    if (d.provider === "s3" && !d.endpoint.trim() && !d.region.trim()) return "Give the bucket's region (Amazon S3 signs for one).";
    if (!anonymous && !d.existing && (!d.accessKeyId.trim() || !d.secretAccessKey.trim())) return d.provider === "gcs" ? "Enter the HMAC key's access id and its secret." : "Enter the access key id and its secret, or tick “No key (public bucket)”.";
    if (!anonymous && d.accessKeyId.trim() !== "" !== (d.secretAccessKey.trim() !== "")) return "Enter both the access key id and its secret.";
    if (!anonymous && d.existing && d.keepSecret && !d.secretAccessKey.trim()) return "Enter the access key id and secret again: the one kept in this browser can only sign, and query in place needs the secret itself.";
    return null;
  };

  const connect = async () => {
    if (!form) return;
    const bad = problem(form);
    if (bad) return setTest({ status: "failed", kind: "other", detail: bad });
    setTest({ status: "testing" });
    const kind = kindOf(form);
    const anonymous = anonymousOf(form);
    // a connection a pipeline already writes to keeps what it was set to; a new one only reads
    const prior = connections.find((c) => c.id === form.id);
    const typed: StoredSecret | null =
      kind === "azure"
        ? form.sas.trim()
          ? { kind: "sas", sas: sasOf(form.sas) }
          : null
        : kind === "gcs"
          ? form.token.trim()
            ? { kind: "token", token: form.token.trim(), givenAt: Date.now() }
            : null
          : form.accessKeyId.trim()
            ? { accessKeyId: form.accessKeyId.trim(), secretAccessKey: form.secretAccessKey.trim(), ...(form.sessionToken.trim() ? { sessionToken: form.sessionToken.trim() } : {}) }
            : null;
    const keyed = anonymous ? null : (typed ?? (await getSecret(form.id)));
    const endpoint = kind === "azure" ? (form.account.trim() ? azureEndpoint(form.account) : (prior?.endpoint ?? "")) : form.provider === "gcs" ? (kind === "s3" ? GOOGLE_ENDPOINT : "") : form.endpoint.trim();
    const build = (region: string): ObjectStoreConnection => ({
      id: form.id,
      name: form.name.trim() || form.bucket.trim(),
      provider: kind,
      ...(endpoint ? { endpoint } : {}),
      region: kind === "s3" && form.provider === "s3" ? region.trim() || "us-east-1" : "auto",
      bucket: form.bucket.trim(),
      ...(anonymous ? { anonymous: true } : {}),
      allowWrites: prior?.allowWrites ?? false,
      ...(prior?.writePrefix ? { writePrefix: prior.writePrefix } : {}),
      privacy: prior?.privacy ?? "organizational",
      createdAt: prior?.createdAt ?? Date.now(),
    });
    let candidate = build(form.region);
    let result = await testRead(requestFor(candidate, keyed), { prefix: form.prefix });
    // A key signs for one region and the store says which that is, so a wrong one is put right instead of left to the person to look up.
    if (!result.ok && result.hint?.region && result.hint.region !== candidate.region) {
      candidate = build(result.hint.region);
      result = await testRead(requestFor(candidate, keyed), { prefix: form.prefix });
    }
    if (!result.ok) return setTest({ status: "failed", kind: result.kind, detail: result.detail });
    await saveConnection({ ...candidate, lastTest: { at: Date.now(), ok: true, detail: result.detail } }, typed, { remember: form.remember, keepSecret: form.keepSecret });
    setPending(candidate.id);
    setStartPrefix(form.prefix);
    openConnection(candidate.id, form.prefix);
  };

  const editKey = async (c: ObjectStoreConnection, keepSecret = false) => {
    setTest({ status: "idle" });
    setLinkNote(null);
    const google = c.provider === "gcs" || c.endpoint === GOOGLE_ENDPOINT;
    setDraft({
      ...blankDraft(),
      id: c.id,
      name: c.name,
      provider: c.provider === "azure" ? "azure" : google ? "gcs" : "s3",
      endpoint: c.provider === "s3" && !google ? (c.endpoint ?? "") : "",
      region: c.region,
      bucket: c.bucket,
      anonymous: !!c.anonymous,
      googleAuth: c.provider === "gcs" ? (c.anonymous ? "public" : "token") : "hmac",
      account: c.provider === "azure" ? (c.endpoint ?? "") : "",
      // a key being given again after it was forgotten (or on another device) gets the usual default, ticked (D2); one being replaced keeps how it was kept
      remember: (await isSecretRemembered(c.id)) || !(await getSecret(c.id)),
      keepSecret,
      existing: true,
    });
  };

  // ── picking ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  const toggleFile = (entry: ObjectEntry) =>
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(entry.key)) next.delete(entry.key);
      else next.set(entry.key, entry);
      return next;
    });

  const toggleFolder = async (folder: string) => {
    if (!connection || !usable) return;
    setFolderNote(null);
    if (pickedFolders.has(folder)) {
      setPickedFolders((prev) => new Set([...prev].filter((p) => p !== folder)));
      setSelected((prev) => new Map([...prev].filter(([key]) => !key.startsWith(folder))));
      return;
    }
    setFolderBusy({ prefix: folder, count: 0 });
    try {
      const found = await listAll(requestFor(connection, secret), folder, { limit: MAX_FILES, onPage: (count) => setFolderBusy({ prefix: folder, count }) });
      if (found.truncated) {
        setFolderNote(`More than ${MAX_FILES.toLocaleString()} files are under ${folder}. Open it and pick a narrower folder.`);
        return;
      }
      if (found.objects.length === 0) {
        setFolderNote(`There are no files under ${folder}.`);
        return;
      }
      setPickedFolders((prev) => new Set(prev).add(folder));
      setSelected((prev) => {
        const next = new Map(prev);
        for (const entry of found.objects) next.set(entry.key, entry);
        return next;
      });
    } catch (err) {
      setFolderNote(errorMessage(err));
    } finally {
      setFolderBusy(null);
    }
  };

  const picked = useMemo(() => [...selected.values()], [selected]);
  const summary = useMemo(() => summarize(picked, [...pickedFolders]), [picked, pickedFolders]);
  const layout = useMemo(() => (summary.paths.length > 1 ? detectTemplates(summary.paths)[0] : undefined), [summary.paths]);
  // The name follows what is picked until the person types one of their own.
  const name = nameTouched ? datasetName : suggestName(summary.root, picked, connection?.bucket ?? "bucket");

  const needle = filter.trim().toLowerCase();
  const visibleFolders = (shown?.folders ?? []).filter((f) => f.slice(prefix.length).toLowerCase().includes(needle));
  const visibleFiles = (shown?.objects ?? []).filter((o) => o.key.slice(prefix.length).toLowerCase().includes(needle));
  const crumbs = prefix.split("/").filter(Boolean);
  const inPlaceOk = canQueryInPlace(picked);
  const live = how === "live" && inPlaceOk;
  // private S3 files read in place need the secret itself inside the data engine (a key kept only to sign cannot do it)
  const needsSecret = live && !!connection && connection.provider === "s3" && !connection.anonymous && !hasRawSecret(secret);
  const tooBig = !live && !fitsInStorage(summary.bytes, freeBytes);
  const tooMany = summary.count > MAX_FILES;

  const startImport = async () => {
    if (!connection || summary.count === 0) return;
    setImporting(true);
    setImportError(null);
    try {
      await onImport({
        bucketImport: true,
        mode: live ? "live" : "import",
        connectionId: connection.id,
        datasetName: name.trim() || connection.bucket,
        prefix: summary.root,
        ...(pickedFolders.size > 0 ? { folders: [...pickedFolders].sort() } : {}),
        objects: picked.filter((o) => !isArchived(o)).map((o) => ({ key: o.key, size: o.size, etag: o.etag, lastModified: o.lastModified, ...(o.storageClass ? { storageClass: o.storageClass } : {}) })),
      });
    } catch (err) {
      setImportError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  // ── screen ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  const failure = test.status === "failed" ? test : null;
  const corsFailure = (failure && failure.kind === "cors") || shownError?.kind === "cors";
  const corsTarget = form ? (form.provider === "azure" ? "azure" : form.provider === "gcs" ? "gcs" : "s3") : connection ? corsTargetOf(connection) : "s3";
  const corsBucket = form?.bucket.trim() || connection?.bucket || "";
  const corsAccount = form?.provider === "azure" && form.account.trim() ? accountName({ ...blankConnection, endpoint: azureEndpoint(form.account) }) : connection?.provider === "azure" ? accountName(connection) : undefined;

  return (
    <div className="flex min-h-[560px] flex-1 flex-col gap-3.5">
      <div className="flex items-baseline gap-3">
        <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Add from a cloud bucket</h2>
        <Spacer />
        <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
          <span className={cn("h-1.5 w-1.5 rounded-full", connection && usable ? "bg-hub-success" : "bg-muted-foreground/50")} />
          {connection && usable ? (
            <>
              {storeLabel(connection)} · <span className="font-semibold text-foreground/90">{connection.bucket}</span> · {connection.anonymous ? "public, no key" : "key on this device"}
            </>
          ) : (
            "not connected"
          )}
        </span>
      </div>

      <div className="flex items-center gap-2.5 rounded-[10px] border border-border bg-card/55 px-3.5 py-[9px]">
        <span className="text-[13px] text-muted-foreground">⌗</span>
        <input
          id="cloud-link"
          aria-label="Bucket address"
          value={link}
          onChange={(e) => {
            setLink(e.target.value);
            setLinkNote(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && applyLink()}
          placeholder="paste s3://bucket/folder, gs://bucket/folder, an Azure SAS link or an https address"
          className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground"
        />
        <HubButton variant="outline" size="sm" disabled={!link.trim()} onClick={applyLink}>
          Fill in
        </HubButton>
      </div>
      {linkNote && <span className="-mt-2 px-1 text-[11.5px] text-muted-foreground">{linkNote}</span>}

      <div className="flex min-h-0 flex-1 gap-4">
        {/* ── Left: connect, or browse ── */}
        <div className="flex min-w-0 flex-[1.15] flex-col gap-2.5">
          {form ? (
            <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-card/55 p-4">
              <div className="flex items-center gap-2.5">
                <span className="text-[13px] font-semibold">{form.existing ? `Key for ${form.name}` : "Connect a bucket"}</span>
                <Spacer />
                {connections.length > 0 && (
                  <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => (setDraft(null), setTest({ status: "idle" }))}>
                    Cancel
                  </HubButton>
                )}
              </div>
              {!form.existing && (
                <Segmented
                  size="sm"
                  value={form.provider}
                  onChange={setProvider}
                  options={[
                    { value: "s3", label: "S3-compatible" },
                    { value: "gcs", label: "Google Cloud Storage" },
                    { value: "azure", label: "Azure Blob" },
                  ]}
                />
              )}
              {form.provider === "gcs" && (
                <Segmented<GoogleAuth>
                  size="sm"
                  value={form.googleAuth}
                  onChange={(value) => set("googleAuth", value)}
                  options={[
                    { value: "public", label: "Public bucket" },
                    { value: "token", label: "Access token" },
                    { value: "hmac", label: "HMAC key" },
                  ]}
                />
              )}
              {(form.provider === "azure" && !form.anonymous) || (form.provider === "gcs" && form.googleAuth !== "public") ? (
                <span className="text-[11px] leading-snug text-hub-warn" title="Reading public data on this service was checked against the real service; signing in with a key has not been yet.">
                  {form.provider === "azure" ? "Should work, not yet checked on a real Azure account (it was checked against Microsoft's own Azure emulator)." : "Should work, not yet checked on a real Google account (public buckets were checked against Google itself)."}
                </span>
              ) : null}
              <span className="text-[11.5px] leading-snug text-muted-foreground">
                {form.provider === "azure"
                  ? "A container in an Azure storage account, read with a SAS (Read and List) or, for a public container, with no key. The storage account needs a CORS rule for this site."
                  : form.provider === "gcs"
                    ? form.googleAuth === "hmac"
                      ? "An HMAC key made for your Google account or service account (Cloud Storage → Settings → Interoperability), through Google's S3-compatible interface. The bucket needs a CORS rule for this site."
                      : form.googleAuth === "token"
                        ? "A short-lived access token from `gcloud auth print-access-token`. Google lets every site read its JSON interface, so the bucket needs no CORS rule. A token lasts about an hour."
                        : "A bucket anyone may read. Google lets every site read its JSON interface, so the bucket needs no CORS rule."
                    : "Amazon S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces. Leave the address empty for Amazon S3 itself; not sure of the region? Leave it: the right one is found when you connect."}
              </span>
              {!form.existing && (
                <div className="grid grid-cols-2 gap-2">
                  {form.provider === "azure" && (
                    <label className="col-span-2 flex flex-col gap-1">
                      <FieldLabel>storage account</FieldLabel>
                      <input id="cloud-account" className={hubInputClass} value={form.account} onChange={(e) => set("account", e.target.value)} placeholder="mystorage, or https://mystorage.blob.core.windows.net" />
                    </label>
                  )}
                  <label className={cn("flex flex-col gap-1", form.provider !== "s3" && "col-span-2")}>
                    <FieldLabel>{form.provider === "azure" ? "container" : "bucket"}</FieldLabel>
                    <input id="cloud-bucket" className={hubInputClass} value={form.bucket} onChange={(e) => set("bucket", e.target.value)} placeholder="my-data" />
                  </label>
                  {form.provider === "s3" && (
                    <label className="flex flex-col gap-1">
                      <FieldLabel>region</FieldLabel>
                      <input id="cloud-region" className={hubInputClass} value={form.region} onChange={(e) => set("region", e.target.value)} placeholder="us-east-1" />
                    </label>
                  )}
                  {form.provider === "s3" && (
                    <label className="col-span-2 flex flex-col gap-1">
                      <FieldLabel>store address (empty for Amazon S3)</FieldLabel>
                      <input id="cloud-endpoint" className={hubInputClass} value={form.endpoint} onChange={(e) => set("endpoint", e.target.value)} placeholder="https://<account>.r2.cloudflarestorage.com" />
                    </label>
                  )}
                  <label className="col-span-2 flex flex-col gap-1">
                    <FieldLabel>name</FieldLabel>
                    <input id="cloud-name" className={hubInputClass} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder={form.bucket || "Weekly exports"} />
                  </label>
                </div>
              )}
              {form.provider !== "gcs" && (
                <label htmlFor="cloud-anonymous" className="flex items-center gap-2 text-xs">
                  <input id="cloud-anonymous" type="checkbox" checked={form.anonymous} onChange={(e) => set("anonymous", e.target.checked)} className="accent-[hsl(var(--primary))]" />
                  {form.provider === "azure" ? "No key (public container)" : "No key (public bucket)"}
                </label>
              )}
              {!anonymousOf(form) && (
                <div className="flex flex-col gap-2">
                  {form.provider === "azure" ? (
                    <>
                      <input id="cloud-sas" aria-label="SAS" type="password" className={hubInputClass} value={form.sas} onChange={(e) => set("sas", e.target.value)} placeholder="SAS token, or the whole SAS link" autoComplete="off" />
                      <span className="text-[11px] leading-snug text-muted-foreground">
                        Make it for this container with the Read and List permissions only, HTTPS only, and an expiry (Azure portal → the container → Shared access tokens). It is sent to nobody but Azure, never to the DLWAY server. Never paste the account key.
                      </span>
                    </>
                  ) : form.provider === "gcs" && form.googleAuth === "token" ? (
                    <>
                      <input id="cloud-gtoken" aria-label="Access token" type="password" className={hubInputClass} value={form.token} onChange={(e) => set("token", e.target.value)} placeholder="ya29.… (gcloud auth print-access-token)" autoComplete="off" />
                      <span className="text-[11px] leading-snug text-muted-foreground">
                        Lasts about an hour; when it runs out you are asked for a new one. Use an account that may only read this bucket (Storage Object Viewer). It is sent to nobody but Google, never to the DLWAY server.
                      </span>
                    </>
                  ) : (
                    <>
                      <input id="cloud-key" aria-label="Access key id" className={hubInputClass} value={form.accessKeyId} onChange={(e) => set("accessKeyId", e.target.value)} placeholder={form.provider === "gcs" ? "HMAC access id" : "access key id"} autoComplete="off" />
                      <input
                        id="cloud-secret"
                        aria-label="Secret access key"
                        type="password"
                        className={hubInputClass}
                        value={form.secretAccessKey}
                        onChange={(e) => set("secretAccessKey", e.target.value)}
                        placeholder={form.provider === "gcs" ? "HMAC secret" : "secret access key"}
                        autoComplete="new-password"
                      />
                      {form.provider === "s3" && (
                        <label htmlFor="cloud-keep-secret" className="flex items-start gap-2 text-xs">
                          <input id="cloud-keep-secret" type="checkbox" checked={form.keepSecret} onChange={(e) => set("keepSecret", e.target.checked)} className="mt-0.5 accent-[hsl(var(--primary))]" />
                          <span>
                            Allow query in place of private Parquet files
                            <span className="block text-[11px] text-muted-foreground">The data engine signs its own requests, so it is given the secret itself. Unticked, the secret is kept as a key that can only sign, and cannot be read back.</span>
                          </span>
                        </label>
                      )}
                      {form.provider === "s3" && (
                        <input
                          id="cloud-token"
                          aria-label="Session token"
                          type="password"
                          className={hubInputClass}
                          value={form.sessionToken}
                          onChange={(e) => set("sessionToken", e.target.value)}
                          placeholder="session token (only for temporary keys)"
                          autoComplete="off"
                        />
                      )}
                      <span className="text-[11px] leading-snug text-muted-foreground">
                        Use a read-only key that may list this bucket and read its objects, nothing more. It signs requests on this device and is sent to nobody but the store, never to the DLWAY server.
                      </span>
                    </>
                  )}
                  <label htmlFor="cloud-remember" className="flex items-center gap-2 text-xs">
                    <input id="cloud-remember" type="checkbox" checked={form.remember} onChange={(e) => set("remember", e.target.checked)} className="accent-[hsl(var(--primary))]" />
                    Remember on this device
                    <span className="text-[11px] text-muted-foreground">{form.remember ? "kept in this browser's storage" : "forgotten when you close DLWAY"}</span>
                  </label>
                </div>
              )}
              {failure && failure.kind !== "cors" && <Callout tone="danger">{failure.detail}</Callout>}
              {failure && failure.kind === "cors" && <Callout tone="warn">The bucket answered but does not allow this site. The rule to paste is on the right.</Callout>}
              <HubButton variant="gradient" busy={test.status === "testing"} disabled={test.status === "testing"} onClick={() => void connect()} className="self-start px-4">
                Check &amp; connect
              </HubButton>
            </div>
          ) : connection ? (
            <>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Connection"
                  value={connection.id}
                  onChange={(e) => (e.target.value === "__new" ? setDraft(blankDraft()) : openConnection(e.target.value))}
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary/60"
                >
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {storeLabel(c)} · {c.bucket}
                    </option>
                  ))}
                  <option value="__new">＋ Add another bucket…</option>
                </select>
                <HubButton
                  variant="text"
                  size="xs"
                  className="text-muted-foreground"
                  onClick={() => void forgetSecret(connection.id).then(() => setSecretState({ id: connection.id, secret: null }))}
                  title="Keeps the connection, forgets its key"
                >
                  Forget key
                </HubButton>
                <HubButton
                  variant="text"
                  size="xs"
                  className="text-muted-foreground"
                  onClick={async () => {
                    await removeConnection(connection.id);
                    setActiveId(null);
                    setSelected(new Map());
                    setPickedFolders(new Set());
                  }}
                >
                  Remove
                </HubButton>
              </div>

              {tokenStale && (
                <Callout tone="warn">
                  This access token was pasted more than an hour ago, so Google has probably stopped accepting it.{" "}
                  <button type="button" className="font-semibold underline" onClick={() => void editKey(connection)}>
                    Paste a new token
                  </button>
                </Callout>
              )}
              {secretReady && !usable ? (
                <div className="flex flex-col gap-2 rounded-xl border border-border bg-card/55 p-4">
                  <Callout tone="warn">The {connection.provider === "azure" ? "SAS" : connection.provider === "gcs" ? "access token" : "key"} for {connection.name} is not kept in this browser (it was not remembered, or this is another device).</Callout>
                  <HubButton variant="outline" className="self-start" onClick={() => void editKey(connection)}>
                    Enter the key again
                  </HubButton>
                </div>
              ) : (
                <>
                  <label className="flex items-center gap-[9px] rounded-[9px] border border-border bg-foreground/[0.04] px-3 py-[7px]">
                    <Search className="h-3.5 w-3.5 text-muted-foreground" />
                    <input id="cloud-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="filter this folder by name" className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground" />
                  </label>
                  <div className="flex flex-wrap items-center gap-1 font-mono text-[11px] text-muted-foreground">
                    <button type="button" className="hover:text-foreground" onClick={() => setPrefix("")}>
                      {connection.bucket}
                    </button>
                    {crumbs.map((part, i) => (
                      <span key={`${part}-${i}`} className="flex items-center gap-1">
                        <span>/</span>
                        <button type="button" className="hover:text-foreground" onClick={() => setPrefix(`${crumbs.slice(0, i + 1).join("/")}/`)}>
                          {part}
                        </button>
                      </span>
                    ))}
                  </div>
                  {shownError ? (
                    <Callout tone={shownError.kind === "cors" ? "warn" : "danger"}>{shownError.kind === "cors" ? "This bucket does not allow this site yet. The rule to paste is on the right." : shownError.message}</Callout>
                  ) : !shown ? (
                    <LoadingMessage>Listing {prefix || connection.bucket}…</LoadingMessage>
                  ) : (
                    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
                      {visibleFolders.length === 0 && visibleFiles.length === 0 && <span className="px-1 text-xs text-muted-foreground">{filter ? "Nothing here matches." : "This folder is empty."}</span>}
                      {visibleFolders.map((folder) => (
                        <div key={folder} className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                          <input
                            type="checkbox"
                            aria-label={`Everything under ${folder}`}
                            checked={pickedFolders.has(folder) || folderBusy?.prefix === folder}
                            disabled={!!folderBusy}
                            onChange={() => void toggleFolder(folder)}
                            className="accent-[hsl(var(--primary))]"
                            title="Pick everything under this folder"
                          />
                          <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => (setPrefix(folder), setFilter(""))}>
                            <span className="text-muted-foreground">▸</span>
                            <span className="truncate font-semibold">{folder.slice(prefix.length)}</span>
                          </button>
                          {folderBusy?.prefix === folder && <span className="font-mono text-[10.5px] text-muted-foreground">counting {folderBusy.count.toLocaleString()}…</span>}
                        </div>
                      ))}
                      {visibleFiles.map((entry) => {
                        const archived = isArchived(entry);
                        return (
                          <label key={entry.key} className={cn("flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5 text-xs", archived && "opacity-50")} title={archived ? `${entry.storageClass}: restore it in the bucket before it can be read` : entry.key}>
                            <input type="checkbox" checked={selected.has(entry.key)} disabled={archived} onChange={() => toggleFile(entry)} className="accent-[hsl(var(--primary))]" />
                            <span className="min-w-0 flex-1 truncate">{entry.key.slice(prefix.length)}</span>
                            {archived && <Tag tone="warn">{entry.storageClass}</Tag>}
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                              {formatBytes(entry.size)}
                              {entry.lastModified ? ` · ${formatShortDate(Date.parse(entry.lastModified))}` : ""}
                            </span>
                          </label>
                        );
                      })}
                      {shown.nextToken && (
                        <HubButton variant="outline" size="sm" className="mt-1 self-start" busy={loadingMore} disabled={loadingMore} onClick={() => void loadMore()}>
                          Load more
                        </HubButton>
                      )}
                    </div>
                  )}
                  {folderNote && <Callout tone="warn">{folderNote}</Callout>}
                </>
              )}
            </>
          ) : (
            <LoadingMessage>Loading saved buckets…</LoadingMessage>
          )}
        </div>

        {/* ── Right: the CORS rule when a bucket refuses, else what is picked ── */}
        <div className="flex min-w-0 flex-1 flex-col gap-[11px] overflow-y-auto rounded-xl border border-border bg-card/55 p-4">
          {corsFailure ? (
            <CorsHelpPanel target={corsTarget} bucket={corsBucket} prefix={startPrefix || form?.prefix} endpoint={form?.provider === "s3" ? form.endpoint : connection?.provider === "s3" ? connection.endpoint : undefined} account={corsAccount} />
          ) : !connection || !usable ? (
            <CenterMessage>Connect a bucket to browse it. Your key stays in this browser.</CenterMessage>
          ) : (
            <>
              <span className="font-display text-base font-semibold">{summary.count === 0 ? "Nothing picked yet" : `${summary.count.toLocaleString()} file${summary.count === 1 ? "" : "s"} · ${formatBytes(summary.bytes)}`}</span>
              {summary.count === 0 ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Tick files, or tick a folder to take everything under it. Folders keep their layout, so a COCO, YOLO or image-folder dataset is recognised the way it is when you drop it from disk.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {summary.formats.slice(0, 6).map((f) => (
                      <Tag key={f.extension}>
                        {f.extension} × {f.count.toLocaleString()}
                      </Tag>
                    ))}
                    {layout && (
                      <Tag tone="accent" title="Detected from the folder layout; the Structure step opens on it">
                        {layout.templateName} · {Math.round(layout.confidence * 100)}%
                      </Tag>
                    )}
                  </div>
                  {summary.count > 1 ? (
                    <>
                      <label className="flex flex-col gap-1">
                        <FieldLabel>dataset name</FieldLabel>
                        <input
                          id="cloud-dataset-name"
                          className={hubInputClass}
                          value={name}
                          onChange={(e) => {
                            setDatasetName(e.target.value);
                            setNameTouched(true);
                          }}
                        />
                      </label>
                      {summary.root && <span className="font-mono text-[11px] text-muted-foreground">paths start at {summary.root}</span>}
                    </>
                  ) : (
                    <span className="text-[11px] leading-snug text-muted-foreground">
                      {live ? "The dataset is named for the file." : "One file is imported as a file dropped from your computer would be, and named for itself."}
                      {!live && wantsParseStep({ objects: picked }) ? " You see its parse options (delimiter, header row, a preview) before it is imported." : ""}
                    </span>
                  )}
                </>
              )}
              {summary.archived > 0 && <Callout tone="warn">{summary.archived} picked file{summary.archived === 1 ? " is" : "s are"} in an archive storage class and will be left out until restored in the bucket.</Callout>}

              <div className="flex items-center gap-2.5">
                <FieldLabel>how</FieldLabel>
                <Segmented<"import" | "live">
                  size="sm"
                  value={live ? "live" : "import"}
                  onChange={setHow}
                  options={[
                    { value: "import", label: "Download" },
                    { value: "live", label: "Query in place", disabled: !inPlaceOk, title: inPlaceOk ? "Nothing is copied: queries read only the parts of the files they need" : "Only Parquet files can be queried in place" },
                  ]}
                />
              </div>
              <span className="text-[11px] leading-snug text-muted-foreground">
                {live
                  ? `Nothing is copied: each query reads only the parts of the ${summary.count === 1 ? "file" : "files"} it needs, so it needs the bucket and a connection${connection?.anonymous ? "" : " (and the key in this browser)"}. A folder of Hive partitions is read as one table.`
                  : `Copies ${formatBytes(summary.bytes)} into this browser, in parts, so a dropped connection resumes. Works offline afterwards. Downloading costs the bucket's owner transfer fees.`}
              </span>
              {needsSecret && (
                <Callout tone="warn">
                  This connection keeps its key so that it can only sign this page&apos;s own requests, and the data engine signs its own.{" "}
                  <button type="button" className="font-semibold underline" onClick={() => connection && void editKey(connection, true)}>
                    Enter the key again, allowing query in place
                  </button>
                </Callout>
              )}

              <div className="mt-auto flex flex-col gap-2">
                {tooBig && (
                  <Callout tone="warn">
                    {formatBytes(summary.bytes)} is close to or over the {formatBytes(freeBytes)} of browser storage left. Pick fewer files.
                  </Callout>
                )}
                {tooMany && <Callout tone="warn">That is more than {MAX_FILES.toLocaleString()} files. Pick a narrower folder.</Callout>}
                {importError && <Callout tone="danger">{importError}</Callout>}
                <HubButton
                  variant="gradient"
                  size="lg"
                  className="w-full shadow-[0_8px_24px_hsl(var(--primary)/0.35)]"
                  busy={importing}
                  disabled={importing || summary.count === 0 || tooMany || !name.trim() || needsSecret}
                  onClick={() => void startImport()}
                >
                  {summary.count === 0
                    ? "Pick files to download"
                    : live
                      ? `Link ${summary.count.toLocaleString()} file${summary.count === 1 ? "" : "s"} · nothing is copied →`
                      : `Download ${summary.count.toLocaleString()} file${summary.count === 1 ? "" : "s"} · ${formatBytes(summary.bytes)} →`}
                </HubButton>
                <span className="text-center text-[11px] text-muted-foreground">runs as a background job · the browser reads the bucket directly, nothing passes through DLWAY</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
