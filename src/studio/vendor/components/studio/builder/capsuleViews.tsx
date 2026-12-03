"use client";

// What a capsule and a verification look like, shared by the Runs tab (CapsulePanel) and Research Results (RunVerification): the recorded facts, the verdict and the numbers it rests on.

import type { ReactNode } from "react";
import type { Capsule } from "@/lib/repro/capsule/schema";
import { VERDICT_LABEL, type Verdict, type VerificationRecord } from "@/lib/repro/verify/verdict";
import { cn } from "@/lib/utils";
import { Tag } from "../datahub/ui/hub";
import { formatRelativeTime } from "../datahub/ui/format";

const TONE: Record<Verdict, "success" | "accent" | "danger" | "neutral"> = { identical: "success", reproduced: "success", "not-reproduced": "danger", "could-not-run": "neutral" };
const MARK: Record<Verdict, string> = { identical: "✓✓", reproduced: "✓", "not-reproduced": "✗", "could-not-run": "–" };

export const shortHash = (hash: string | null | undefined) => (hash ? `${hash.slice(0, 14)}…` : "not recorded");
const dash = (value: unknown) => (value === null || value === undefined || value === "" ? "not recorded" : String(value));

export function VerdictTag({ record }: { record: Pick<VerificationRecord, "verdict" | "at"> }) {
  return (
    <Tag tone={TONE[record.verdict]} filled title={`${VERDICT_LABEL[record.verdict]}, ${formatRelativeTime(record.at)}`}>
      {MARK[record.verdict]} {VERDICT_LABEL[record.verdict]}
    </Tag>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 py-1 text-[12px] leading-snug">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

function environmentLine(env: Capsule["environment"]): string {
  if (env.python) {
    const packages = Object.entries(env.python.packages ?? {}).map(([name, version]) => `${name} ${String(version)}`);
    return [`Python ${dash(env.python.version)}`, ...packages, env.python.device ? `on ${env.python.device}` : null, env.python.cuda ? `CUDA ${env.python.cuda}` : null].filter(Boolean).join(" · ");
  }
  return env.tfjs ? `TensorFlow.js ${dash(env.tfjs.version)} on ${dash(env.tfjs.backend)}` : "not recorded";
}

export function CapsuleFacts({ capsule }: { capsule: Capsule }) {
  const { data, environment: env, training: t } = capsule;
  return (
    <dl className="divide-y divide-border/50">
      <Row label="Data">{data ? `${data.name}${data.versionNumber ? ` v${data.versionNumber}` : ""}, ${data.rows.toLocaleString()} rows${data.columns.length ? ` × ${data.columns.length} columns` : ""} · ${data.contentHash ? `hash ${shortHash(data.contentHash)}` : "rows not hashed"}` : "not recorded"}</Row>
      {data && data.split.method !== "none" && <Row label="Split">{data.split.method === "column" ? "the data's own split column" : `${Math.round((data.split.fraction ?? 0) * 100)}% held out at random, seed ${data.split.seed}`}</Row>}
      <Row label="Code">{capsule.code ? `${capsule.code.filename}, ${shortHash(capsule.code.hash)}, written by ${capsule.code.generator}` : "not kept"}</Row>
      <Row label="Seed">{t.seed === null ? "none: this run cannot be repeated exactly" : `${t.seed}${t.seeded ? "" : " (not confirmed as applied)"}`}</Row>
      <Row label="Settings">{Object.entries(t.settings).filter(([key]) => !["modelName", "resume", "checkpointFrequency", "startFrom", "integrity"].includes(key) && !/^(seed|runSeed)$/.test(key) && !key.startsWith("model.")).map(([key, value]) => `${key} ${String(value)}`).join(" · ") || "not recorded"}</Row>
      <Row label="Environment">{environmentLine(env)} · DLWAY {env.dlway.version}{env.dlway.commit ? ` (${env.dlway.commit})` : ""}</Row>
      <Row label="GPU">{env.gpu ? [env.gpu.description, env.gpu.vendor, env.gpu.architecture].filter(Boolean).join(" · ") || "not named" : "not recorded"}</Row>
      {env.runtime === "browser" && <Row label="Browser">{env.browser ? [env.browser.brands, env.browser.platform, env.browser.cores ? `${env.browser.cores} cores` : null, env.browser.deviceMemoryGB ? `${env.browser.deviceMemoryGB} GB` : null].filter(Boolean).join(" · ") : "not recorded"}</Row>}
      <Row label="Weights">{capsule.artifacts.model?.weightsHash ? shortHash(capsule.artifacts.model.weightsHash) : "not hashed"}{capsule.design?.parameters ? ` · ${capsule.design.parameters.toLocaleString()} parameters` : ""}</Row>
    </dl>
  );
}

export function RecordView({ record }: { record: VerificationRecord }) {
  const c = record.comparison;
  return (
    <li className="rounded-lg border border-border/70 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <VerdictTag record={record} />
        <span className="font-mono text-[10.5px] text-muted-foreground">{formatRelativeTime(record.at)} · tolerance: {record.tolerance.name.replace(/-/g, " ")}</span>
      </div>
      <p className="mt-1 text-[12px] leading-snug text-foreground/90">{record.summary}</p>
      {record.causes.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11.5px] leading-snug text-muted-foreground">
          {record.causes.map((cause) => (
            <li key={cause}>{cause}</li>
          ))}
        </ul>
      )}
      {c && c.metrics.length > 0 && (
        <table className="mt-2 w-full text-left font-mono text-[10.5px]">
          <thead className="text-muted-foreground">
            <tr><th className="pr-2 font-normal">metric</th><th className="pr-2 font-normal">original</th><th className="pr-2 font-normal">repeated</th><th className="pr-2 font-normal">difference</th><th className="font-normal">within</th></tr>
          </thead>
          <tbody>
            {c.metrics.map((m) => (
              <tr key={m.name} className={cn(!m.ok && "text-hub-danger")}>
                <td className="pr-2">{m.name}</td><td className="pr-2">{m.original.toFixed(5)}</td><td className="pr-2">{m.repeated.toFixed(5)}</td><td className="pr-2">{m.difference.toExponential(1)}</td><td>{m.ok ? `yes (${m.tolerance})` : `no (${m.tolerance})`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c?.predictions && c.predictions.agreement !== null && <p className="mt-1 text-[11px] text-muted-foreground">Same answer on {(c.predictions.agreement * 100).toFixed(1)}% of {c.predictions.rows.toLocaleString()} held-out rows.</p>}
      {c && c.curves.firstDivergence !== null && <p className="mt-1 text-[11px] text-muted-foreground">The two curves part at epoch {c.curves.firstDivergence}.</p>}
      {record.differences.length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">Where they ran: {record.differences.map((d) => `${d.field} ${d.was} → ${d.now}`).join("; ")}.</p>}
    </li>
  );
}
