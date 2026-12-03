"use client";

// A workbook locked with a password (Excel's "Encrypt with Password"): the wizard asks for the password here, opens the workbook in the browser, and imports it as an ordinary workbook. The password is used once and not kept;
// the dataset holds the opened workbook, so it is not protected inside DLWAY. The row says so.
import { useState } from "react";
import { HubButton, Spacer } from "../ui/hub";

export function WorkbookPasswordRow({ name, onUnlock, onDismiss }: { name: string; onUnlock: (password: string) => Promise<string | null>; onDismiss: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const unlock = async () => {
    setBusy(true);
    setProblem(null);
    const message = await onUnlock(password);
    if (message) setProblem(message);
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-border/55 px-[18px] py-[11px]" data-workbook-password>
      <div className="flex flex-wrap items-center gap-[9px]">
        <span className="text-[13px] text-hub-warn">🔒</span>
        <span className="min-w-0 text-[12.5px] text-foreground/75">
          <span className="font-mono text-[11.5px] text-foreground/90">{name}</span> is protected with a password.
        </span>
        <Spacer />
        <input
          type="password"
          autoFocus
          aria-label={`Password for ${name}`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && password !== "" && !busy && void unlock()}
          placeholder="password"
          className="w-44 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary/60"
        />
        <HubButton variant="gradient" size="sm" busy={busy} disabled={busy || password === ""} onClick={() => void unlock()}>
          Unlock and import
        </HubButton>
        <button type="button" onClick={onDismiss} title="Dismiss" className="shrink-0 text-xs text-muted-foreground/60 hover:text-foreground">
          ✕
        </button>
      </div>
      <span className="text-[11.5px] text-muted-foreground">The workbook is opened here and imported without the password, so the dataset itself is not protected by it.</span>
      {problem && <span className="text-[11.5px] text-hub-danger">{problem}</span>}
    </div>
  );
}
