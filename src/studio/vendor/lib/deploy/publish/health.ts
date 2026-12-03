// Is what was just published actually up? Sending files to a Space or to GitHub Pages is not the same as the page working: a Space can fail to build, and Pages can fail to deploy, minutes
// after the upload went through. For the places that have a service behind them this asks that service (the Hugging Face and GitHub APIs, which a page may call), and says one of four things:
//
//   healthy    the place says it is running / built
//   pending    it is still building or starting: ask again
//   unhealthy  it says it failed (a build error, a runtime error, a stopped or paused Space): the reason is its own
//   unknown    there is nothing to ask (a repository, a folder), or the question itself could not be answered (offline, rate limited) — never a reason to take anything down
//
// Only "unhealthy" is a verdict. A question that could not be answered is not one.

import type { Destination } from "./run";

export type HealthState = "healthy" | "pending" | "unhealthy" | "unknown";
export interface Health {
  state: HealthState;
  /** What the place said, in words. */
  detail: string;
}

export interface HealthTarget {
  /** "owner/name" of the Space or repository. */
  target: string;
  url: string;
}

export interface HealthOptions {
  /** A token of the account that published (sent as a bearer: a private Space or repository needs it). */
  token?: string | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/** Hugging Face's own stage names for a Space. */
const SPACE_HEALTHY = new Set(["RUNNING"]);
const SPACE_PENDING = new Set(["BUILDING", "APP_STARTING", "RUNNING_BUILDING", "RUNNING_APP_STARTING", "RUNNING_UPDATING"]);
const SPACE_FAILED: Record<string, string> = {
  BUILD_ERROR: "the Space failed to build",
  RUNTIME_ERROR: "the Space crashed while running",
  CONFIG_ERROR: "the Space's configuration is wrong",
  NO_APP_FILE: "the Space has no app file",
  STOPPED: "the Space is stopped",
  PAUSED: "the Space is paused",
  DELETING: "the Space is being deleted",
};

/** The places with a service that can say whether the thing is up. */
export function hasServiceToAsk(destination: Destination): boolean {
  return destination === "huggingface-space" || destination === "huggingface-app" || destination === "github-pages";
}

async function getJson(url: string, options: HealthOptions): Promise<{ ok: boolean; status: number; body: unknown }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
    signal: options.signal,
  });
  return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
}

export async function checkHealth(destination: Destination, published: HealthTarget, options: HealthOptions = {}): Promise<Health> {
  if (!hasServiceToAsk(destination)) return { state: "unknown", detail: "There is no running service to ask about this place; the files are there." };
  try {
    if (destination === "github-pages") {
      const answer = await getJson(`https://api.github.com/repos/${published.target}/pages/builds/latest`, options);
      if (answer.status === 404) return { state: "pending", detail: "GitHub has not started building the site yet." };
      if (!answer.ok) return { state: "unknown", detail: `GitHub answered ${answer.status} when asked.` };
      const build = answer.body as { status?: string; error?: { message?: string | null } } | null;
      if (build?.status === "built") return { state: "healthy", detail: "GitHub Pages built the site." };
      if (build?.status === "errored") return { state: "unhealthy", detail: `GitHub Pages failed to build the site${build.error?.message ? `: ${build.error.message}` : ""}.` };
      return { state: "pending", detail: `GitHub Pages is ${build?.status ?? "working on it"}.` };
    }
    const answer = await getJson(`https://huggingface.co/api/spaces/${published.target}`, options);
    if (answer.status === 404) return { state: "unhealthy", detail: "The Space is not there." };
    if (!answer.ok) return { state: "unknown", detail: `Hugging Face answered ${answer.status} when asked.` };
    const stage = (answer.body as { runtime?: { stage?: string; errorMessage?: string | null } } | null)?.runtime;
    if (!stage?.stage) return { state: "unknown", detail: "Hugging Face did not say what state the Space is in." };
    if (SPACE_HEALTHY.has(stage.stage)) return { state: "healthy", detail: "The Space is running." };
    if (SPACE_PENDING.has(stage.stage)) return { state: "pending", detail: `The Space is ${stage.stage.toLowerCase().replaceAll("_", " ")}.` };
    if (stage.stage in SPACE_FAILED) return { state: "unhealthy", detail: `${SPACE_FAILED[stage.stage][0].toUpperCase()}${SPACE_FAILED[stage.stage].slice(1)}${stage.errorMessage ? `: ${stage.errorMessage}` : ""}.` };
    // A Space with no visitors for a while sleeps and wakes on the next request: that is the normal state of a free one.
    if (stage.stage === "SLEEPING") return { state: "healthy", detail: "The Space is asleep and wakes when someone opens it." };
    return { state: "unknown", detail: `The Space is in state ${stage.stage}.` };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { state: "unknown", detail: `Could not ask: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export interface WaitOptions extends HealthOptions {
  /** How long to keep asking while it is pending. */
  timeoutMs: number;
  intervalMs?: number;
  /** Test seam: wait this long. */
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (message: string) => void;
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

/** Asks until the place gives a verdict, or the time is up (then it is still "pending": slow, not broken). */
export async function waitUntilHealthy(destination: Destination, published: HealthTarget, options: WaitOptions): Promise<Health> {
  const interval = options.intervalMs ?? 5000;
  const sleep = options.sleep ?? ((ms: number) => wait(ms, options.signal));
  const checks = Math.max(1, Math.floor(options.timeoutMs / interval) + 1);
  let last: Health = { state: "pending", detail: "" };
  for (let i = 0; i < checks; i++) {
    last = await checkHealth(destination, published, options);
    if (last.state !== "pending") return last;
    if (i === checks - 1) break;
    options.onProgress?.(`${last.detail} Checking again…`);
    await sleep(interval);
  }
  return { state: "pending", detail: `${last.detail} It had not finished when the wait ran out.` };
}
