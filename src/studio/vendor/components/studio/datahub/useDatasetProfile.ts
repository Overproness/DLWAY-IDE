"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { ColumnProfile } from "@/lib/dataHub/eda";
import { profileDataset } from "@/lib/dataHub/profile";
import { ANALYSIS_REVISION, detectQualityIssues, type QualityIssue } from "@/lib/dataHub/profile/qualityIssues";
import { computeCorrelations } from "@/lib/dataHub/profile/correlations";
import { getCachedProfile, putCachedProfile, type CachedProfile } from "@/lib/dataHub/profile/profileStore";
import { openProfileSession, readProfileIssueRows, type ProfileSession } from "@/lib/dataHub/profile/session";
import { useProfileCacheRevision } from "./useProfileCacheRevision";

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Preview, saved analysis and requested full analysis have independent loading states. */
export function useDatasetProfile(projectId: string | undefined, version: DatasetVersion | undefined, wantsPreview: boolean) {
  const key = version?.id;
  const cacheRevision = useProfileCacheRevision();
  const [saved, setSaved] = useState<{ key: string; result: CachedProfile | null } | null>(null);
  const [preview, setPreview] = useState<{ key: string; df: DataFrame } | null>(null);
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);
  const [activity, setActivity] = useState<{ key: string; stage: string } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string; kind: "preview" | "analysis" } | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const previewSession = useRef<ProfileSession | null>(null);
  const analysisSession = useRef<ProfileSession | null>(null);
  const analysisController = useRef<AbortController | null>(null);
  const cacheReady = !!key && saved?.key === key;
  const result = saved && saved.key === key ? saved.result : null;
  const previewDf = preview && preview.key === key ? preview.df : result?.preview ?? null;

  useEffect(() => {
    if (!key || !version?.primaryAssetPath) return;
    let cancelled = false;
    void getCachedProfile(key, version.primaryAssetPath).catch(() => null).then((cached) => {
      if (!cancelled) setSaved((current) => current?.key === key && current.result && !cached ? current : { key, result: cached });
    });
    return () => { cancelled = true; };
  }, [key, version?.primaryAssetPath, projectId, cacheRevision]);

  useEffect(() => {
    return () => {
      analysisController.current?.abort();
      const sessions = [previewSession.current, analysisSession.current];
      previewSession.current = null;
      analysisSession.current = null;
      for (const session of sessions) void session?.close();
    };
  }, [key, projectId]);

  useEffect(() => {
    if (!wantsPreview || !cacheReady || previewDf || !projectId || !version || !key) return;
    const controller = new AbortController();
    let session: ProfileSession | null = null;
    void (async () => {
      setPreviewBusy(key);
      setFailure(null);
      try {
        session = await openProfileSession(projectId, version, false, controller.signal);
        controller.signal.throwIfAborted();
        previewSession.current = session;
        setPreview({ key, df: session.sampleDf });
      } catch (error) {
        if (!controller.signal.aborted) setFailure({ key, message: messageOf(error), kind: "preview" });
      } finally {
        if (controller.signal.aborted) void session?.close();
        else setPreviewBusy(null);
      }
    })();
    return () => controller.abort();
  }, [wantsPreview, cacheReady, previewDf, projectId, version, key, previewAttempt]);

  const runProfile = useCallback(async (force = false) => {
    if (!projectId || !version?.primaryAssetPath || !key || analysisController.current && !analysisController.current.signal.aborted) return;
    const controller = new AbortController();
    analysisController.current = controller;
    setFailure(null);
    setActivity({ key, stage: "Preparing dataset…" });
    try {
      const previous = analysisSession.current;
      analysisSession.current = null;
      await previous?.close();
      const session = await openProfileSession(projectId, version, true, controller.signal);
      if (controller.signal.aborted) {
        void session.close();
        return;
      }
      analysisSession.current = session;
      setPreview({ key, df: session.sampleDf });
      if (!session.source) throw new Error("The full dataset could not be resolved.");
      setActivity({ key, stage: "Computing column statistics…" });
      const profiles = !force && result ? result.profiles : await profileDataset(session.source);
      controller.signal.throwIfAborted();
      const computedAt = Date.now();
      setSaved({ key, result: { versionId: key, assetPath: version.primaryAssetPath, profiles, computedAt, preview: session.sampleDf } });
      setActivity({ key, stage: "Checking data quality…" });
      const qualityIssues = await detectQualityIssues(session.source, profiles);
      controller.signal.throwIfAborted();
      setActivity({ key, stage: "Computing correlations…" });
      const correlations = await computeCorrelations(session.source, profiles);
      controller.signal.throwIfAborted();
      const analysis = { qualityIssues, correlations, revision: ANALYSIS_REVISION };
      // Bound durable previews for unusually wide tables. Complete statistics are always saved.
      const cachedPreview = session.sampleDf.columns.length * session.sampleDf.rowCount <= 50_000 ? session.sampleDf : undefined;
      await putCachedProfile(key, version.primaryAssetPath, profiles, { analysis, preview: cachedPreview });
      controller.signal.throwIfAborted();
      setSaved({ key, result: { versionId: key, assetPath: version.primaryAssetPath, profiles, computedAt, analysis, preview: cachedPreview } });
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ key, message: messageOf(error), kind: "analysis" });
    } finally {
      if (!controller.signal.aborted) setActivity(null);
      if (analysisController.current === controller) analysisController.current = null;
    }
  }, [projectId, version, key, result]);

  const readIssueRows = useCallback(async (issue: QualityIssue, profile: ColumnProfile | null) => {
    if (!projectId || !version) throw new Error("No active dataset.");
    let session = analysisSession.current;
    if (!session?.source) {
      const controller = new AbortController();
      analysisController.current = controller;
      try {
        session = await openProfileSession(projectId, version, true, controller.signal);
        if (controller.signal.aborted) {
          void session.close();
          controller.signal.throwIfAborted();
        }
        analysisSession.current = session;
      } finally {
        if (analysisController.current === controller) analysisController.current = null;
      }
    }
    if (!session.source) throw new Error("Dataset rows could not be resolved.");
    return readProfileIssueRows(session.source, issue, profile);
  }, [projectId, version]);

  return {
    result,
    preview: previewDf,
    loading: !!key && wantsPreview && !previewDf && (!cacheReady || previewBusy === key) && failure?.key !== key,
    profiling: !!key && activity?.key === key,
    stage: activity && activity.key === key ? activity.stage : null,
    error: failure?.key === key ? failure : null,
    runProfile,
    readIssueRows,
    retryPreview: () => { setFailure(null); setPreviewAttempt((attempt) => attempt + 1); },
  };
}
