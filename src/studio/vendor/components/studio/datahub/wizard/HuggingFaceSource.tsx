"use client";

// Hugging Face source step of the Add-data wizard, laid out like the Kaggle step (artboard 7a):
// paste or search on the left, the dataset's licence, access and splits on the right.
//
// Everything talks to the Hub from the browser (lib/huggingface/hubClient.ts). The token is kept
// on this device (remembered by default, or for the session only) and sent only to huggingface.co.
// Two ways in: download the Parquet files into this browser, or query them in place over HTTP.

import { useDataSaver } from "@/hooks/use-data-saver";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  getDataset,
  listParquet,
  parseRepoInput,
  searchDatasets,
  whoami,
  type HfDatasetDetail,
  type HfDatasetSummary,
  type HfParquetListing,
} from "@/lib/huggingface/hubClient";
import { clearHfToken, getHfToken, isHfTokenRemembered, setHfToken } from "@/lib/huggingface/token";
import { hfSignInAvailable, signInWithHuggingFace } from "@/lib/huggingface/oauth";
import { useHfConnection } from "@/lib/huggingface/useHfConnection";
import type { HfImportJobInput } from "@/lib/huggingface/importJob";
import { Callout, CenterMessage, FieldLabel, HubButton, LoadingMessage, SectionLabel, Segmented, Spacer, Tag, hubInputClass, hubSelectClass } from "../ui/hub";
import { formatBytes, formatCompact, formatShortDate } from "../ui/format";

type DetailState = { repo: string; data?: HfDatasetDetail; listing?: HfParquetListing; error?: string };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function HuggingFaceSource({ onImport, onUserChange, initialRepo }: { onImport: (input: HfImportJobInput) => Promise<void>; onUserChange?: (name: string | null) => void; /** A dataset to open at once (Research's "Get this dataset"). */ initialRepo?: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<string | null>(null);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState("");
  const [remember, setRemember] = useState(true);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const connection = useHfConnection();
  const dataSaverActive = useDataSaver().active;
  const signedIn = connection?.state === "signed-in";

  const [refInput, setRefInput] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<HfDatasetSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [detail, setDetail] = useState<DetailState | null>(null);
  const [config, setConfig] = useState<string>("");
  const [selectedSplits, setSelectedSplits] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"import" | "live">("import");
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  // Restore a remembered token and who it belongs to.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await getHfToken();
      if (cancelled || !stored) return;
      setToken(stored);
      setRemember(await isHfTokenRemembered());
      try {
        const me = await whoami(stored);
        if (!cancelled) setUser(me.name);
      } catch {
        if (!cancelled) setTokenError("The saved token no longer works. Paste a new one.");
      }
    })();
    void navigator.storage?.estimate?.().then((e) => !cancelled && e.quota !== undefined && setFreeBytes(e.quota - (e.usage ?? 0)));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => onUserChange?.(user), [user, onUserChange]);

  // A sign-in finished in the popup (or ended, or was made in another tab): the screen follows it.
  useEffect(() => {
    if (!connection) return;
    let cancelled = false;
    void getHfToken().then((stored) => {
      if (cancelled) return;
      setToken(stored);
      if (!stored) setUser(null);
      else if (connection.state === "signed-in" && connection.account?.name) setUser(connection.account.name);
    });
    return () => {
      cancelled = true;
    };
  }, [connection]);

  const signIn = async () => {
    setTokenBusy(true);
    setTokenError(null);
    try {
      const outcome = await signInWithHuggingFace();
      if (outcome.kind === "failed") setTokenError(outcome.error);
    } finally {
      setTokenBusy(false);
    }
  };

  const saveToken = async () => {
    setTokenBusy(true);
    setTokenError(null);
    try {
      const me = await whoami(tokenDraft.trim());
      await setHfToken(tokenDraft, remember);
      setToken(tokenDraft.trim());
      setUser(me.name);
      setTokenDraft("");
      setTokenOpen(false);
    } catch (err) {
      setTokenError(errorMessage(err));
    } finally {
      setTokenBusy(false);
    }
  };

  const forgetToken = async () => {
    await clearHfToken();
    setToken(null);
    setUser(null);
  };

  const loadDetail = useCallback(
    async (repo: string) => {
      setDetail({ repo });
      setImportError(null);
      try {
        const data = await getDataset(repo, { token });
        setDetail({ repo, data });
        const listing = await listParquet(repo, { token, revision: data.sha });
        setDetail({ repo, data, listing });
        const first = listing.configs[0];
        setConfig(first?.config ?? "");
        const splits = first?.splits.map((s) => s.split) ?? [];
        // With Data saver on, a dataset opens sample-first: its first split only, read in place, so nothing large is copied until the person asks for it.
        setSelectedSplits(new Set(dataSaverActive ? splits.slice(0, 1) : splits));
        if (dataSaverActive) setMode("live");
      } catch (err) {
        setDetail((prev) => ({ ...(prev?.repo === repo ? prev : { repo }), error: errorMessage(err) }));
      }
    },
    [token, dataSaverActive],
  );

  // A dataset asked for by name is opened once the saved token (if any) has been read.
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!initialRepo || asked.current === initialRepo) return;
    asked.current = initialRepo;
    queueMicrotask(() => void loadDetail(initialRepo));
  }, [initialRepo, loadDetail]);

  const fetchRef = () => {
    const repo = parseRepoInput(refInput);
    if (!repo) {
      setDetail({ repo: refInput.trim(), error: "Paste a huggingface.co/datasets/… link or owner/name." });
      return;
    }
    void loadDetail(repo);
  };

  const search = async () => {
    if (!query.trim()) return;
    setSearching(true);
    setSearchError(null);
    try {
      setResults(await searchDatasets(query, { token }));
    } catch (err) {
      setSearchError(errorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const data = detail?.data;
  const listing = detail?.listing;
  const configInfo = listing?.configs.find((c) => c.config === config);
  const chosen = useMemo(() => configInfo?.splits.filter((s) => selectedSplits.has(s.split)) ?? [], [configInfo, selectedSplits]);
  const chosenBytes = chosen.reduce((s, x) => s + x.bytes, 0);
  const chosenFiles = chosen.flatMap((s) => s.files);
  const needsToken = !!data && (data.private || data.gated);
  const tooBig = mode === "import" && freeBytes !== null && chosenBytes > freeBytes * 0.8;

  const startImport = async () => {
    if (!data || !listing || chosenFiles.length === 0) return;
    setImporting(true);
    setImportError(null);
    try {
      const rowsBySplit: Record<string, number> = {};
      for (const s of chosen) if (s.rows != null) rowsBySplit[s.split] = s.rows;
      await onImport({
        hfImport: true,
        mode,
        repo: data.repo,
        revision: data.sha ?? "main",
        config,
        datasetName: config && config !== "default" ? `${data.repo.split("/")[1]} · ${config}` : data.repo.split("/")[1],
        files: chosenFiles,
        rowsBySplit,
        licenseName: data.licenseName,
        gated: data.gated,
        private: data.private,
      });
    } catch (err) {
      setImportError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="flex min-h-[560px] flex-1 flex-col gap-3.5">
      <div className="flex items-baseline gap-3">
        <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Add from Hugging Face</h2>
        <Spacer />
        <button type="button" onClick={() => setTokenOpen((v) => !v)} className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground hover:text-foreground">
          <span className={cn("h-1.5 w-1.5 rounded-full", user ? "bg-hub-success" : "bg-muted-foreground/50")} />
          {user ? (
            <>
              {signedIn ? "signed in as" : "token for"} <span className="font-semibold text-foreground/90">@{user}</span>
            </>
          ) : (
            "no token · public datasets only"
          )}
        </button>
      </div>

      {(tokenOpen || (needsToken && !token)) && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-card/55 p-4">
          <span className="text-[13px] font-semibold">{needsToken && !token ? `${data?.repo} needs a Hugging Face sign-in or token` : "Hugging Face sign-in or token"}</span>
          {hfSignInAvailable() && !signedIn && (
            <div className="flex flex-wrap items-center gap-2.5">
              <HubButton variant="gradient" busy={tokenBusy} disabled={tokenBusy} onClick={() => void signIn()} className="px-4">
                Sign in with Hugging Face
              </HubButton>
              <span className="text-xs text-muted-foreground">Lasts a few hours. Or paste a token below, which lasts until you remove it.</span>
            </div>
          )}
          <span className="text-xs leading-relaxed text-muted-foreground">
            Create a read token at huggingface.co → Settings → Access Tokens. It stays in this browser and is sent only to huggingface.co, never to the DLWAY server.
          </span>
          <div className="flex gap-2">
            <input
              id="hf-token"
              type="password"
              autoComplete="off"
              aria-label="Hugging Face token"
              placeholder="hf_…"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && tokenDraft.trim() && void saveToken()}
              className={hubInputClass}
            />
            <HubButton variant="gradient" busy={tokenBusy} disabled={tokenBusy || !tokenDraft.trim()} onClick={() => void saveToken()} className="px-4">
              Check &amp; save
            </HubButton>
          </div>
          <div className="flex items-center gap-3">
            <label htmlFor="hf-token-remember" className="flex items-center gap-2 text-xs">
              <input id="hf-token-remember" type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[hsl(var(--primary))]" />
              Remember on this device
            </label>
            <span className="text-[11px] text-muted-foreground">{remember ? "kept in this browser's storage" : "forgotten when you close DLWAY"}</span>
            <Spacer />
            {token && (
              <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => void forgetToken()}>
                {signedIn ? "Sign out" : "Remove token"}
              </HubButton>
            )}
          </div>
          {tokenError && <Callout tone="danger">{tokenError}</Callout>}
        </div>
      )}

      <div className="flex items-center gap-2.5 rounded-[10px] border border-border bg-card/55 px-3.5 py-[9px]">
        <span className="text-[13px] text-muted-foreground">⌗</span>
        <input
          id="hf-repo-ref"
          aria-label="Dataset link or owner/name"
          value={refInput}
          onChange={(e) => setRefInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && fetchRef()}
          placeholder="paste huggingface.co/datasets/… or owner/name"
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
              id="hf-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void search()}
              placeholder="search Hugging Face datasets, press ↵"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground"
            />
            {searching && <span className="font-mono text-[10.5px] text-muted-foreground">searching…</span>}
          </label>
          {searchError && <Callout tone="danger">{searchError}</Callout>}
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {results === null && <span className="px-1 text-xs text-muted-foreground">Search by name or topic, e.g. “imdb” or “sentiment”.</span>}
            {results !== null && results.length === 0 && !searching && <span className="px-1 text-xs text-muted-foreground">No datasets match.</span>}
            {results?.map((r) => {
              const isSelected = detail?.repo === r.repo;
              return (
                <button
                  key={r.repo}
                  type="button"
                  onClick={() => void loadDetail(r.repo)}
                  className={cn(
                    "flex flex-col gap-1 rounded-[10px] border px-[13px] py-[11px] text-left transition-colors",
                    isSelected ? "border-primary/50 bg-primary/[0.07]" : "border-border bg-foreground/[0.03] hover:border-primary/30",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold">{r.repo}</span>
                    {(r.private || r.gated) && <span className="shrink-0 text-[10px] font-semibold text-hub-warn">{r.private ? "private" : "gated"}</span>}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {formatCompact(r.downloads)} downloads · {formatCompact(r.likes)} likes
                    {r.licenseName ? ` · ${r.licenseName}` : ""}
                    {r.lastModified ? ` · ${formatShortDate(Date.parse(r.lastModified))}` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-[11px] rounded-xl border border-border bg-card/55 p-4">
          {!detail ? (
            <CenterMessage>Pick a dataset to see its splits before adding it.</CenterMessage>
          ) : detail.error ? (
            <CenterMessage className="text-hub-danger">{detail.error}</CenterMessage>
          ) : !data ? (
            <LoadingMessage>Loading {detail.repo}…</LoadingMessage>
          ) : (
            <>
              <span className="font-display text-base font-semibold">{data.prettyName ?? data.repo}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Tag tone={data.licenseName ? "accent" : "neutral"} title={data.licenseName ? "Licence from the dataset card" : "The dataset card names no licence. Check before reusing it."}>
                  {data.licenseName ?? "Licence not listed"}
                </Tag>
                {data.private && <Tag tone="warn">private</Tag>}
                {data.gated && <Tag tone="warn">gated</Tag>}
                <Tag>{formatCompact(data.downloads)} downloads</Tag>
                {data.lastModified && <Tag>updated {formatShortDate(Date.parse(data.lastModified))}</Tag>}
                {data.sha && <Tag title={data.sha}>@{data.sha.slice(0, 7)}</Tag>}
              </div>
              {data.description && <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">{data.description}</p>}

              {!listing ? (
                <LoadingMessage>Listing Parquet files…</LoadingMessage>
              ) : listing.configs.length === 0 ? (
                <Callout tone="warn">This dataset has no Parquet files DLWAY can read, and the Hub hasn&apos;t converted it. Try another dataset.</Callout>
              ) : (
                <>
                  {listing.configs.length > 1 && (
                    <label className="flex items-center gap-2">
                      <FieldLabel>subset</FieldLabel>
                      <select
                        id="hf-config"
                        className={cn(hubSelectClass, "min-w-0 flex-1 py-1 text-xs")}
                        value={config}
                        onChange={(e) => {
                          setConfig(e.target.value);
                          const splits = listing.configs.find((c) => c.config === e.target.value)?.splits.map((s) => s.split) ?? [];
                          setSelectedSplits(new Set(dataSaverActive ? splits.slice(0, 1) : splits));
                        }}
                      >
                        {listing.configs.map((c) => (
                          <option key={c.config} value={c.config}>
                            {c.config}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <SectionLabel right={listing.source === "converted" ? "Hub Parquet conversion" : "Parquet files in the repo"}>Splits</SectionLabel>
                  <div className="flex flex-col gap-1">
                    {configInfo?.splits.map((s) => (
                      <label key={s.split} htmlFor={`hf-split-${s.split}`} className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                        <input
                          id={`hf-split-${s.split}`}
                          type="checkbox"
                          checked={selectedSplits.has(s.split)}
                          onChange={(e) =>
                            setSelectedSplits((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(s.split);
                              else next.delete(s.split);
                              return next;
                            })
                          }
                          className="accent-[hsl(var(--primary))]"
                        />
                        <span className="font-semibold">{s.split}</span>
                        <Spacer />
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {s.rows != null ? `${formatCompact(s.rows)} rows · ` : ""}
                          {formatBytes(s.bytes)} · {s.files.length} file{s.files.length === 1 ? "" : "s"}
                        </span>
                      </label>
                    ))}
                  </div>
                  {listing.partial && <Callout tone="warn">The Hub converted only part of this dataset to Parquet, so the rows available are a subset.</Callout>}
                  {dataSaverActive && <Callout tone="accent">Data saver is on, so only the first split is ticked and it is read in place instead of copied. Tick more splits, or choose Download, when you want them here.</Callout>}

                  <div className="flex items-center gap-2.5">
                    <FieldLabel>how</FieldLabel>
                    <Segmented
                      size="sm"
                      value={mode}
                      onChange={setMode}
                      options={[
                        { value: "import", label: "Download" },
                        { value: "live", label: "Query in place" },
                      ]}
                    />
                  </div>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {mode === "import"
                      ? `Copies ${formatBytes(chosenBytes)} into this browser. Works offline afterwards.`
                      : needsToken
                        ? "Nothing is copied. Each session your token signs short-lived links to the files, and DuckDB reads only the parts a query needs."
                        : "Nothing is copied. DuckDB reads only the parts of the Parquet files each query needs, so it needs a connection."}
                  </span>
                </>
              )}

              <div className="mt-auto flex flex-col gap-2">
                {needsToken && !token && <Callout tone="warn">Add a token with access to {data.repo} above to continue.</Callout>}
                {tooBig && (
                  <Callout tone="warn">
                    {formatBytes(chosenBytes)} is close to or over the {formatBytes(freeBytes)} of browser storage left. Query in place instead, or pick fewer splits.
                  </Callout>
                )}
                {importError && <Callout tone="danger">{importError}</Callout>}
                <HubButton
                  variant="gradient"
                  size="lg"
                  className="w-full shadow-[0_8px_24px_hsl(var(--primary)/0.35)]"
                  busy={importing}
                  disabled={importing || chosenFiles.length === 0 || (needsToken && !token)}
                  onClick={() => void startImport()}
                >
                  {mode === "import" ? `Download ${chosen.length} split${chosen.length === 1 ? "" : "s"} · ${formatBytes(chosenBytes)} →` : `Link ${chosen.length} split${chosen.length === 1 ? "" : "s"} →`}
                </HubButton>
                <span className="text-center text-[11px] text-muted-foreground">runs as a background job · pinned to commit {data.sha?.slice(0, 7) ?? "main"} so later changes on the Hub don&apos;t alter it</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
