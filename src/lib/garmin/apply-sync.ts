import type { EnergySnapshot } from "../energy/model";
import type { Profile, RunSummary } from "../types";
import { syncGarmin, type SyncCheckpoint, type SyncProgress, type SyncResult } from "./client";

export const AUTO_SYNC_HOURS = 6;
export const AUTO_SYNC_MS = AUTO_SYNC_HOURS * 60 * 60 * 1000;
/** Po niepełnym syncu (429 / błędy) próbuj ponownie szybciej. */
export const INCOMPLETE_SYNC_RETRY_MS = 30 * 60 * 1000;

export function shouldAutoSync(lastSync: string | null, enabled: boolean): boolean {
  if (!enabled) return false;
  if (!lastSync) return true;
  const age = Date.now() - new Date(lastSync).getTime();
  return Number.isFinite(age) && age >= AUTO_SYNC_MS;
}

export function isSyncComplete(result: SyncResult): boolean {
  return result.failed === 0 && !result.incomplete;
}

/** `days <= 0` to cała historia, czyli większy zakres niż każdy skończony. */
export function coversPending(days: number, pendingDays: number): boolean {
  const span = (n: number) => (n <= 0 ? Infinity : n);
  return span(days) >= span(pendingDays);
}

/** Zakres, dla którego niepełny sync warto wznawiać sam (krótkie auto-synce nie). */
export function isLongSyncRange(days: number): boolean {
  return days <= 0 || days > 90;
}

/** Niepełny sync (429, pominięte okna) wznawia się sam po `INCOMPLETE_SYNC_RETRY_MS`. */
export function shouldResumeSync(
  pending: { days: number; at: string } | null,
  enabled: boolean,
  now = Date.now(),
): boolean {
  if (!enabled || !pending) return false;
  const age = now - new Date(pending.at).getTime();
  return Number.isFinite(age) && age >= INCOMPLETE_SYNC_RETRY_MS;
}

/** Nowe aktywności na wierzch, bez duplikatów po id, od najnowszej. */
export function mergeRunsById(incoming: RunSummary[], existing: RunSummary[]): RunSummary[] {
  const ids = new Set(incoming.map((r) => r.id));
  return [...incoming, ...existing.filter((r) => !ids.has(r.id))].sort(
    (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime(),
  );
}

export function mergeSyncIntoState(
  result: SyncResult,
  current: {
    profile: Profile;
    runs: RunSummary[];
    vo2: Array<{ date: string; value: number }>;
    lastSync: string | null;
  },
): {
  profile: Profile;
  runs: RunSummary[];
  vo2: Array<{ date: string; value: number }>;
  lastSync: string | null;
  ignoredIds: string[];
} {
  let profile = { ...current.profile };
  if (result.maxHr || result.restHr) {
    profile = {
      ...profile,
      maxHr: result.maxHr ?? profile.maxHr,
      restHr: result.restHr ?? profile.restHr,
    };
  }

  const runs = mergeRunsById(result.runs, current.runs);

  let vo2 = current.vo2;
  if (result.vo2.length) {
    const map = new Map(current.vo2.map((v) => [v.date, v.value]));
    for (const v of result.vo2) map.set(v.date, v.value);
    vo2 = [...map.entries()].map(([date, value]) => ({ date, value }));
  }

  // Pełny sukces → bump lastSync; partial/429 → zostaw poprzedni (auto-retry).
  const lastSync = isSyncComplete(result) ? new Date().toISOString() : current.lastSync;

  return {
    profile,
    runs,
    vo2,
    lastSync,
    ignoredIds: result.ignoredIds ?? [],
  };
}

export async function runGarminSync(options: {
  apiKey: string;
  days: number;
  known: Array<{ id: string; startTime: string }>;
  ignoredIds?: string[];
  onProgress?: (p: SyncProgress) => void;
  onCheckpoint?: (batch: SyncCheckpoint) => void | Promise<void>;
  previousEnergy?: EnergySnapshot | null;
}): Promise<SyncResult> {
  return syncGarmin({
    apiKey: options.apiKey,
    days: options.days,
    known: options.known,
    ignoredIds: options.ignoredIds ?? [],
    previousEnergy: options.previousEnergy ?? null,
    onProgress: options.onProgress ?? (() => {}),
    onCheckpoint: options.onCheckpoint,
  });
}
