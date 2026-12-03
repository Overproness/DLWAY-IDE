"use client";

// OneDrive step of the Add-data wizard, laid out like the cloud bucket step: browse your files (or paste a share link) on the left, what you picked on the right. Everything goes from this
// browser to Microsoft. Tick a folder to take everything under it, keeping its layout.

import { useCallback, useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { driveAvailability } from "@/lib/cloudDrive/config";
import { parseDriveLink } from "@/lib/cloudDrive/links";
import { getSharedItem, listChildrenPage, listRecursive, searchPage, type GraphRequestOptions } from "@/lib/cloudDrive/microsoft/graph";
import { disconnectMicrosoft, microsoftToken, prepareMicrosoftSignIn, signInMicrosoft } from "@/lib/cloudDrive/microsoft/msal";
import { suggestDriveName, summarizeDrive, toImportInputs, toPicked, type PickedItem } from "@/lib/cloudDrive/selection";
import { DriveError, type DriveAccount, type DriveItem } from "@/lib/cloudDrive/types";
import { useDriveAccounts } from "@/lib/cloudDrive/useDriveAccounts";
import type { DriveRef } from "@/lib/dataHub/model/types";
import { Callout, HubButton, Hint, LoadingMessage, Segmented, Spacer, Tag, hubInputClass } from "../ui/hub";
import { formatBytes, formatShortDate } from "../ui/format";
import { DriveAccountBar } from "./DriveAccountBar";
import { DriveSelectionPanel } from "./DriveSelectionPanel";
import type { DriveSourceProps } from "./GoogleDriveSource";
import { useDriveSelection } from "./useDriveSelection";

type Folder = { id: string; driveId?: string; name: string; shared?: boolean };
type PickedFolder = NonNullable<DriveRef["folders"]>[number] & { itemIds: string[] };

interface Listing {
  key: string;
  items: DriveItem[];
  next: string | null;
  error: DriveError | null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const asDriveError = (error: unknown) => (error instanceof DriveError ? error : new DriveError("other", message(error)));

export function OneDriveSource({ initialLink, onAccountChange, onImport }: DriveSourceProps) {
  const availability = driveAvailability("microsoft");
  const { accounts, loaded } = useDriveAccounts("microsoft");
  const [activeId, setActiveId] = useState("");
  const account = accounts.find((a) => a.id === activeId) ?? accounts[0];
  const [remember, setRemember] = useState(true);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<"signin" | "folder" | "link" | "disconnect" | null>(null);
  const [error, setError] = useState<DriveError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [addingAccount, setAddingAccount] = useState(false);
  const [tab, setTab] = useState<"files" | "link">(initialLink ? "link" : "files");
  const [link, setLink] = useState(initialLink ?? "");
  const [path, setPath] = useState<Folder[]>([]);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  /** Bumped to list the same folder again (after signing in). */
  const [refresh, setRefresh] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [folderBusy, setFolderBusy] = useState<string | null>(null);
  const [pickedFolders, setPickedFolders] = useState<PickedFolder[]>([]);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const selection = useDriveSelection(pickedFolders.length > 0);
  const request = useRef(0);

  // MSAL is loaded before the first click, so that click can open its window.
  useEffect(() => {
    if (!availability.ok) return;
    let cancelled = false;
    prepareMicrosoftSignIn(account?.remember ?? remember)
      .then(() => !cancelled && setReady(true))
      .catch((e) => !cancelled && setError(asDriveError(e)));
    return () => {
      cancelled = true;
    };
  }, [availability.ok, account?.remember, remember]);

  useEffect(() => onAccountChange?.(account?.label ?? null), [account?.label, onAccountChange]);

  const accountId = account?.id;
  const graph = useCallback(
    (shared?: boolean): GraphRequestOptions => ({ accountId: accountId!, token: () => microsoftToken(accountId!, !!shared) }),
    [accountId],
  );

  const folder = path[path.length - 1] ?? null;
  const listingKey = accountId ? `${accountId}|${searching ? `q:${searching}` : (folder?.id ?? "root")}` : "";

  useEffect(() => {
    if (!accountId || tab !== "files") return;
    const mine = ++request.current;
    const run = searching ? searchPage(searching, graph()) : listChildrenPage(folder, graph(folder?.shared));
    run
      .then((page) => mine === request.current && setListing({ key: listingKey, items: page.items, next: page.next, error: null }))
      .catch((e) => mine === request.current && setListing({ key: listingKey, items: [], next: null, error: asDriveError(e) }));
    // `folder` and `searching` are covered by listingKey
  }, [accountId, tab, listingKey, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = listing?.key === listingKey ? listing : null;

  const loadMore = async () => {
    if (!shown?.next) return;
    setLoadingMore(true);
    try {
      const page = await listChildrenPage(folder, graph(folder?.shared), shown.next);
      setListing({ ...shown, items: [...shown.items, ...page.items], next: page.next });
    } catch (e) {
      setError(asDriveError(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const resetPicks = () => {
    selection.reset();
    setPickedFolders([]);
  };

  const signIn = (options: { again?: DriveAccount; shared?: boolean } = {}) => {
    setBusy("signin");
    setError(null);
    setNote(null);
    // asked for straight from the click
    signInMicrosoft({ remember: options.again?.remember ?? remember, loginHint: options.again?.label, expectAccountId: options.again?.id, shared: options.shared })
      .then((signed) => {
        if (account && signed.id !== account.id) {
          resetPicks();
          setPath([]);
        }
        setActiveId(signed.id);
        setAddingAccount(false);
        setListing(null);
        setRefresh((n) => n + 1);
      })
      .catch((e) => setError(asDriveError(e)))
      .finally(() => setBusy(null));
  };

  const toggleFile = (item: DriveItem) => {
    if (selection.picked.some((p) => p.id === item.id)) selection.remove(item.id);
    else selection.add([toPicked(item)]);
  };

  const addFolder = async (item: DriveItem) => {
    setFolderBusy(item.id);
    setNote(null);
    try {
      const files = await listRecursive({ id: item.id, driveId: item.driveId, shared: item.shared }, graph(item.shared));
      if (files.length === 0) {
        setNote(`There are no files in ${item.name}.`);
        return;
      }
      const picked: PickedItem[] = files.map((file) => toPicked(file, item.name));
      selection.add(picked);
      setPickedFolders((previous) => [...previous.filter((f) => f.id !== item.id), { id: item.id, driveId: item.driveId, path: `${item.name}/`, ...(item.shared ? { shared: true } : {}), itemIds: picked.map((p) => p.id) }]);
    } catch (e) {
      setError(asDriveError(e));
    } finally {
      setFolderBusy(null);
    }
  };

  const toggleFolder = (item: DriveItem) => {
    const already = pickedFolders.find((f) => f.id === item.id);
    if (!already) return void addFolder(item);
    selection.remove(already.itemIds);
    setPickedFolders((previous) => previous.filter((f) => f.id !== item.id));
  };

  const openLink = async () => {
    const parsed = parseDriveLink(link);
    setError(null);
    setNote(null);
    if (!parsed) return setNote("That doesn't look like a OneDrive share link.");
    if (parsed.provider !== "microsoft") return setNote("That is a Google Drive link: open it from the Google Drive source.");
    if (parsed.kind === "unsupported") return setNote(parsed.reason);
    if (!account) return;
    setBusy("link");
    try {
      const item = await getSharedItem(parsed.url, graph(true));
      if (item.folder) await addFolder(item);
      else selection.add([toPicked(item)]);
    } catch (e) {
      setError(asDriveError(e));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    if (!account) return;
    setBusy("disconnect");
    try {
      await disconnectMicrosoft(account.id);
      resetPicks();
      setPath([]);
      setActiveId("");
      setNote("Forgotten here. Microsoft lets only you take the permission back: account.live.com/consent/Manage for a personal account, myapps.microsoft.com for work or school.");
    } catch (e) {
      setError(asDriveError(e));
    } finally {
      setBusy(null);
    }
  };

  const importNow = async () => {
    if (!account) return;
    setImporting(true);
    setImportError(null);
    try {
      // a folder some of whose files were taken out again is no longer taken whole
      const present = new Set(selection.picked.map((p) => p.id));
      const folders = pickedFolders.filter((f) => f.itemIds.every((id) => present.has(id))).map((f) => ({ id: f.id, path: f.path, ...(f.driveId ? { driveId: f.driveId } : {}), ...(f.shared ? { shared: true } : {}) }));
      const name = selection.datasetName.trim() || suggestDriveName(summarizeDrive(selection.picked).items, "OneDrive");
      await onImport(toImportInputs(selection.picked, { provider: "microsoft", account, layout: selection.layout, datasetName: name, folders }));
      resetPicks();
    } catch (e) {
      if (e instanceof DriveError && (e.kind === "auth" || e.kind === "consent")) setError(e);
      else setImportError(message(e));
    } finally {
      setImporting(false);
    }
  };

  const failure = error ?? shown?.error ?? null;
  const signingIn = !account || addingAccount;
  const pickedIds = new Set(selection.picked.map((p) => p.id));

  return (
    <div className="flex min-h-[560px] flex-1 flex-col gap-3.5">
      <div className="flex items-baseline gap-3">
        <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Add from OneDrive</h2>
        <Spacer />
        <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
          <span className={cn("h-1.5 w-1.5 rounded-full", account ? "bg-hub-success" : "bg-muted-foreground/50")} />
          {account ? <span className="font-semibold text-foreground/90">{account.label}</span> : "not signed in"}
        </span>
      </div>

      {!availability.ok ? (
        <Callout tone="warn">{availability.reason}</Callout>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
          <div className="flex min-w-0 flex-[1.15] flex-col gap-2.5">
            {!loaded ? (
              <LoadingMessage>Looking for accounts…</LoadingMessage>
            ) : signingIn ? (
              <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-card/55 p-4">
                <div className="flex items-center gap-2.5">
                  <span className="text-[13px] font-semibold">Sign in with Microsoft</span>
                  <Spacer />
                  {account && (
                    <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setAddingAccount(false)}>
                      Cancel
                    </HubButton>
                  )}
                </div>
                <span className="text-[11.5px] leading-snug text-muted-foreground">
                  Personal, work and school accounts. DLWAY asks to read your files, nothing more, and your files go from Microsoft to this browser and nowhere else. A sign-in renews itself for 24 hours. A work account may need your administrator to approve DLWAY.
                </span>
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[hsl(var(--primary))]" />
                  Remember on this device
                  <span className="text-[11px] text-muted-foreground">{remember ? "until the browser closes, up to 24 hours" : "forgotten when this tab closes"}</span>
                </label>
                <HubButton variant="gradient" className="self-start px-4" busy={busy === "signin"} disabled={!ready || busy !== null} onClick={() => signIn()}>
                  {ready ? "Sign in with Microsoft" : "Loading Microsoft's sign-in…"}
                </HubButton>
              </div>
            ) : (
              <>
                <DriveAccountBar
                  accounts={accounts}
                  activeId={account.id}
                  onSelect={(id) => {
                    resetPicks();
                    setPath([]);
                    setActiveId(id);
                    setError(null);
                    setNote(null);
                  }}
                  onAdd={() => setAddingAccount(true)}
                  actions={
                    <HubButton variant="text" size="xs" className="text-muted-foreground" disabled={busy !== null} onClick={() => void disconnect()}>
                      Disconnect
                    </HubButton>
                  }
                />
                <Segmented<"files" | "link">
                  size="sm"
                  value={tab}
                  onChange={setTab}
                  options={[
                    { value: "files", label: "My files" },
                    { value: "link", label: "Paste a link" },
                  ]}
                />
                {tab === "link" ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        aria-label="OneDrive share link"
                        className={cn(hubInputClass, "min-w-0 flex-1")}
                        value={link}
                        onChange={(e) => {
                          setLink(e.target.value);
                          setNote(null);
                        }}
                        onKeyDown={(e) => e.key === "Enter" && void openLink()}
                        placeholder="https://1drv.ms/… or a share link from OneDrive for work"
                      />
                      <HubButton variant="outline" size="sm" busy={busy === "link"} disabled={!link.trim() || busy !== null} onClick={() => void openLink()}>
                        Open
                      </HubButton>
                    </div>
                    <span className="text-[11px] leading-snug text-muted-foreground">
                      This is how files others shared with you are opened (Microsoft no longer lists them). The first time, Microsoft asks you to let DLWAY read files shared with you. A shortcut you added to My files works too.
                    </span>
                  </div>
                ) : (
                  <>
                    <form
                      className="flex items-center gap-[9px] rounded-[9px] border border-border bg-foreground/[0.04] px-3 py-[7px]"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setSearching(query.trim());
                      }}
                    >
                      <Search className="h-3.5 w-3.5 text-muted-foreground" />
                      <input aria-label="Search your files" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="search your files, press Enter" className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground" />
                      {searching && (
                        <HubButton
                          variant="text"
                          size="xs"
                          onClick={() => {
                            setSearching("");
                            setQuery("");
                          }}
                        >
                          Clear
                        </HubButton>
                      )}
                    </form>
                    <div className="flex flex-wrap items-center gap-1 font-mono text-[11px] text-muted-foreground">
                      <button
                        type="button"
                        className="hover:text-foreground"
                        onClick={() => {
                          setPath([]);
                          setSearching("");
                        }}
                      >
                        My files
                      </button>
                      {!searching &&
                        path.map((part, i) => (
                          <span key={part.id} className="flex items-center gap-1">
                            <span>/</span>
                            <button type="button" className="hover:text-foreground" onClick={() => setPath(path.slice(0, i + 1))}>
                              {part.name}
                            </button>
                          </span>
                        ))}
                      {searching && <span>/ results for “{searching}”</span>}
                    </div>
                    {!shown ? (
                      <LoadingMessage>Listing…</LoadingMessage>
                    ) : (
                      <div className="flex max-h-[360px] min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
                        {shown.items.length === 0 && !shown.error && <span className="px-1 text-xs text-muted-foreground">{searching ? "Nothing matches." : "This folder is empty."}</span>}
                        {shown.items.map((item) =>
                          item.folder ? (
                            <div key={item.id} className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5 text-xs">
                              <input
                                type="checkbox"
                                aria-label={`Everything in ${item.name}`}
                                title="Pick everything in this folder"
                                checked={pickedFolders.some((f) => f.id === item.id) || folderBusy === item.id}
                                disabled={!!folderBusy}
                                onChange={() => toggleFolder(item)}
                                className="accent-[hsl(var(--primary))]"
                              />
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                onClick={() => {
                                  setPath([...(searching ? [] : path), { id: item.id, driveId: item.driveId, name: item.name, shared: item.shared }]);
                                  setSearching("");
                                  setQuery("");
                                }}
                              >
                                <span className="text-muted-foreground">▸</span>
                                <span className="truncate font-semibold">{item.name}</span>
                              </button>
                              {item.shared && <Tag>shared</Tag>}
                              {folderBusy === item.id && <span className="font-mono text-[10.5px] text-muted-foreground">listing…</span>}
                            </div>
                          ) : (
                            <label key={item.id} className={cn("flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-1.5 text-xs", item.canDownload === false && "opacity-50")}>
                              <input type="checkbox" checked={pickedIds.has(item.id)} disabled={item.canDownload === false} onChange={() => toggleFile(item)} className="accent-[hsl(var(--primary))]" />
                              <span className="min-w-0 flex-1 truncate">{item.name}</span>
                              {item.shared && <Tag>shared</Tag>}
                              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                                {formatBytes(item.size)}
                                {item.modifiedTime ? ` · ${formatShortDate(Date.parse(item.modifiedTime))}` : ""}
                              </span>
                            </label>
                          ),
                        )}
                        {shown.next && (
                          <HubButton variant="outline" size="sm" className="mt-1 self-start" busy={loadingMore} disabled={loadingMore} onClick={() => void loadMore()}>
                            Load more
                          </HubButton>
                        )}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
            {failure && (
              <Callout
                tone={failure.kind === "consent" ? "warn" : "danger"}
                actions={
                  account && failure.kind === "consent" ? (
                    <HubButton variant="outline" size="sm" disabled={!ready || busy !== null} onClick={() => signIn({ again: account, shared: true })}>
                      Allow shared files
                    </HubButton>
                  ) : account && failure.kind === "auth" ? (
                    <HubButton variant="outline" size="sm" disabled={!ready || busy !== null} onClick={() => signIn({ again: account, shared: failure.reauth?.shared })}>
                      Sign in again
                    </HubButton>
                  ) : undefined
                }
              >
                {failure.message}
              </Callout>
            )}
            {note && <Callout tone="warn">{note}</Callout>}
            <Hint>Tick files, or tick a folder to take everything in it. Folders keep their layout, so a COCO, YOLO or image-folder dataset is recognised. SharePoint team sites aren&apos;t supported yet.</Hint>
          </div>

          <DriveSelectionPanel
            providerName="OneDrive"
            picked={selection.picked}
            onRemove={selection.remove}
            onExportChange={selection.changeExport}
            layout={selection.layout}
            onLayoutChange={selection.setLayout}
            keepFolder={pickedFolders.length > 0}
            datasetName={selection.datasetName}
            onNameChange={selection.setDatasetName}
            freeBytes={selection.freeBytes}
            alreadyHave={selection.alreadyHave}
            importing={importing}
            error={importError}
            onImport={() => void importNow()}
            emptyText="Nothing picked yet. Tick files or folders, or paste a share link."
          />
        </div>
      )}
    </div>
  );
}
