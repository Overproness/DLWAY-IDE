"use client";

// Kaggle source step of the Add-data wizard — design artboard 7a ("paste a URL or search · license
// + files before committing"). Built on the app's real Kaggle routes: credential check/save,
// dataset search, per-dataset detail (files, description, version, licence) and the download.
// Kaggle's API returns no sample images, so the detail card shows what it does return: licence,
// usability, last update, downloads, votes, description and the real file list.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useAccountStore } from "@/lib/account-store";
import { downloadKaggleDataset } from "@/lib/kaggle/downloadDataset";
import { cn } from "@/lib/utils";
import { Callout, CenterMessage, FieldLabel, HubButton, LoadingMessage, Pill, SectionLabel, Spacer, Tag, hubInputClass } from "../ui/hub";
import { formatBytes, formatCompact } from "../ui/format";
import { ImportPaceControls, ImportProgressLine } from "../ui/ImportProgress";

interface KaggleCredentialPublic {
  username: string | null;
  hasCredential: boolean;
  lastTestStatus: "ok" | "failed" | null;
}

interface KaggleSummary {
  ref: string;
  ownerSlug: string;
  datasetSlug: string;
  title: string;
  subtitle: string | null;
  totalBytes: number;
  downloadCount: number;
  voteCount?: number;
  usabilityRating?: number | null;
  lastUpdated?: string | null;
  licenseName?: string | null;
}

interface KaggleDetail extends KaggleSummary {
  files: { name: string; totalBytes: number; description: string | null }[];
  filesTruncated?: boolean;
  description: string | null;
  currentVersionNumber: number | null;
}

export interface KaggleAttachResult {
  file: File;
  /** Clears the download's partial files from browser storage. Call it when the file has been imported; until then they are what a retry carries on from. */
  release?: () => Promise<void>;
  ref: { ownerSlug: string; datasetSlug: string; versionNumber?: number | null; upstreamLastUpdated?: string | null; licenseName?: string | null };
}

/** "https://www.kaggle.com/datasets/owner/slug/data", "kaggle.com/datasets/owner/slug", "owner/slug". */
function parseKaggleRef(input: string): { owner: string; slug: string } | null {
  const trimmed = input.trim().replace(/^https?:\/\//, "").replace(/^www\./, "");
  const match = trimmed.includes("kaggle.com") ? trimmed.match(/kaggle\.com\/datasets\/([\w-]+)\/([\w.-]+)/i) : trimmed.match(/^([\w-]+)\/([\w.-]+)$/);
  return match ? { owner: match[1], slug: match[2] } : null;
}

function formatUpdated(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.toLocaleDateString(undefined, { month: "short" })} '${String(date.getFullYear()).slice(2)}`;
}

export function KaggleSource({
  onAttach,
  onUsernameChange,
}: {
  onAttach: (result: KaggleAttachResult) => Promise<void>;
  onUsernameChange?: (username: string | null) => void;
}) {
  const getValidToken = useAccountStore((s) => s.getValidToken);

  const [credential, setCredential] = useState<KaggleCredentialPublic | null>(null);
  const [checkingCredential, setCheckingCredential] = useState(true);
  const [username, setUsername] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [savingCredential, setSavingCredential] = useState(false);
  const [credentialError, setCredentialError] = useState<string | null>(null);

  const [refInput, setRefInput] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<KaggleSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [usableOnly, setUsableOnly] = useState(false);
  const [selected, setSelected] = useState<KaggleSummary | null>(null);
  const [detail, setDetail] = useState<{ ref: string; data?: KaggleDetail; error?: string } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  // The download can be stopped: Cancel aborts the request and clears the parts kept so far.
  const abortRef = useRef<AbortController | null>(null);
  const [downloaded, setDownloaded] = useState<{ done: number; total?: number } | null>(null);

  const api = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const token = await getValidToken();
      if (!token) throw new Error("Sign in to use Kaggle.");
      const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init?.headers || {}) } });
      const body = (res.headers.get("content-type") || "").includes("application/json") ? await res.json() : null;
      if (!res.ok) throw new Error(body?.error || `Request failed with ${res.status}`);
      return body as T;
    },
    [getValidToken],
  );

  const refreshCredential = useCallback(async () => {
    setCheckingCredential(true);
    try {
      const data = await api<{ credential: KaggleCredentialPublic | null }>("/api/studio/kaggle/credential");
      setCredential(data.credential);
      onUsernameChange?.(data.credential?.hasCredential ? data.credential.username : null);
    } catch {
      setCredential(null);
      onUsernameChange?.(null);
    } finally {
      setCheckingCredential(false);
    }
  }, [api, onUsernameChange]);

  // Deferred a tick: refreshCredential's synchronous setCheckingCredential(true) shouldn't run in
  // the effect body itself (react-hooks/set-state-in-effect).
  useEffect(() => {
    const timer = setTimeout(() => void refreshCredential(), 0);
    return () => clearTimeout(timer);
  }, [refreshCredential]);

  const saveCredential = async () => {
    if (!apiKey.trim() || (!username.trim() && !apiKey.trim().startsWith("KGAT_"))) return;
    setSavingCredential(true);
    setCredentialError(null);
    try {
      await api("/api/studio/kaggle/credential", { method: "POST", body: JSON.stringify({ username: username.trim(), secret: apiKey.trim() }) });
      setApiKey("");
      const test = await api<{ ok: boolean; error?: string }>("/api/studio/kaggle/credential/test", { method: "POST" });
      if (!test.ok) setCredentialError(test.error || "Saved, but Kaggle rejected the credentials.");
      setApiKey("");
      await refreshCredential();
    } catch (err) {
      setCredentialError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCredential(false);
    }
  };

  const loadDetail = useCallback(
    async (owner: string, slug: string) => {
      const ref = `${owner}/${slug}`;
      setDetail({ ref });
      setAttachError(null);
      try {
        const data = await api<{ dataset: KaggleDetail }>(`/api/studio/kaggle/datasets/${encodeURIComponent(owner)}/${encodeURIComponent(slug)}`);
        setDetail({ ref, data: data.dataset });
        setSelected((cur) => cur ?? data.dataset);
      } catch (err) {
        setDetail({ ref, error: err instanceof Error ? err.message : String(err) });
      }
    },
    [api],
  );

  const fetchRef = () => {
    const parsed = parseKaggleRef(refInput);
    if (!parsed) {
      setDetail({ ref: refInput, error: "Paste a kaggle.com/datasets/… link or an owner/slug pair." });
      return;
    }
    setSelected(null);
    void loadDetail(parsed.owner, parsed.slug);
  };

  const search = async () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setSearchError(null);
    try {
      const data = await api<{ datasets: KaggleSummary[] }>(`/api/studio/kaggle/datasets/search?q=${encodeURIComponent(trimmed)}`);
      setResults(data.datasets);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const shownResults = useMemo(() => (results ?? []).filter((r) => !usableOnly || (r.usabilityRating ?? 0) >= 0.8), [results, usableOnly]);

  const attach = async () => {
    const data = detail?.data;
    if (!data) return;
    setAttaching(true);
    setAttachError(null);
    setDownloaded({ done: 0 });
    const controller = new AbortController();
    abortRef.current = controller;
    let lastShown = 0;
    try {
      // The wizard keeps `file` until the person has chosen what to do with it, so the download's partial files are not released here: the wizard releases them once the file is imported.
      const { file, release, versionNumber, upstreamLastUpdated, licenseName } = await downloadKaggleDataset(data.ownerSlug, data.datasetSlug, getValidToken, controller.signal, (done, total) => {
        // A redraw every fifth of a second is plenty, and keeps a fast connection from redrawing on every network read.
        const now = Date.now();
        if (now - lastShown < 200 && !(total && done >= total)) return;
        lastShown = now;
        setDownloaded({ done, total });
      });
      await onAttach({
        file,
        release,
        ref: {
          ownerSlug: data.ownerSlug,
          datasetSlug: data.datasetSlug,
          versionNumber: versionNumber ?? data.currentVersionNumber,
          upstreamLastUpdated,
          licenseName: licenseName ?? data.licenseName ?? null,
        },
      });
    } catch (err) {
      setAttachError(controller.signal.aborted ? "Cancelled. Nothing was imported." : err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setDownloaded(null);
      setAttaching(false);
    }
  };

  const header = (
    <div className="flex items-baseline gap-3">
      <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Attach from Kaggle</h2>
      <Spacer />
      <span className="text-[11.5px] text-muted-foreground">nothing is copied until you attach</span>
    </div>
  );

  if (checkingCredential) {
    return (
      <div className="flex min-h-[420px] flex-1 flex-col gap-3.5">
        {header}
        <LoadingMessage>Checking your Kaggle connection…</LoadingMessage>
      </div>
    );
  }

  if (!credential?.hasCredential) {
    return (
      <div className="flex flex-col gap-3.5">
        {header}
        <div className="flex max-w-[460px] flex-col gap-3 rounded-xl border border-border bg-card/55 p-5">
          <span className="text-[13px] font-semibold">Connect your Kaggle account</span>
          <span className="text-xs leading-relaxed text-muted-foreground">Create an API token in your Kaggle account settings. KGAT tokens need only the token; legacy API keys also need your username.</span>
          <label className="flex flex-col gap-1.5">
            <FieldLabel>username (legacy keys only)</FieldLabel>
            <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} className={hubInputClass} />
          </label>
          <label className="flex flex-col gap-1.5">
            <FieldLabel>api token or legacy key</FieldLabel>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveCredential()} className={hubInputClass} />
          </label>
          {credentialError && <Callout tone="danger">{credentialError}</Callout>}
          <HubButton variant="gradient" size="lg" busy={savingCredential} disabled={savingCredential || !apiKey.trim() || (!username.trim() && !apiKey.trim().startsWith("KGAT_"))} onClick={() => void saveCredential()}>
            Save &amp; verify
          </HubButton>
        </div>
      </div>
    );
  }

  const data = detail?.data;

  return (
    <div className="flex min-h-[560px] flex-1 flex-col gap-3.5">
      {header}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{credential.username ? `Connected as @${credential.username}` : "Connected with API token"}</span>
        <Spacer />
        <HubButton variant="text" size="xs" onClick={() => { setUsername(credential.username ?? ""); setCredential(null); setCredentialError(null); }}>Change connection</HubButton>
      </div>
      <div className="flex items-center gap-2.5 rounded-[10px] border border-border bg-card/55 px-3.5 py-[9px]">
        <span className="text-[13px] text-muted-foreground">⌗</span>
        <input
          value={refInput}
          onChange={(e) => setRefInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && fetchRef()}
          placeholder="paste kaggle.com/datasets/… URL or owner/slug"
          className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground"
        />
        <HubButton variant="outline" size="sm" disabled={!refInput.trim()} onClick={fetchRef}>
          Fetch
        </HubButton>
      </div>
      <div className="flex items-center gap-3">
        <span className="h-px flex-1 bg-border" />
        <span className="font-mono text-[10.5px] text-muted-foreground">or search</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      <div className="flex min-h-0 flex-1 gap-4">
        <div className="flex min-w-0 flex-[1.1] flex-col gap-[9px]">
          <label className="flex items-center gap-[9px] rounded-[9px] border border-border bg-foreground/[0.04] px-3 py-[7px]">
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void search()}
              placeholder="search Kaggle datasets, press ↵"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground"
            />
            {searching && <span className="font-mono text-[10.5px] text-muted-foreground">searching…</span>}
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <Pill size="sm" active={usableOnly} onClick={() => setUsableOnly((v) => !v)}>
              usability 8+{usableOnly && " ✕"}
            </Pill>
          </div>
          {searchError && <Callout tone="danger">{searchError}</Callout>}
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {results === null && <span className="px-1 text-xs text-muted-foreground">Search by topic, e.g. “street scenes segmentation”.</span>}
            {results !== null && shownResults.length === 0 && !searching && <span className="px-1 text-xs text-muted-foreground">No datasets match.</span>}
            {shownResults.map((r) => {
              const isSelected = detail?.ref === r.ref;
              return (
                <button
                  key={r.ref}
                  type="button"
                  onClick={() => {
                    setSelected(r);
                    void loadDetail(r.ownerSlug, r.datasetSlug);
                  }}
                  className={cn(
                    "flex flex-col gap-1 rounded-[10px] border px-[13px] py-[11px] text-left transition-colors",
                    isSelected ? "border-primary/50 bg-primary/[0.07]" : "border-border bg-foreground/[0.03] hover:border-primary/30",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold">{r.title}</span>
                    {isSelected && <span className="shrink-0 text-[10px] font-semibold text-primary">selected</span>}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    @{r.ownerSlug} · {formatBytes(r.totalBytes)}
                    {r.usabilityRating != null ? ` · usability ${(r.usabilityRating * 10).toFixed(1)}` : ""} · {formatCompact(r.downloadCount)} downloads
                  </span>
                </button>
              );
            })}
            {results !== null && shownResults.length > 0 && (
              <span className="px-1 font-mono text-[11px] text-muted-foreground">
                {shownResults.length} result{shownResults.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-[11px] rounded-xl border border-border bg-card/55 p-4">
          {!detail ? (
            <CenterMessage>Pick a dataset to see its files before attaching.</CenterMessage>
          ) : detail.error ? (
            <CenterMessage className="text-hub-danger">{detail.error}</CenterMessage>
          ) : !data ? (
            <LoadingMessage>Loading {selected?.title ?? detail.ref}…</LoadingMessage>
          ) : (
            <>
              <span className="font-display text-base font-semibold">{data.title}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span title={data.licenseName ? "Licence as listed on Kaggle" : "Kaggle lists no licence for this dataset. Check its page before reusing it."}>
                  <Tag tone={data.licenseName ? "accent" : "neutral"}>{data.licenseName ?? "Licence not listed"}</Tag>
                </span>
                {data.usabilityRating != null && <Tag tone={data.usabilityRating >= 0.8 ? "success" : "neutral"}>usability {(data.usabilityRating * 10).toFixed(1)}</Tag>}
                {formatUpdated(data.lastUpdated) && <Tag>updated {formatUpdated(data.lastUpdated)}</Tag>}
                <Tag>{formatCompact(data.downloadCount)} downloads</Tag>
                {data.voteCount != null && <Tag>▲ {formatCompact(data.voteCount)}</Tag>}
                {data.currentVersionNumber != null && <Tag tone="accent">version {data.currentVersionNumber}</Tag>}
              </div>
              {(data.subtitle || data.description) && <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">{data.subtitle || data.description}</p>}
              <SectionLabel>
                Files · {formatBytes(data.totalBytes)} · {data.files.length}
              </SectionLabel>
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto font-mono text-[11.5px] leading-[1.9]">
                {data.files.slice(0, 40).map((f) => (
                  <span key={f.name} className="truncate">
                    <span className="text-foreground/90">· {f.name}</span> <span className="text-muted-foreground">- {formatBytes(f.totalBytes)}</span>
                  </span>
                ))}
                {data.files.length > 40 && <span className="text-muted-foreground">+ {data.files.length - 40} more files</span>}
                {data.filesTruncated && <span className="font-sans text-xs text-muted-foreground">Showing the first 2,000 files. The full catalogue is on Kaggle.</span>}
                {data.files.length === 0 && <span className="font-sans text-xs text-muted-foreground">Kaggle didn&apos;t list files for this dataset.</span>}
              </div>
              <div className="mt-auto flex flex-col gap-2">
                {attachError && <Callout tone="danger">{attachError}</Callout>}
                <HubButton variant="gradient" size="lg" className="w-full shadow-[0_8px_24px_hsl(var(--primary)/0.35)]" busy={attaching} disabled={attaching} onClick={() => void attach()}>
                  {attaching ? "Downloading from Kaggle…" : "Attach dataset →"}
                </HubButton>
                {attaching && downloaded && (
                  <div className="flex items-start gap-3">
                    <ImportProgressLine className="min-w-0 flex-1" bytes={{ done: downloaded.done, total: downloaded.total ?? (data.totalBytes || undefined) }} />
                    <HubButton variant="outline" size="sm" onClick={() => abortRef.current?.abort()}>
                      Cancel
                    </HubButton>
                  </div>
                )}
                <ImportPaceControls compact />
                <span className="text-center text-[11px] text-muted-foreground">downloads through the Kaggle API into this project · the library can check it for newer Kaggle versions later</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
