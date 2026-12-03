"use client";

import { create } from "zustand";
import { JOB_LOG_RING_SIZE } from "./types";
import type { Job, JobKind, JobLogEntry } from "./types";

export interface EnqueueInput {
  /** Caller-supplied id for idempotent re-enqueue (e.g. a retry); default: generated. */
  id?: string;
  projectId: string;
  kind: JobKind;
  title: string;
  input: unknown;
  priority?: number;
}

interface JobStoreState {
  jobs: Record<string, Job>;
  /** Insertion order — stable UI listing independent of update churn. */
  jobOrder: string[];

  enqueue(input: EnqueueInput): Job;
  updateJob(id: string, patch: Partial<Omit<Job, "id" | "logs">>): void;
  appendLog(id: string, level: JobLogEntry["level"], message: string): void;
  removeJob(id: string): void;
  /** Merges jobs loaded from IDB at boot without disturbing anything already in memory. */
  hydrate(jobs: Job[]): void;
}

function genId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `job-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const useJobStore = create<JobStoreState>()((set) => ({
  jobs: {},
  jobOrder: [],

  enqueue(input) {
    const id = input.id ?? genId();
    const now = Date.now();
    let created: Job = {
      id,
      projectId: input.projectId,
      kind: input.kind,
      title: input.title,
      state: "queued",
      priority: input.priority ?? 0,
      progress: { unit: "steps", done: 0 },
      attempts: 0,
      logs: [],
      input: input.input,
      createdAt: now,
      updatedAt: now,
    };
    set((s) => {
      const isNew = !(id in s.jobs);
      if (!isNew) created = s.jobs[id]; // id collision: leave the existing job's identity alone
      return {
        jobs: isNew ? { ...s.jobs, [id]: created } : s.jobs,
        jobOrder: isNew ? [...s.jobOrder, id] : s.jobOrder,
      };
    });
    return created;
  },

  updateJob(id, patch) {
    set((s) => {
      const existing = s.jobs[id];
      if (!existing) return s;
      return { jobs: { ...s.jobs, [id]: { ...existing, ...patch, updatedAt: Date.now() } } };
    });
  },

  appendLog(id, level, message) {
    set((s) => {
      const existing = s.jobs[id];
      if (!existing) return s;
      const logs = [...existing.logs, { timestamp: Date.now(), level, message }];
      if (logs.length > JOB_LOG_RING_SIZE) logs.splice(0, logs.length - JOB_LOG_RING_SIZE);
      return { jobs: { ...s.jobs, [id]: { ...existing, logs } } };
    });
  },

  removeJob(id) {
    set((s) => {
      if (!(id in s.jobs)) return s;
      const jobs = { ...s.jobs };
      delete jobs[id];
      return { jobs, jobOrder: s.jobOrder.filter((x) => x !== id) };
    });
  },

  hydrate(jobs) {
    if (jobs.length === 0) return;
    set((s) => {
      const nextJobs = { ...s.jobs };
      const nextOrder = [...s.jobOrder];
      for (const job of jobs) {
        if (job.id in nextJobs) continue; // in-memory state (this session's own) wins
        nextJobs[job.id] = job;
        nextOrder.push(job.id);
      }
      return { jobs: nextJobs, jobOrder: nextOrder };
    });
  },
}));

export function selectJobsForProject(state: { jobs: Record<string, Job>; jobOrder: string[] }, projectId: string): Job[] {
  return state.jobOrder.map((id) => state.jobs[id]).filter((j): j is Job => !!j && j.projectId === projectId);
}
