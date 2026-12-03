"use client";

// Google Drive step of the Add-data wizard (laid out like the Kaggle step, artboard 7a: pick on the left, what you picked on the right). Everything goes from this browser to Google.
// Files are chosen in Google's own picker, which is what lets DLWAY ask only for the files chosen; a pasted link opens the picker on that file, to grant access to it.

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { rememberResourceKey } from "@/lib/cloudDrive/accounts";
import { driveAvailability } from "@/lib/cloudDrive/config";
import { disconnectGoogle, googleToken, prepareGoogleSignIn, signInGoogle } from "@/lib/cloudDrive/google/auth";
import { openGooglePicker, prepareGooglePicker, type PickedDoc } from "@/lib/cloudDrive/google/picker";
import { googleProvider } from "@/lib/cloudDrive/google/provider";
import type { DriveImportJobInput } from "@/lib/cloudDrive/importJob";
import { parseDriveLink } from "@/lib/cloudDrive/links";
import { suggestDriveName, summarizeDrive, toImportInputs, toPicked, type PickedItem } from "@/lib/cloudDrive/selection";
import { DriveError, type DriveAccount } from "@/lib/cloudDrive/types";
import { useDriveAccounts } from "@/lib/cloudDrive/useDriveAccounts";
import { Callout, HubButton, Hint, LoadingMessage, Spacer, hubInputClass } from "../ui/hub";
import { DriveAccountBar } from "./DriveAccountBar";
import { DriveSelectionPanel } from "./DriveSelectionPanel";
import { useDriveSelection } from "./useDriveSelection";

export interface DriveSourceProps {
  /** A share link handed over from From URL. */
  initialLink?: string;
  onAccountChange?: (label: string | null) => void;
  /** One job input per dataset. */
  onImport: (inputs: DriveImportJobInput[]) => Promise<void>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function GoogleDriveSource({ initialLink, onAccountChange, onImport }: DriveSourceProps) {
  const availability = driveAvailability("google");
  const { accounts, loaded } = useDriveAccounts("google");
  const [activeId, setActiveId] = useState("");
  const account = accounts.find((a) => a.id === activeId) ?? accounts[0];
  const [ready, setReady] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<"signin" | "pick" | "disconnect" | null>(null);
  const [error, setError] = useState<{ text: string; reauth: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [link, setLink] = useState(initialLink ?? "");
  const [addingAccount, setAddingAccount] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const selection = useDriveSelection(false);

  // Google's code is loaded before the first click, so that click can open its window.
  useEffect(() => {
    if (!availability.ok) return;
    let cancelled = false;
    Promise.all([prepareGoogleSignIn(), prepareGooglePicker()])
      .then(() => !cancelled && setReady(true))
      .catch((e) => !cancelled && setError({ text: message(e), reauth: false }));
    return () => {
      cancelled = true;
    };
  }, [availability.ok]);

  useEffect(() => onAccountChange?.(account?.label ?? null), [account?.label, onAccountChange]);

  const fail = (e: unknown) => setError({ text: message(e), reauth: e instanceof DriveError && e.kind === "auth" });

  const signIn = (again?: DriveAccount) => {
    setBusy("signin");
    setError(null);
    setNote(null);
    // asked for straight from the click, before anything is awaited
    signInGoogle({ remember: again?.remember ?? remember, loginHint: again?.label, expectAccountId: again?.id })
      .then((signed) => {
        if (account && signed.id !== account.id) selection.reset();
        setActiveId(signed.id);
        setAddingAccount(false);
      })
      .catch(fail)
      .finally(() => setBusy(null));
  };

  const pick = async (fileIds?: string[], resourceKeys: Record<string, string> = {}) => {
    if (!account) return;
    setBusy("pick");
    setError(null);
    setNote(null);
    try {
      const token = await googleToken(account.id);
      for (const [id, key] of Object.entries(resourceKeys)) await rememberResourceKey(account.id, id, key);
      const docs = await openGooglePicker({ token, fileIds });
      if (!docs) return;
      for (const doc of docs) if (doc.resourceKey) await rememberResourceKey(account.id, doc.id, doc.resourceKey);
      const items: PickedItem[] = [];
      const failures: string[] = [];
      const describe = async (doc: PickedDoc) => {
        try {
          const item = await googleProvider.describe(account.id, { id: doc.id });
          if (item.folder) failures.push(`${item.name}: folders can't be imported from Google Drive yet.`);
          else items.push(toPicked(item));
        } catch (e) {
          failures.push(`${doc.name}: ${message(e)}`);
        }
      };
      for (let i = 0; i < docs.length; i += 8) await Promise.all(docs.slice(i, i + 8).map(describe));
      selection.add(items);
      if (failures.length) setNote(failures.slice(0, 3).join(" ") + (failures.length > 3 ? ` …and ${failures.length - 3} more.` : ""));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const openLink = () => {
    const parsed = parseDriveLink(link);
    setError(null);
    if (!parsed) setNote("That doesn't look like a Google Drive or Docs link.");
    else if (parsed.provider !== "google") setNote("That is a OneDrive link: open it from the OneDrive source.");
    else if (parsed.kind === "unsupported") setNote(parsed.reason);
    else if (parsed.kind === "folder") setNote("Folders can't be imported from Google Drive yet. Open the folder in the picker and choose its files.");
    else void pick([parsed.id], parsed.resourceKey ? { [parsed.id]: parsed.resourceKey } : {});
  };

  const disconnect = async (revoke: boolean) => {
    if (!account) return;
    setBusy("disconnect");
    setError(null);
    try {
      const { revoked } = await disconnectGoogle(account.id, { revoke });
      selection.reset();
      setActiveId("");
      setNote(revoke && !revoked ? "Forgotten here. The permission couldn't be taken back because the sign-in had expired: remove DLWAY at myaccount.google.com/permissions." : null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const importNow = async () => {
    if (!account) return;
    setImporting(true);
    setImportError(null);
    try {
      const name = selection.datasetName.trim() || suggestDriveName(summarizeDrive(selection.picked).items, "Google Drive");
      await onImport(toImportInputs(selection.picked, { provider: "google", account, layout: selection.layout, datasetName: name }));
      selection.reset();
    } catch (e) {
      if (e instanceof DriveError && e.kind === "auth") fail(e);
      else setImportError(message(e));
    } finally {
      setImporting(false);
    }
  };

  const signingIn = !account || addingAccount;

  return (
    <div className="flex min-h-[560px] flex-1 flex-col gap-3.5">
      <div className="flex items-baseline gap-3">
        <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Add from Google Drive</h2>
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
                  <span className="text-[13px] font-semibold">Sign in with Google</span>
                  <Spacer />
                  {account && (
                    <HubButton variant="text" size="xs" className="text-muted-foreground" onClick={() => setAddingAccount(false)}>
                      Cancel
                    </HubButton>
                  )}
                </div>
                <span className="text-[11.5px] leading-snug text-muted-foreground">
                  DLWAY asks only for the files you choose in Google&apos;s picker; it can&apos;t see the rest of your Drive. A sign-in lasts about an hour. Your files go from Google to this browser and nowhere else.
                </span>
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[hsl(var(--primary))]" />
                  Remember on this device
                  <span className="text-[11px] text-muted-foreground">{remember ? "kept in this browser's storage" : "forgotten when this tab closes"}</span>
                </label>
                <HubButton variant="gradient" className="self-start px-4" busy={busy === "signin"} disabled={!ready || busy !== null} onClick={() => signIn()}>
                  {ready ? "Sign in with Google" : "Loading Google's sign-in…"}
                </HubButton>
              </div>
            ) : (
              <>
                <DriveAccountBar
                  accounts={accounts}
                  activeId={account.id}
                  onSelect={(id) => {
                    selection.reset();
                    setActiveId(id);
                    setError(null);
                    setNote(null);
                  }}
                  onAdd={() => setAddingAccount(true)}
                  actions={
                    <>
                      <HubButton variant="text" size="xs" className="text-muted-foreground" disabled={busy !== null} onClick={() => void disconnect(false)}>
                        Disconnect
                      </HubButton>
                      <HubButton variant="text" size="xs" className="text-muted-foreground" disabled={busy !== null} onClick={() => void disconnect(true)} title="Also takes back the permission at Google">
                        Disconnect and revoke
                      </HubButton>
                    </>
                  }
                />
                <HubButton variant="gradient" size="lg" busy={busy === "pick"} disabled={!ready || busy !== null} onClick={() => void pick()} className="self-start px-4">
                  Choose from Google Drive
                </HubButton>
                <div className="flex items-center gap-2.5 rounded-[10px] border border-border bg-card/55 px-3.5 py-[9px]">
                  <input
                    aria-label="Google Drive link"
                    value={link}
                    onChange={(e) => {
                      setLink(e.target.value);
                      setNote(null);
                    }}
                    onKeyDown={(e) => e.key === "Enter" && openLink()}
                    placeholder="or paste a Drive or Docs share link"
                    className={cn(hubInputClass, "min-w-0 flex-1 border-0 bg-transparent p-0")}
                  />
                  <HubButton variant="outline" size="sm" disabled={!link.trim() || !ready || busy !== null} onClick={openLink}>
                    Open
                  </HubButton>
                </div>
              </>
            )}
            {error && (
              <Callout
                tone="danger"
                actions={
                  error.reauth && account ? (
                    <HubButton variant="outline" size="sm" disabled={!ready || busy !== null} onClick={() => signIn(account)}>
                      Sign in again
                    </HubButton>
                  ) : undefined
                }
              >
                {error.text}
              </Callout>
            )}
            {note && <Callout tone="warn">{note}</Callout>}
            <Hint>
              Google Sheets come in as an Excel workbook (or the first tab as CSV), Docs as Word or Markdown, Slides as PDF. Google exports at most 10 MB. A whole folder can&apos;t be picked: choose its files, or zip it and pick the zip.
            </Hint>
          </div>

          <DriveSelectionPanel
            providerName="Google Drive"
            picked={selection.picked}
            onRemove={selection.remove}
            onExportChange={selection.changeExport}
            layout={selection.layout}
            onLayoutChange={selection.setLayout}
            datasetName={selection.datasetName}
            onNameChange={selection.setDatasetName}
            freeBytes={selection.freeBytes}
            alreadyHave={selection.alreadyHave}
            importing={importing}
            error={importError}
            onImport={() => void importNow()}
            emptyText="Nothing picked yet. Choose files in Google's picker, or paste a share link."
          />
        </div>
      )}
    </div>
  );
}
