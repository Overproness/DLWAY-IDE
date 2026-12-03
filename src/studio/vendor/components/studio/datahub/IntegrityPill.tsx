"use client";

// The score of a version's last integrity scan (M8), where a version is listed. Nothing is scanned from here: a version with no scan shows no pill.

import { useEffect, useState } from "react";
import { getActiveProject } from "@/lib/project-store";
import { storedScan, subscribeScans } from "@/lib/dataHub/integrity/versionScan";
import { Tag } from "./ui/hub";

export const scoreTone = (score: number) => (score >= 90 ? "success" : score >= 70 ? "accent" : score >= 50 ? "warn" : "danger") as "success" | "accent" | "warn" | "danger";

export function IntegrityPill({ versionId, onClick }: { versionId: string; onClick?: () => void }) {
  const [score, setScore] = useState<{ versionId: string; value: number; headline: string } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => subscribeScans(() => setTick((value) => value + 1)), []);
  useEffect(() => {
    let live = true;
    const projectId = getActiveProject()?.id;
    if (!projectId) return;
    void storedScan(projectId, versionId)
      .then((scan) => live && setScore(scan ? { versionId, value: scan.report.score, headline: scan.report.headline } : null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [versionId, tick]);
  if (!score || score.versionId !== versionId) return null;
  const tag = (
    <Tag tone={scoreTone(score.value)} filled title={score.headline}>
      Integrity {score.value}
    </Tag>
  );
  return onClick ? (
    <button type="button" className="ml-1.5" onClick={onClick} aria-label={`Integrity ${score.value}: open the Health tab`}>
      {tag}
    </button>
  ) : (
    tag
  );
}
