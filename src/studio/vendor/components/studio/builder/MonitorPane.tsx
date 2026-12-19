"use client";

// The Model Builder's Monitor tab: the computer's CPU, memory and GPUs as a model trains, and what TF.js itself holds. The desktop
// app reads the whole machine (lib/studio/systemUsage.ts, replaced there); a web page cannot, so the web shows what the browser
// does report and says what it cannot.
import { useEffect, useRef, useState } from "react";
import { browserMachineFacts, readSystemUsage, systemUsageAvailable, type SystemUsage } from "@/lib/studio/systemUsage";
import type { RunConsole } from "@/lib/studio/runConsole";
import { MicroLabel } from "./ui";
import { formatBytes } from "../datahub/ui/format";
import { ProgressBar } from "../datahub/ui/hub";
import { cn } from "@/lib/utils";

/** About a minute of samples, one a second. */
const HISTORY = 60;
const EVERY_MS = 1000;

type Sample = { cpu: number; memory: number; gpu?: number };

export function MonitorPane({ run }: { run: Pick<RunConsole, "running" | "resources" | "runInfo"> }) {
  const [usage, setUsage] = useState<SystemUsage | null>(null);
  const [history, setHistory] = useState<Sample[]>([]);
  const [facts] = useState(browserMachineFacts);
  const alive = useRef(true);

  useEffect(() => {
    if (!systemUsageAvailable) return;
    alive.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const next = await readSystemUsage();
      if (!alive.current) return;
      if (next) {
        setUsage(next);
        const gpu = next.gpus.find((g) => typeof g.loadPercent === "number")?.loadPercent;
        setHistory((old) => [...old.slice(-(HISTORY - 1)), { cpu: next.cpuPercent, memory: next.memoryTotalBytes ? (next.memoryUsedBytes / next.memoryTotalBytes) * 100 : 0, gpu }]);
      }
      timer = setTimeout(tick, EVERY_MS);
    };
    void tick();
    return () => {
      alive.current = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const tf = run.resources;
  const backend = tf?.backend ?? (typeof run.runInfo?.backend === "string" ? run.runInfo.backend : null);
  const adapter = typeof run.runInfo?.adapter === "string" ? run.runInfo.adapter : null;

  return (
    <div className="grid h-full min-h-0 grid-cols-1 gap-x-6 gap-y-4 overflow-y-auto px-4 py-3 text-[12px] md:grid-cols-2">
      <section aria-label="This computer" className="min-w-0 space-y-3">
        <MicroLabel>This computer</MicroLabel>
        {usage ? (
          <>
            <Meter label="CPU" value={`${Math.round(usage.cpuPercent)}%`} detail={`${usage.cpuCores} cores${usage.appCpuPercent !== undefined ? ` · DLWAY ${Math.round(usage.appCpuPercent)}%` : ""}`} pct={usage.cpuPercent} series={history.map((s) => s.cpu)} />
            <Meter
              label="Memory"
              value={`${formatBytes(usage.memoryUsedBytes)} of ${formatBytes(usage.memoryTotalBytes)}`}
              detail={usage.appMemoryBytes !== undefined ? `DLWAY ${formatBytes(usage.appMemoryBytes)}` : undefined}
              pct={usage.memoryTotalBytes ? (usage.memoryUsedBytes / usage.memoryTotalBytes) * 100 : 0}
              series={history.map((s) => s.memory)}
              warn={usage.memoryTotalBytes > 0 && usage.memoryUsedBytes / usage.memoryTotalBytes > 0.9}
            />
            {usage.gpus.length === 0 && <p className="text-muted-foreground">No graphics card found to read.</p>}
            {usage.gpus.map((gpu, index) => (
              <div key={`${gpu.name}-${index}`} className="space-y-2">
                {typeof gpu.loadPercent === "number" ? (
                  <Meter label={`GPU · ${gpu.name}`} value={`${Math.round(gpu.loadPercent)}%`} pct={gpu.loadPercent} series={index === 0 ? history.map((s) => s.gpu ?? 0) : undefined} />
                ) : (
                  <p className="text-muted-foreground">
                    <span className="text-foreground/85">GPU · {gpu.name}</span>: its driver does not report how busy it is.
                  </p>
                )}
                {typeof gpu.memoryUsedBytes === "number" && typeof gpu.memoryTotalBytes === "number" && gpu.memoryTotalBytes > 0 && (
                  <Meter label="GPU memory" value={`${formatBytes(gpu.memoryUsedBytes)} of ${formatBytes(gpu.memoryTotalBytes)}`} pct={(gpu.memoryUsedBytes / gpu.memoryTotalBytes) * 100} warn={gpu.memoryUsedBytes / gpu.memoryTotalBytes > 0.9} />
                )}
              </div>
            ))}
          </>
        ) : systemUsageAvailable ? (
          <p className="text-muted-foreground">Reading…</p>
        ) : (
          <div className="space-y-2 text-muted-foreground">
            <p>A web page cannot read the computer&apos;s CPU, memory or GPU load. What the browser does say:</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              {facts.cpuThreads !== undefined && <Fact name="CPU threads" value={String(facts.cpuThreads)} />}
              {facts.deviceMemoryGb !== undefined && <Fact name="Memory" value={`about ${facts.deviceMemoryGb} GB or more`} />}
              {facts.pageHeapUsedBytes !== undefined && <Fact name="This page" value={`${formatBytes(facts.pageHeapUsedBytes)}${facts.pageHeapLimitBytes ? ` of ${formatBytes(facts.pageHeapLimitBytes)} it may use` : ""}`} />}
              {adapter && <Fact name="GPU" value={adapter} />}
            </dl>
            <p className="text-[11.5px]">The desktop app shows the whole computer&apos;s CPU, memory and GPU here.</p>
          </div>
        )}
      </section>

      <section aria-label="Training" className="min-w-0 space-y-3">
        <MicroLabel>Training</MicroLabel>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-muted-foreground">
          <Fact name="Runs on" value={backend ? backendName(backend) : "not started yet"} />
          {adapter && systemUsageAvailable && <Fact name="GPU" value={adapter} />}
          {tf && <Fact name="Tensors" value={tf.numTensors.toLocaleString()} />}
          {tf && <Fact name="Tensor memory" value={`${formatBytes(tf.numBytes)}${tf.unreliable ? " (approximate)" : ""}`} />}
          {tf && tf.numBytesInGPU > 0 && <Fact name="On the GPU" value={formatBytes(tf.numBytesInGPU)} />}
        </dl>
        {!run.running && <p className="text-[11.5px] text-muted-foreground">{tf ? "As the last run left it." : "Train to see what the model holds while it runs."}</p>}
      </section>
    </div>
  );
}

function backendName(backend: string): string {
  if (backend === "webgpu") return "the GPU (WebGPU)";
  if (backend === "webgl") return "the GPU (WebGL)";
  if (backend === "wasm") return "the CPU (WebAssembly)";
  if (backend === "cpu") return "the CPU";
  return backend;
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt>{name}</dt>
      <dd className="truncate font-mono text-foreground/85" title={value}>{value}</dd>
    </>
  );
}

function Meter({ label, value, detail, pct, series, warn }: { label: string; value: string; detail?: string; pct: number; series?: number[]; warn?: boolean }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-foreground/85" title={label}>{label}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-foreground/85">{value}</span>
      </div>
      <ProgressBar pct={pct} tone={warn ? "warn" : "gradient"} />
      <div className="flex items-center justify-between gap-3">
        {detail ? <span className="truncate font-mono text-[10.5px] text-muted-foreground">{detail}</span> : <span />}
        {series && series.length > 1 && <Sparkline values={series} className={cn(warn ? "text-hub-warn" : "text-primary")} />}
      </div>
    </div>
  );
}

/** The last minute, 0–100. */
function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const width = 120;
  const height = 18;
  const step = width / Math.max(1, HISTORY - 1);
  const offset = (HISTORY - values.length) * step;
  const points = values.map((v, i) => `${(offset + i * step).toFixed(1)},${(height - (Math.max(0, Math.min(100, v)) / 100) * height).toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className={cn("shrink-0", className)}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinejoin="round" />
    </svg>
  );
}
