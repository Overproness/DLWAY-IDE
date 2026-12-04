"use client";

// "Sign in again" for a drive, wherever a sign-in has run out: a job that failed, a check for updates. The provider's code is loaded when the button appears, so the click can open the window.

import { useEffect, useState } from "react";
import { prepareDropboxSignIn, signInDropbox } from "@/lib/cloudDrive/dropbox/auth";
import { prepareGoogleSignIn, signInGoogle } from "@/lib/cloudDrive/google/auth";
import { prepareMicrosoftSignIn, signInMicrosoft } from "@/lib/cloudDrive/microsoft/msal";
import type { DriveAccount, DriveReauth } from "@/lib/cloudDrive/types";
import { useDriveAccounts } from "@/lib/cloudDrive/useDriveAccounts";
import { HubButton } from "./ui/hub";

export function DriveSignInAgain({ reauth, onSignedIn, label = "Sign in again" }: { reauth: DriveReauth; onSignedIn: (account: DriveAccount) => void; label?: string }) {
  const { accounts } = useDriveAccounts(reauth.provider);
  const account = accounts.find((a) => a.id === reauth.accountId);
  const remember = account?.remember ?? true;
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (reauth.provider === "google" ? prepareGoogleSignIn() : reauth.provider === "dropbox" ? prepareDropboxSignIn() : prepareMicrosoftSignIn(remember))
      .then(() => !cancelled && setReady(true))
      .catch((e) => !cancelled && setProblem(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [reauth.provider, remember]);

  const signIn = () => {
    setBusy(true);
    setProblem(null);
    const options = { remember, loginHint: account?.label, expectAccountId: reauth.accountId || undefined };
    (reauth.provider === "google"
      ? signInGoogle(options)
      : reauth.provider === "dropbox"
        ? signInDropbox({ remember, expectAccountId: options.expectAccountId })
        : signInMicrosoft({ ...options, shared: reauth.shared })
    )
      .then(onSignedIn)
      .catch((e) => setProblem(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <HubButton variant="outline" size="sm" busy={busy} disabled={!ready || busy} onClick={signIn}>
        {label}
      </HubButton>
      {problem && <span className="text-[11px] text-hub-danger">{problem}</span>}
    </span>
  );
}
