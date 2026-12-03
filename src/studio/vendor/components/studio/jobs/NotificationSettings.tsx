"use client";

// Notification controls shared by the Settings card and the job centre's "notify" popover. Every
// choice is stored for this browser only (lib/jobs/notifyPrefs.ts).

import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useNotificationPrefs } from "@/lib/jobs/notifyPrefs";
import { desktopNotificationsSupported, sendWebhook, validateWebhookUrl, type WebhookResult } from "@/lib/jobs/notify";
import { WEBHOOK_FORMATS, webhookBody, type WebhookFormat } from "@/lib/jobs/webhookFormat";

type Permission = NotificationPermission | "unsupported";

function readPermission(): Permission {
  return desktopNotificationsSupported() ? Notification.permission : "unsupported";
}

function Row({ id, label, hint, checked, disabled, onChange }: { id: string; label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className={cn("flex items-start justify-between gap-3", disabled && "opacity-50")}>
      <label htmlFor={id} className="flex flex-col gap-0.5">
        <span className="text-xs font-medium">{label}</span>
        {hint && <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span>}
      </label>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

export function NotificationSettings({ idPrefix = "notify", compact = false }: { idPrefix?: string; compact?: boolean }) {
  const prefs = useNotificationPrefs((s) => s.prefs);
  const update = useNotificationPrefs((s) => s.update);
  const load = useNotificationPrefs((s) => s.load);
  const [permission, setPermission] = useState<Permission>("default");
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [testState, setTestState] = useState<"idle" | "sending" | WebhookResult>("idle");

  useEffect(() => {
    void load();
    // Permission can only be read in the browser; reading it after mount keeps SSR markup stable.
    const timer = setTimeout(() => setPermission(readPermission()), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const url = urlDraft ?? prefs.webhook.url;
  const urlError = url.trim() ? validateWebhookUrl(url) : null;

  const enableDesktop = async (on: boolean) => {
    if (!on) return void update({ desktop: false });
    if (!desktopNotificationsSupported()) return;
    const result = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    setPermission(result);
    if (result === "granted") void update({ desktop: true });
  };

  const sendTest = async () => {
    const error = validateWebhookUrl(url);
    if (error) return setTestState({ status: "error", message: error });
    setTestState("sending");
    const now = Date.now();
    setTestState(
      await sendWebhook(
        url.trim(),
        webhookBody(
          { title: "Test alert from DLWAY", text: "If you can read this, the webhook works.", problem: false, facts: [["Source", "DLWAY"], ["Took", "12 s"]] },
          {
            source: "dlway",
            event: "job.done",
            job: { id: "test", kind: "import", title: "Test alert from DLWAY", state: "done", startedAt: new Date(now - 12_000).toISOString(), finishedAt: new Date(now).toISOString(), durationMs: 12_000 },
          },
          prefs.webhook.format,
        ),
      ),
    );
  };

  return (
    <div className={cn("flex flex-col", compact ? "gap-3" : "gap-4")}>
      <div className="flex flex-col gap-2.5">
        <Row
          id={`${idPrefix}-desktop`}
          label="Desktop alerts"
          hint={
            permission === "unsupported"
              ? "This browser doesn't support desktop notifications."
              : permission === "denied"
                ? "Blocked for this site. Allow notifications in your browser's site settings, then reload."
                : "A system notification when a job finishes or fails."
          }
          checked={prefs.desktop && permission === "granted"}
          disabled={permission === "unsupported" || permission === "denied"}
          onChange={(v) => void enableDesktop(v)}
        />
        <Row
          id={`${idPrefix}-hidden`}
          label="Only when DLWAY is in the background"
          hint="In-app toasts already cover the tab you're looking at."
          checked={prefs.onlyWhenHidden}
          disabled={!prefs.desktop}
          onChange={(v) => void update({ onlyWhenHidden: v })}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Row id={`${idPrefix}-done`} label="Finished jobs and pipeline runs" checked={prefs.onDone} onChange={(v) => void update({ onDone: v })} />
          <Row id={`${idPrefix}-failed`} label="Failed jobs and pipeline runs (also held at a quality gate, or finished with a warning)" checked={prefs.onFailed} onChange={(v) => void update({ onFailed: v })} />
        </div>
        <label htmlFor={`${idPrefix}-min`} className="flex items-center gap-2 text-xs">
          <span className="font-medium">Skip finished jobs and runs shorter than</span>
          <input
            id={`${idPrefix}-min`}
            type="number"
            min={0}
            max={3600}
            value={prefs.minDurationSec}
            onChange={(e) => void update({ minDurationSec: Math.max(0, Math.min(3600, Number(e.target.value) || 0)) })}
            className="w-16 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs outline-none focus:border-primary/60"
          />
          <span className="text-muted-foreground">seconds</span>
        </label>
      </div>

      <div className="flex flex-col gap-2.5 border-t border-border pt-3">
        <Row
          id={`${idPrefix}-webhook`}
          label="Webhook"
          hint="Your browser POSTs a short JSON summary (job, status, duration) to this URL. No data leaves with it."
          checked={prefs.webhook.enabled}
          onChange={(v) => void update({ webhook: { enabled: v } })}
        />
        {prefs.webhook.enabled && (
          <>
            <input
              id={`${idPrefix}-webhook-url`}
              type="url"
              aria-label="Webhook URL"
              placeholder="https://example.com/hooks/dlway"
              value={url}
              onChange={(e) => {
                setUrlDraft(e.target.value);
                setTestState("idle");
              }}
              onBlur={() => {
                if (urlDraft !== null && !validateWebhookUrl(urlDraft)) void update({ webhook: { url: urlDraft.trim() } });
              }}
              className={cn("w-full rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:border-primary/60", urlError ? "border-red-500/60" : "border-border")}
            />
            {urlError && <span className="text-[11px] text-red-500">{urlError}</span>}
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Message format
              <select
                aria-label="Webhook message format"
                value={prefs.webhook.format ?? "generic"}
                onChange={(e) => void update({ webhook: { format: e.target.value as WebhookFormat } })}
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary/60"
              >
                {WEBHOOK_FORMATS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={testState === "sending" || !url.trim()}
                onClick={() => void sendTest()}
                className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:border-primary/40 disabled:opacity-50"
              >
                {testState === "sending" ? "Sending…" : "Send test"}
              </button>
              {typeof testState === "object" && (
                <span className={cn("text-[11px]", testState.status === "error" ? "text-red-500" : "text-muted-foreground")}>
                  {testState.status === "delivered" ? "Delivered." : testState.status === "unconfirmed" ? "Sent, but this endpoint doesn't confirm delivery." : testState.message}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
