"use client";
import { useEffect, useSyncExternalStore } from "react";
import { loadPipelineSettings, pipelineSettings, subscribePipelineSettings, type PipelineSettings } from "./settings";

/** The pipeline settings, kept current: loaded from this browser's storage on first use, and re-read whenever they are saved. */
export function usePipelineSettings(): PipelineSettings {
  useEffect(() => {
    void loadPipelineSettings();
  }, []);
  return useSyncExternalStore(subscribePipelineSettings, pipelineSettings, pipelineSettings);
}
