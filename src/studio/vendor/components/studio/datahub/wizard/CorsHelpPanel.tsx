"use client";

// Shown when a bucket refuses to answer this page because it does not allow this site (CORS): the exact rule to paste, filled in with this site's own address, the one command that applies it,
// and the way out for a person who cannot change the bucket. A browser can only read another site's answer if that site says so, and there is no way around that from inside a page, so this
// explains it instead of leaving a bare "failed to fetch".

import { useState } from "react";
import { corsHelp, downloadCommand, type CorsTarget } from "@/lib/objectStore/corsHelp";
import { HubButton, Panel, SectionLabel } from "../ui/hub";

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <SectionLabel>{label}</SectionLabel>
        <span className="flex-1" />
        <HubButton
          variant="text"
          size="xs"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </HubButton>
      </div>
      <pre className="max-h-44 overflow-auto rounded-lg border border-border bg-background px-3 py-2 font-mono text-[10.5px] leading-relaxed">{text}</pre>
    </div>
  );
}

export function CorsHelpPanel({ target, bucket, prefix, endpoint, account }: { target: CorsTarget; bucket: string; prefix?: string; endpoint?: string; account?: string }) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const help = corsHelp({ target, origin, bucket, account });
  return (
    <Panel tone="warn" className="flex flex-col gap-3 p-4">
      <span className="text-[13px] font-semibold">This bucket has to allow DLWAY to read it</span>
      <p className="text-xs leading-relaxed text-muted-foreground">
        The store answered, but the browser would not hand its answer to this page: a browser only does that when the bucket names the site in its CORS setting. Your files and key still go nowhere but between this browser and the bucket. {help.where}
      </p>
      <CopyBlock label={target === "azure" ? "Settings" : "CORS rule"} text={help.rule} />
      {help.file && <CopyBlock label={`${help.fileName ?? "cors.json"} for the command line`} text={help.file} />}
      <CopyBlock label="Apply it" text={help.command} />
      {help.notes.map((note) => (
        <p key={note} className="text-[11px] leading-snug text-muted-foreground">
          {note}
        </p>
      ))}
      <div className="flex flex-col gap-1 border-t border-border pt-3">
        <span className="text-xs font-semibold">Cannot change the bucket?</span>
        <p className="text-[11.5px] leading-snug text-muted-foreground">Copy the files with the provider&apos;s own tool, then drop the folder on this page. It costs no privacy: nothing goes through DLWAY either way.</p>
        <CopyBlock label="Download command" text={downloadCommand({ target, bucket, prefix, endpoint, account })} />
      </div>
    </Panel>
  );
}
