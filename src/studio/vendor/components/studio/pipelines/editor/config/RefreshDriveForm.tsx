"use client";

// Settings of "Refresh from cloud drive": which signed-in account (kept in this browser; the step keeps only its id) and which file. The file is chosen from those already imported, from
// Google's picker, or by browsing OneDrive or Dropbox, so nobody types an id.

import { useEffect, useId, useMemo, useState } from "react";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { DriveSignInAgain } from "@/components/studio/datahub/DriveSignInAgain";
import { listChildrenPage as listDropboxPage } from "@/lib/cloudDrive/dropbox/api";
import { dropboxToken } from "@/lib/cloudDrive/dropbox/auth";
import { googleToken } from "@/lib/cloudDrive/google/auth";
import { choiceFor, exportChoices, GOOGLE_SHEET } from "@/lib/cloudDrive/google/exportFormats";
import { openGooglePicker, prepareGooglePicker } from "@/lib/cloudDrive/google/picker";
import { googleProvider } from "@/lib/cloudDrive/google/provider";
import { listChildrenPage } from "@/lib/cloudDrive/microsoft/graph";
import { microsoftToken } from "@/lib/cloudDrive/microsoft/msal";
import { blockedReason, importName } from "@/lib/cloudDrive/selection";
import { DriveError, PROVIDER_NAME, type DriveItem, type DriveProviderId, type DriveReauth } from "@/lib/cloudDrive/types";
import { useDriveAccounts } from "@/lib/cloudDrive/useDriveAccounts";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { RefreshDriveAdapterConfig } from "@/lib/pipelines/adapters/refreshDriveAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

const FIELD = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";
const BUTTON = "rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50 disabled:opacity-50";

interface Place {
  id: string;
  driveId?: string;
  name: string;
  shared?: boolean;
}

export function RefreshDriveForm({ config, update }: { config: RefreshDriveAdapterConfig; update: (config: RefreshDriveAdapterConfig) => void }) {
  const id = useId();
  const provider = config.provider;
  const { accounts } = useDriveAccounts(provider);
  const chosen = accounts.find((a) => a.id === config.accountId);
  const versions = useDatasetStore((s) => s.versions);
  const datasets = useDatasetStore((s) => s.datasets);
  const [problem, setProblem] = useState<{ text: string; reauth?: DriveReauth } | null>(null);
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [path, setPath] = useState<Place[]>([]);
  const [listing, setListing] = useState<{ key: string; items: DriveItem[] } | null>(null);

  useEffect(() => {
    if (provider === "google") void prepareGooglePicker().catch(() => {});
  }, [provider]);

  /** Files this account already imported: for Google these are exactly the ones DLWAY may read. */
  const imported = useMemo(() => {
    const found = new Map<string, { id: string; driveId?: string; name: string; exportAs?: string; shared?: boolean; dataset: string }>();
    for (const dataset of Object.values(datasets)) {
      if (dataset.deletedAt) continue;
      const ref = versions[dataset.currentVersionId]?.driveRef;
      if (!ref || ref.provider !== provider || ref.accountId !== config.accountId) continue;
      for (const item of ref.items.slice(0, 200)) found.set(item.id, { id: item.id, driveId: item.driveId, name: item.name, exportAs: item.exportedAs, shared: item.shared, dataset: dataset.name });
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [datasets, versions, provider, config.accountId]);

  const choose = (item: { id: string; driveId?: string; name: string; exportAs?: string; shared?: boolean; mimeType?: string }) => {
    const exportAs = item.exportAs ?? exportChoices(item.mimeType)[0]?.mimeType;
    update({
      ...config,
      fileId: item.id,
      driveId: item.driveId,
      fileName: exportAs && item.mimeType ? importName({ name: item.name, mimeType: item.mimeType }, exportAs) : item.name,
      exportAs,
      shared: item.shared || undefined,
    });
    setProblem(null);
    setBrowsing(false);
  };

  const fail = (error: unknown) => setProblem({ text: error instanceof Error ? error.message : String(error), reauth: error instanceof DriveError ? error.reauth : undefined });

  const pickInGoogle = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const token = await googleToken(config.accountId);
      const docs = await openGooglePicker({ token });
      if (!docs?.length) return;
      const item = await googleProvider.describe(config.accountId, { id: docs[0].id });
      const reason = blockedReason(item);
      if (reason) setProblem({ text: reason });
      else choose(item);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const folder = path[path.length - 1] ?? null;
  const listingKey = `${config.accountId}|${folder?.id ?? "root"}`;
  useEffect(() => {
    if (!browsing || provider === "google" || !config.accountId) return;
    let cancelled = false;
    const page =
      provider === "dropbox"
        ? listDropboxPage(folder, { accountId: config.accountId, token: (force) => dropboxToken(config.accountId, { force }) })
        : listChildrenPage(folder, { accountId: config.accountId, token: () => microsoftToken(config.accountId, !!folder?.shared) });
    page
      .then((page) => !cancelled && setListing({ key: listingKey, items: page.items }))
      .catch((error) => !cancelled && fail(error));
    return () => {
      cancelled = true;
    };
    // `folder` is covered by listingKey
  }, [browsing, provider, config.accountId, listingKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const sheet = config.exportAs && choiceFor(GOOGLE_SHEET, config.exportAs) ? exportChoices(GOOGLE_SHEET) : null;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Follows one file in Google Drive, OneDrive or Dropbox. Each run looks at the file&rsquo;s revision; when it changed since the last successful run, the file is downloaded and published as the next version of a dataset. When it did not, nothing is downloaded.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-provider`} className={FIELD}>
          Drive
        </Label>
        <select
          id={`${id}-provider`}
          className={`${hubSelectClass} h-8 w-full text-xs`}
          value={provider}
          onChange={(e) => update({ ...config, provider: e.target.value as DriveProviderId, accountId: "", accountLabel: undefined, fileId: "", driveId: undefined, fileName: "", exportAs: undefined, shared: undefined })}
        >
          <option value="google">Google Drive</option>
          <option value="microsoft">OneDrive</option>
          <option value="dropbox">Dropbox</option>
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-account`} className={FIELD}>
          Account
        </Label>
        <select
          id={`${id}-account`}
          className={`${hubSelectClass} h-8 w-full text-xs`}
          value={config.accountId}
          onChange={(e) => {
            const account = accounts.find((a) => a.id === e.target.value);
            update({ ...config, accountId: e.target.value, accountLabel: account?.label, fileId: "", driveId: undefined, fileName: "", exportAs: undefined, shared: undefined });
            setPath([]);
          }}
        >
          <option value="">Choose an account…</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
        {!chosen && config.accountId && <p className="text-[11px] text-destructive">The account {config.accountLabel ?? ""} is not in this browser. Sign in in Data Hub (Add data → {PROVIDER_NAME[provider]}), then choose it here.</p>}
        {accounts.length === 0 && <p className="text-[10px] text-muted-foreground">No account yet: sign in in Data Hub (Add data → {PROVIDER_NAME[provider]}). This step keeps only which account it is.</p>}
      </div>

      {chosen && (
        <div className="space-y-1.5">
          <Label className={FIELD}>File</Label>
          <p className="text-xs">{config.fileName ? config.fileName : "No file chosen yet."}</p>
          {imported.length > 0 && (
            <select
              aria-label="A file you imported"
              className={`${hubSelectClass} h-8 w-full text-xs`}
              value=""
              onChange={(e) => {
                const item = imported.find((i) => i.id === e.target.value);
                if (item) choose(item);
              }}
            >
              <option value="">A file you imported…</option>
              {imported.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} ({i.dataset})
                </option>
              ))}
            </select>
          )}
          {provider === "google" ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void pickInGoogle()}>
              Choose in Google Drive…
            </button>
          ) : (
            <button type="button" className={BUTTON} onClick={() => setBrowsing((open) => !open)}>
              {browsing ? "Close browser" : `Browse ${PROVIDER_NAME[provider]}…`}
            </button>
          )}
          {browsing && provider !== "google" && (
            <div className="space-y-1 rounded-md border border-border p-2">
              <div className="flex flex-wrap gap-1 font-mono text-[10px] text-muted-foreground">
                <button type="button" className="hover:text-foreground" onClick={() => setPath([])}>
                  {provider === "dropbox" ? "Dropbox" : "My files"}
                </button>
                {path.map((p, i) => (
                  <button key={p.id} type="button" className="hover:text-foreground" onClick={() => setPath(path.slice(0, i + 1))}>
                    / {p.name}
                  </button>
                ))}
              </div>
              <div className="max-h-48 overflow-y-auto">
                {listing?.key !== listingKey ? (
                  <p className="text-[11px] text-muted-foreground">Listing…</p>
                ) : (
                  listing.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="block w-full truncate rounded px-1 py-0.5 text-left text-xs hover:bg-muted/50"
                      onClick={() => (item.folder ? setPath([...path, { id: item.id, driveId: item.driveId, name: item.name, shared: item.shared }]) : choose(item))}
                    >
                      {item.folder ? "▸ " : ""}
                      {item.name}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
          {problem && <p className="text-[11px] text-destructive">{problem.text}</p>}
          {problem?.reauth && <DriveSignInAgain reauth={problem.reauth} onSignedIn={() => setProblem(null)} />}
          {sheet && (
            <select aria-label="Sheet format" className={`${hubSelectClass} h-8 w-full text-xs`} value={config.exportAs} onChange={(e) => {
              const name = config.fileName.replace(/\.(xlsx|csv)$/i, "");
              update({ ...config, exportAs: e.target.value, fileName: importName({ name, mimeType: GOOGLE_SHEET }, e.target.value) });
            }}>
              {sheet.map((c) => (
                <option key={c.mimeType} value={c.mimeType}>
                  {c.label}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      <p className="text-[10px] leading-snug text-muted-foreground">
        One table file up to 100 MB. It runs in your browser with the sign-in kept here, so nothing is refreshed while Studio is closed. A Google sign-in lasts about an hour and a Microsoft one 24 hours, after which a run stops until you sign in again; a Dropbox one renews itself and is forgotten after 30 days without use.
      </p>

      <div className="space-y-2">
        <Label className={FIELD}>When the file has not changed</Label>
        <RadioGroup value={config.whenUnchanged ?? "skip"} onValueChange={(v) => update({ ...config, whenUnchanged: v === "pass" ? "pass" : undefined })}>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="skip" id={`${id}-skip`} />
            <Label htmlFor={`${id}-skip`} className="text-xs font-normal">
              Skip the steps after it
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="pass" id={`${id}-pass`} />
            <Label htmlFor={`${id}-pass`} className="text-xs font-normal">
              Hand on the version it delivered last time
            </Label>
          </div>
        </RadioGroup>
        <button type="button" className={BUTTON} onClick={() => update({ ...config, restartToken: (config.restartToken ?? 0) + 1 })}>
          Publish again on the next run, even if nothing changed
        </button>
        {(config.restartToken ?? 0) > 0 && <p className="text-[10px] text-muted-foreground">Requested, it takes effect on the next run.</p>}
      </div>

      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="<file name in the dataset>" />
    </>
  );
}
