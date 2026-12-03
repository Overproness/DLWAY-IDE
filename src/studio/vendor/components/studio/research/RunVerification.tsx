"use client";

// A Research run's capsule and Verify (M4): what the run recorded about itself, and doing it again to check that it comes out the same. Everything shown is read from the saved run.

import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { capsuleOfResearchRun } from "@/lib/repro/capsule/fromResearchRun";
import type { Capsule } from "@/lib/repro/capsule/schema";
import type { ResearchVerificationPlan } from "@/lib/repro/verify/research";
import type { ResearchRun } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { CapsuleFacts, RecordView, VerdictTag, shortHash } from "../builder/capsuleViews";
import { HubButton, SectionLabel } from "../datahub/ui/hub";
import { Card, CopyButton, Disclosure } from "./kit";
import { shortId } from "./labels";
import type { ResearchController } from "./useResearch";

function useCapsule(run: ResearchRun): Capsule | null {
  const [capsule, setCapsule] = useState<{ id: string; value: Capsule | null } | null>(null);
  useEffect(() => {
    let live = true;
    void capsuleOfResearchRun(run)
      .then((value) => live && setCapsule({ id: run.id, value }))
      .catch(() => live && setCapsule({ id: run.id, value: null }));
    return () => {
      live = false;
    };
  }, [run]);
  return capsule?.id === run.id ? capsule.value : null;
}

export function RunVerification({ r, run }: { r: ResearchController; run: ResearchRun }) {
  const capsule = useCapsule(run);
  const records = r.verifications[run.id] ?? [];
  const last = records.at(-1);
  const [plan, setPlan] = useState<ResearchVerificationPlan | "checking" | null>(null);
  const repeatOf = run.environment.verifyOf;

  if (repeatOf) {
    return (
      <Card className="p-5">
        <h4 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">A repeat of run {shortId(repeatOf)}</h4>
        <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">This run was made to verify another one. Its verdict is kept beside the run it repeats, and it publishes no figures.</p>
        <HubButton size="sm" variant="outline" className="mt-3" onClick={() => r.setRunFocus(repeatOf)}>
          Open the original run
        </HubButton>
      </Card>
    );
  }

  async function check() {
    setPlan("checking");
    setPlan(await r.checkVerification(run));
  }

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">Capsule and Verify</h4>
        {capsule && (
          <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
            {shortHash(capsule.hash)}
            <CopyButton text={capsule.hash} label="Copy capsule hash" />
          </span>
        )}
        {last && <VerdictTag record={last} />}
        <span className="flex-1" />
        {plan === null && (
          <HubButton size="sm" variant="outline" disabled={r.busy || run.status !== "completed"} title={run.status === "completed" ? "Check what is needed, then run it again and compare" : "Only a completed run can be verified"} onClick={() => void check()}>
            Verify…
          </HubButton>
        )}
      </div>
      <p className="mt-1 text-[12px] leading-snug text-muted-foreground">
        Verify runs this frozen project again with the configuration the run recorded and compares the two. “Reproduced” means this run came out the same again, not that it matches the paper.
      </p>

      {capsule && (
        <Disclosure summary="What the run recorded">
          <CapsuleFacts capsule={capsule} />
          {capsule.notRecorded.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11.5px] leading-snug text-muted-foreground">
              {capsule.notRecorded.map((entry) => (
                <li key={entry.field}>
                  <span className="font-mono">{entry.field}</span>: {entry.reason}
                </li>
              ))}
            </ul>
          )}
        </Disclosure>
      )}

      {plan === "checking" && <p className="mt-2 text-[12px] text-muted-foreground">Checking the project, the data and the code…</p>}
      {plan && plan !== "checking" && (
        <div className="mt-3 space-y-2 rounded-lg border border-border/70 p-3">
          <ul className="space-y-1.5">
            {plan.checks.map((item) => (
              <li key={item.id} className="flex items-start gap-2 text-[12px] leading-snug">
                {item.state === "ok" ? <Check aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-success" /> : <span aria-hidden className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", item.state === "fail" ? "bg-hub-danger" : "bg-hub-warn")} />}
                <span className="min-w-0">
                  <span className={cn("block font-medium", item.state === "fail" ? "text-hub-danger" : "text-foreground")}>{item.title}</span>
                  <span className="block text-muted-foreground">{item.detail}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            <span className="font-medium text-foreground/85">What to expect, if it runs where this run did: </span>
            {plan.expected.expectation}
            {run.runtime.startsWith("native-") ? " The Python runtime has to be connected." : ""}
          </p>
          <div className="flex items-center justify-end gap-2">
            <HubButton size="sm" variant="outline" onClick={() => setPlan(null)}>
              Cancel
            </HubButton>
            {plan.canRun && (
              <HubButton
                size="sm"
                variant="solid"
                disabled={r.busy || (run.runtime.startsWith("native-") && r.remoteStatus !== "ready")}
                onClick={() => {
                  const chosen = plan;
                  setPlan(null);
                  void r.verifyRun(chosen);
                }}
              >
                Run it again
              </HubButton>
            )}
          </div>
        </div>
      )}

      {records.length > 0 && (
        <>
          <SectionLabel className="mt-3 mb-1.5">Verifications</SectionLabel>
          <ul className="space-y-2">
            {[...records].reverse().map((record) => (
              <RecordView key={record.id} record={record} />
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
