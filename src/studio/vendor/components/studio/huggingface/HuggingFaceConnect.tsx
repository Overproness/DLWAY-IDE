"use client";

// Connecting Hugging Face, in one place: "Sign in with Hugging Face" (the browser alone, no server of ours), or a token the person pastes. One connection for the whole
// Studio: Data Hub imports, the Hugging Face refresh step and Deployment's publishing all use whichever is connected. A sign-in expires after a few hours and says so; a
// pasted token is checked against Hugging Face and the permission it lacks, if any, is named.

import { useEffect, useState } from "react";
import { clearHfToken, getHfConnection, setHfToken } from "@/lib/huggingface/token";
import { hfSignInAvailable, signInWithHuggingFace } from "@/lib/huggingface/oauth";
import { HF_SIGNIN_SCOPES } from "@/lib/huggingface/oauthConfig";
import { useHfConnection } from "@/lib/huggingface/useHfConnection";
import { HfPublishError, inspectHfToken, type TokenInspection } from "@/lib/deploy/publish/huggingface";
import { Callout, HubButton, Tag } from "../datahub/ui/hub";
import { TextInput } from "../research/kit";

function expiresIn(at: number): string {
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60_000));
  return minutes >= 90 ? `in about ${Math.round(minutes / 60)} hours` : minutes >= 2 ? `in ${minutes} minutes` : "soon";
}

export interface HuggingFaceConnectProps {
  /** What a sign-in asks for. Publishing's by default. */
  scopes?: string;
  /** A scope the feature needs: a sign-in made for something narrower is offered again, to allow it. */
  needs?: string;
  /** What the feature is for, in a few words: "to publish a Space". */
  purpose?: string;
}

export function HuggingFaceConnect({ scopes = HF_SIGNIN_SCOPES, needs, purpose = "to publish" }: HuggingFaceConnectProps) {
  const connection = useHfConnection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [remember, setRemember] = useState(true);
  const [inspection, setInspection] = useState<TokenInspection | null>(null);
  const available = hfSignInAvailable();

  // A pasted token is asked about once: whose it is, and whether it can make a Space.
  const pasted = connection?.state === "token";
  useEffect(() => {
    if (!pasted) return;
    let cancelled = false;
    void (async () => {
      const current = await getHfConnection();
      if (!current || cancelled) return;
      try {
        const result = await inspectHfToken(current.token, "token");
        if (!cancelled) setInspection(result);
      } catch (e) {
        if (!cancelled) setError(e instanceof HfPublishError ? `${e.message} ${e.fix ?? ""}`.trim() : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pasted]);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await signInWithHuggingFace({ scopes });
      if (outcome.kind === "failed") setError(outcome.error);
    } finally {
      setBusy(false);
    }
  };

  const saveToken = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await inspectHfToken(draft.trim(), "token");
      await setHfToken(draft, remember, result.account);
      setInspection(result);
      setDraft("");
      setTokenOpen(false);
    } catch (e) {
      setError(e instanceof HfPublishError ? `${e.message} ${e.fix ?? ""}`.trim() : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await clearHfToken();
    setInspection(null);
    setError(null);
  };

  if (!connection) return <p className="text-[12px] text-muted-foreground">Looking for a connection…</p>;
  const signedIn = connection.state === "signed-in";
  const narrower = signedIn && !!needs && !connection.scopes.includes(needs);
  const showForm = tokenOpen || (!available && connection.state !== "token" && connection.state !== "signed-in");

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {connection.state === "signed-in" && (
          <>
            <Tag tone="success" filled mono={false}>
              Signed in as {connection.account?.name || "your account"}
            </Tag>
            <span className="text-[11.5px] text-muted-foreground">expires {expiresIn(connection.expiresAt)}</span>
            <HubButton size="sm" variant="text" onClick={() => void signOut()}>
              Sign out
            </HubButton>
          </>
        )}
        {connection.state === "token" && (
          <>
            <Tag tone={inspection?.canPublish === false ? "warn" : "success"} filled mono={false}>
              Using a token{connection.account?.name ? ` for ${connection.account.name}` : ""}
            </Tag>
            <HubButton size="sm" variant="text" onClick={() => void signOut()}>
              Remove the token
            </HubButton>
          </>
        )}
        {connection.state === "expired" && (
          <Tag tone="warn" filled mono={false}>
            Your sign-in expired
          </Tag>
        )}
        {(connection.state === "none" || connection.state === "expired" || narrower) && available && (
          <HubButton variant="gradient" size="md" busy={busy} disabled={busy} onClick={() => void signIn()}>
            {connection.state === "expired" ? "Sign in again" : narrower ? "Sign in again to allow this" : "Sign in with Hugging Face"}
          </HubButton>
        )}
        {connection.state !== "token" && (
          <HubButton variant="text" size="sm" onClick={() => setTokenOpen((open) => !open)} aria-expanded={tokenOpen}>
            Use a token instead
          </HubButton>
        )}
      </div>

      {!available && connection.state === "none" && <p className="text-[12px] text-muted-foreground">Signing in with Hugging Face is not set up at this address, so a token is the way: it is checked, and kept in this browser only.</p>}
      {narrower && <Callout tone="warn">This sign-in was made for something narrower. To {purpose}, sign in again and allow it.</Callout>}
      {connection.state === "expired" && <Callout tone="warn">A sign-in lasts a few hours and cannot be renewed in the background. One click signs in again, and nothing you were doing is lost.</Callout>}
      {inspection?.canPublish === false && <Callout tone="warn">This token is missing {inspection.missing}. Publishing would be refused.</Callout>}

      {showForm && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-border bg-foreground/[0.02] p-3">
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            Create a token at huggingface.co → Settings → Access Tokens, with write access to repositories. It stays in this browser and is sent only to huggingface.co, never to the DLWAY server.
          </p>
          <div className="flex gap-2">
            <TextInput type="password" autoComplete="off" aria-label="Hugging Face token" placeholder="hf_…" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && draft.trim() && void saveToken()} />
            <HubButton variant="outline" busy={busy} disabled={busy || !draft.trim()} onClick={() => void saveToken()}>
              Check and save
            </HubButton>
          </div>
          <label className="flex items-center gap-2 text-[12px]">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[hsl(var(--primary))]" />
            Remember on this device
            <span className="text-muted-foreground">{remember ? "· kept in this browser's storage" : "· forgotten when you close DLWAY"}</span>
          </label>
        </div>
      )}
      {error && <Callout tone="danger">{error}</Callout>}
    </div>
  );
}
