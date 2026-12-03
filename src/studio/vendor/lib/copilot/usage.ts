import type { CostTrackingSettings, DailyUsage, UsageTotals } from "./types";
import { estimateCostUsd } from "./models";

const USAGE_KEY = "studio:copilotUsageV2";
const RPM_WINDOW_MS = 60_000;

interface UsageStore {
  days: Record<string, DailyUsage>;
  /** Rolling window of API-request timestamps, for the RPM limiter. */
  requestTimestamps: number[];
}

function emptyDay(date: string): DailyUsage {
  return {
    date,
    turns: 0,
    apiRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCostUsd: 0,
  };
}

function readStore(): UsageStore {
  try {
    const parsed = JSON.parse(localStorage.getItem(USAGE_KEY) || "{}");
    return {
      days: parsed.days && typeof parsed.days === "object" ? parsed.days : {},
      requestTimestamps: Array.isArray(parsed.requestTimestamps) ? parsed.requestTimestamps : [],
    };
  } catch {
    return { days: {}, requestTimestamps: [] };
  }
}

function writeStore(store: UsageStore): void {
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(store));
  } catch {
    /* quota */
  }
}

export function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function monthKeyOf(date: string): string {
  return date.slice(0, 7);
}

/** Call once per loop iteration (one API request), for RPM accounting. */
export function recordApiRequest(): void {
  const store = readStore();
  const now = Date.now();
  store.requestTimestamps = [...store.requestTimestamps.filter((ts) => now - ts < RPM_WINDOW_MS), now];
  const date = todayKey();
  const day = store.days[date] ?? emptyDay(date);
  day.apiRequests += 1;
  store.days[date] = day;
  writeStore(store);
}

/** Call once per completed agent turn with the turn's aggregate usage, and its cost where the turn knows better than the model's list price. */
export function recordTurnUsage(model: string, usage: UsageTotals, costUsd?: number): void {
  const store = readStore();
  const date = todayKey();
  const day = store.days[date] ?? emptyDay(date);
  day.turns += 1;
  day.inputTokens += usage.inputTokens;
  day.outputTokens += usage.outputTokens;
  day.cacheReadTokens += usage.cacheReadTokens;
  day.cacheWriteTokens += usage.cacheWriteTokens;
  day.estimatedCostUsd += costUsd ?? estimateCostUsd(usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, model);
  store.days[date] = day;
  writeStore(store);
}

export function getDailyUsage(date: string = todayKey()): DailyUsage {
  return readStore().days[date] ?? emptyDay(date);
}

export function getMonthlyUsageUsd(month: string = monthKeyOf(todayKey())): number {
  const store = readStore();
  return Object.values(store.days)
    .filter((d) => monthKeyOf(d.date) === month)
    .reduce((sum, d) => sum + d.estimatedCostUsd, 0);
}

export function getRequestsInLastMinute(): number {
  const store = readStore();
  const now = Date.now();
  return store.requestTimestamps.filter((ts) => now - ts < RPM_WINDOW_MS).length;
}

export function checkRpmLimit(requestsPerMinute: number): string | null {
  const rpm = Math.max(1, requestsPerMinute || 1);
  if (getRequestsInLastMinute() >= rpm) {
    return `Copilot rate limit reached (${rpm} requests/minute). Wait a moment or raise the limit in Settings.`;
  }
  return null;
}

export function checkDailyTurnLimit(dailyMessageLimit: number): string | null {
  const limit = Math.max(1, dailyMessageLimit || 1);
  if (getDailyUsage().turns >= limit) {
    return `Copilot daily turn limit reached (${limit}). Raise the limit in Settings to continue.`;
  }
  return null;
}

export interface BudgetStatus {
  blocked: boolean;
  message?: string;
  warning?: string;
}

/** Hard-stops at 100% of either budget, warns at costTracking.warningThreshold%. */
export function checkBudget(costTracking: CostTrackingSettings): BudgetStatus {
  const daily = getDailyUsage();
  const monthly = getMonthlyUsageUsd();
  const { dailyBudget, monthlyBudget, warningThreshold } = costTracking;

  if (dailyBudget !== null && daily.estimatedCostUsd >= dailyBudget) {
    return { blocked: true, message: `Daily budget of $${dailyBudget.toFixed(2)} reached. Adjust it in Settings.` };
  }
  if (monthlyBudget !== null && monthly >= monthlyBudget) {
    return { blocked: true, message: `Monthly budget of $${monthlyBudget.toFixed(2)} reached. Adjust it in Settings.` };
  }

  const pct = Math.max(0, Math.min(100, warningThreshold || 80)) / 100;
  if (dailyBudget !== null && daily.estimatedCostUsd >= dailyBudget * pct) {
    return {
      blocked: false,
      warning: `Approaching daily budget: $${daily.estimatedCostUsd.toFixed(2)} of $${dailyBudget.toFixed(2)}.`,
    };
  }
  if (monthlyBudget !== null && monthly >= monthlyBudget * pct) {
    return {
      blocked: false,
      warning: `Approaching monthly budget: $${monthly.toFixed(2)} of $${monthlyBudget.toFixed(2)}.`,
    };
  }
  return { blocked: false };
}
