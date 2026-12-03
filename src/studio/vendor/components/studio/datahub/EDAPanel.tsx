"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { BarChart, Bar, ResponsiveContainer, XAxis, YAxis, Tooltip, Cell } from "recharts";
import { Hash, Type, ToggleLeft, CircleSlash, Loader2 } from "lucide-react";
import { profileTable, type ColumnProfile } from "@/lib/dataHub/eda";
import { profileDataset, type DuckDbProfileSource } from "@/lib/dataHub/profile";
import type { DataHubCell } from "@/lib/dataHub/types";
import { stdevOf } from "@/lib/dataHub/profile/stdev";
import { StdevBasisToggle, useStdevBasis } from "./StdevBasisToggle";

const KIND_META: Record<ColumnProfile["kind"], { label: string; icon: typeof Hash; color: string }> = {
  numeric: { label: "Numeric", icon: Hash, color: "hsl(var(--primary))" },
  categorical: { label: "Categorical", icon: Type, color: "hsl(var(--accent))" },
  boolean: { label: "Boolean", icon: ToggleLeft, color: "hsl(var(--accent))" },
  empty: { label: "Empty", icon: CircleSlash, color: "hsl(var(--muted-foreground))" },
};

function ColumnCard({ profile, compact }: { profile: ColumnProfile; compact: boolean }) {
  const meta = KIND_META[profile.kind];
  const Icon = meta.icon;
  const basis = useStdevBasis();
  const stdev = profile.numeric ? stdevOf(profile.numeric, basis) : null;
  const stdevText = stdev === null ? "n/a" : stdev.toFixed(2);
  const missingPct = profile.count > 0 ? Math.round((profile.missing / profile.count) * 100) : 0;

  const chartData = useMemo(() => {
    if (profile.numeric) return profile.numeric.histogram.map((b) => ({ name: b.bucket, value: b.count }));
    if (profile.categorical) return profile.categorical.topValues.map((v) => ({ name: v.value, value: v.count }));
    return [];
  }, [profile]);

  return (
    <div className="rounded-lg border border-studio-border bg-studio-panel p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="text-xs font-medium text-foreground truncate" title={profile.header}>
            {profile.header}
          </span>
        </div>
        <span className="text-[10px] text-muted-foreground shrink-0">{meta.label}</span>
      </div>

      {profile.kind !== "empty" && chartData.length > 0 && (
        <div style={{ height: compact ? 56 : 96 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 2, right: 2, bottom: compact ? 0 : 18, left: 2 }}>
              {!compact && (
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }}
                  interval={0}
                  angle={-30}
                  textAnchor="end"
                  height={30}
                />
              )}
              {!compact && <YAxis tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} width={24} />}
              <Tooltip
                cursor={{ fill: "hsl(var(--muted) / 0.4)" }}
                contentStyle={{
                  fontSize: 11,
                  background: "hsl(var(--studio-panel))",
                  border: "1px solid hsl(var(--studio-border))",
                  borderRadius: 6,
                }}
              />
              <Bar dataKey="value" radius={[3, 3, 0, 0]}>
                {chartData.map((_, i) => (
                  <Cell key={i} fill={meta.color} fillOpacity={0.75} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {compact ? (
        <div className="text-[10px] text-muted-foreground">
          {profile.numeric
            ? `mean ${profile.numeric.mean.toFixed(2)}`
            : profile.categorical
              ? `${profile.distinct} unique`
              : "no data"}
          {profile.missing > 0 && ` · ${missingPct}% missing`}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          <span>Count: {profile.count.toLocaleString()}</span>
          <span>Distinct: {profile.distinct.toLocaleString()}</span>
          <span>Missing: {profile.missing.toLocaleString()} ({missingPct}%)</span>
          {profile.numeric && <span>Std dev{basis === "sample" ? " (sample)" : ""}: {stdevText}</span>}
          {profile.numeric && <span>Min: {formatVal(profile.numeric.min)}</span>}
          {profile.numeric && <span>Max: {formatVal(profile.numeric.max)}</span>}
          {profile.numeric && <span>Mean: {formatVal(profile.numeric.mean)}</span>}
          {profile.numeric && <span>Median: {formatVal(profile.numeric.median)}</span>}
          {profile.categorical && profile.categorical.otherCount > 0 && (
            <span className="col-span-2">+{profile.categorical.otherCount.toLocaleString()} in other values</span>
          )}
        </div>
      )}
    </div>
  );
}

function formatVal(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function EDAPanel({
  headers,
  rows,
  mode,
  duckdbSource,
}: {
  headers: string[];
  rows: DataHubCell[][];
  mode: "quick" | "complete";
  /** A live DuckDB-backed source for the *full* dataset (see useDuckDbProfileSource) — when
   *  present, profiling upgrades from the passed-in preview sample to the whole dataset. Optional
   *  and purely additive: omitting it (or while it's still resolving) keeps today's exact
   *  preview-sample behavior, which stays the permanent fallback for the ~50 formats DuckDB can't
   *  read directly (images, PDFs, archives, ...). */
  duckdbSource?: DuckDbProfileSource | null;
}) {
  const sampleProfiles = useMemo(() => profileTable(headers, rows), [headers, rows]);
  const [fullProfiles, setFullProfiles] = useState<{ source: DuckDbProfileSource; profiles: ColumnProfile[] } | null>(null);

  useEffect(() => {
    if (!duckdbSource) return;
    let cancelled = false;
    profileDataset(duckdbSource)
      .then((profiles) => {
        if (!cancelled) setFullProfiles({ source: duckdbSource, profiles });
      })
      .catch(() => {
        // Leave fullProfiles alone — the sample-based profiles below remain the fallback.
      });
    return () => {
      cancelled = true;
    };
  }, [duckdbSource]);

  const usingFullProfile = duckdbSource && fullProfiles?.source === duckdbSource;
  const profiles = usingFullProfile ? fullProfiles.profiles : sampleProfiles;
  const isUpgrading = !!duckdbSource && !usingFullProfile;
  const compact = mode === "quick";
  const visibleProfiles = compact ? profiles.slice(0, 12) : profiles;

  if (headers.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-muted-foreground">
        No columns to analyze.
      </div>
    );
  }

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-3">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {usingFullProfile
            ? `Full dataset profiled across ${headers.length} columns`
            : `${rows.length.toLocaleString()} rows sampled across ${headers.length} columns`}
          {isUpgrading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground/60" aria-label="Profiling full dataset" />}
        </p>
        {profiles.some((p) => p.numeric) && !compact && <StdevBasisToggle />}
        {compact && profiles.length > 12 && (
          <p className="text-[10px] text-muted-foreground/70">Showing first 12 of {profiles.length} columns</p>
        )}
      </div>
      <motion.div
        className={`grid gap-3 ${compact ? "grid-cols-[repeat(auto-fill,minmax(180px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(280px,1fr))]"}`}
        initial="hidden"
        animate="show"
        variants={{ show: { transition: { staggerChildren: 0.03 } } }}
      >
        {visibleProfiles.map((profile) => (
          <motion.div
            key={profile.header}
            variants={{ hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0 } }}
            transition={{ duration: 0.2 }}
          >
            <ColumnCard profile={profile} compact={compact} />
          </motion.div>
        ))}
      </motion.div>
    </div>
  );
}
