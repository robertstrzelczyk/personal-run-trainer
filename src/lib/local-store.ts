import AsyncStorage from "@react-native-async-storage/async-storage";
import { BACKUP_VERSION, validateBackup } from "./backup-validate";
import type { EnergySnapshot } from "./energy/model";
import type { Profile, RaceEvent, RunFeedback, RunSummary } from "./types";

const KEYS = {
  profile: "app.profile",
  runs: "app.runs",
  vo2: "app.vo2",
  lastSync: "app.lastSync",
  autoSync: "app.autoSync",
  races: "app.races",
  feedback: "app.runFeedback",
  onboardingDone: "app.onboardingDone",
  ignoredActivities: "app.ignoredActivities",
  runsIndex: "app.runs.index",
  pendingSync: "app.pendingSync",
  energy: "app.energy",
} as const;

/**
 * Aktywności leżą w osobnych kluczach na rok. Jedna wartość z całą historią (tysiące
 * aktywności) przekraczała limit odczytu pojedynczego wiersza AsyncStorage na Androidzie.
 */
const RUNS_SHARD_PREFIX = "app.runs.y.";
const RUNS_STORE_VERSION = 2;

interface RunsIndex {
  version: number;
  shards: string[];
}

/** Ostatnio zapisana treść shardu — nie przepisujemy tego, co się nie zmieniło. */
const writtenShards = new Map<string, string>();

/** Pełne track/hrHist tylko dla ostatnich N dni — starsze bez GPS/hist (limit AsyncStorage). */
const DETAIL_RETENTION_DAYS = 90;

export { BACKUP_VERSION };

export interface LocalBackup {
  version: number;
  exportedAt: string;
  profile: Profile;
  runs: RunSummary[];
  vo2: Array<{ date: string; value: number }>;
  races: RaceEvent[];
  feedback: Record<string, RunFeedback>;
  lastSync: string | null;
  autoSync: boolean;
  onboardingDone?: boolean;
}

async function readJson<T>(key: string): Promise<T | null> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function shardOf(run: RunSummary): string {
  const year = typeof run.startTime === "string" ? run.startTime.slice(0, 4) : "";
  return /^\d{4}$/.test(year) ? year : "0000";
}

export async function loadLocalRuns(): Promise<RunSummary[]> {
  const index = await readJson<RunsIndex>(KEYS.runsIndex);
  if (index?.version === RUNS_STORE_VERSION && Array.isArray(index.shards)) {
    const parts = await Promise.all(
      index.shards.map((year) => readJson<RunSummary[]>(RUNS_SHARD_PREFIX + year)),
    );
    return parts.flatMap((part) => (Array.isArray(part) ? part : []));
  }
  // Zapis sprzed shardowania: jedna wartość. Przy najbliższym zapisie przechodzi na shardy.
  const legacy = await readJson<RunSummary[]>(KEYS.runs);
  return Array.isArray(legacy) ? legacy : [];
}

export async function loadLocalState(): Promise<{
  profile: Profile | null;
  runs: RunSummary[];
  vo2: Array<{ date: string; value: number }>;
  lastSync: string | null;
  autoSync: boolean;
  races: RaceEvent[];
  feedback: Record<string, RunFeedback>;
  onboardingDone: boolean;
  energy: EnergySnapshot | null;
}> {
  const [profile, runs, vo2, lastSync, autoSyncRaw, races, feedback, onboardingRaw, energy] =
    await Promise.all([
      readJson<Profile>(KEYS.profile),
      loadLocalRuns(),
      readJson<Array<{ date: string; value: number }>>(KEYS.vo2),
      AsyncStorage.getItem(KEYS.lastSync),
      AsyncStorage.getItem(KEYS.autoSync),
      readJson<RaceEvent[]>(KEYS.races),
      readJson<Record<string, RunFeedback>>(KEYS.feedback),
      AsyncStorage.getItem(KEYS.onboardingDone),
      readJson<EnergySnapshot>(KEYS.energy),
    ]);
  return {
    profile,
    runs: runs ?? [],
    vo2: vo2 ?? [],
    lastSync,
    autoSync: autoSyncRaw !== "0",
    races: races ?? [],
    feedback: feedback ?? {},
    onboardingDone: onboardingRaw === "1",
    energy,
  };
}

export async function saveLocalEnergy(snapshot: EnergySnapshot) {
  await AsyncStorage.setItem(KEYS.energy, JSON.stringify(snapshot));
}

/** Dane z Garmina (waga, tętno, kalorie) znikają z telefonu razem z kluczem. */
export async function clearLocalEnergy() {
  await AsyncStorage.removeItem(KEYS.energy);
}

export async function saveLocalProfile(profile: Profile) {
  await AsyncStorage.setItem(KEYS.profile, JSON.stringify(profile));
}

function stripHeavyFields(runs: RunSummary[]): RunSummary[] {
  const cutoff = Date.now() - DETAIL_RETENTION_DAYS * 86_400_000;
  return runs.map((r) => {
    if (new Date(r.startTime).getTime() >= cutoff) return r;
    if (!r.track && !r.hrHist) return r;
    const { track: _t, hrHist: _h, ...rest } = r;
    return rest;
  });
}

export async function saveLocalRuns(runs: RunSummary[]) {
  const payload = stripHeavyFields(runs);
  const byYear = new Map<string, RunSummary[]>();
  for (const run of payload) {
    const year = shardOf(run);
    const bucket = byYear.get(year);
    if (bucket) bucket.push(run);
    else byYear.set(year, [run]);
  }

  const previous = await readJson<RunsIndex>(KEYS.runsIndex);
  const years = [...byYear.keys()].sort().reverse();

  for (const year of years) {
    const key = RUNS_SHARD_PREFIX + year;
    const bucket = byYear.get(year) ?? [];
    const json = JSON.stringify(bucket);
    // Pamięć podręczna liczy się tylko, gdy zapis potwierdza indeks — po wyczyszczeniu
    // magazynu z zewnątrz wszystko zapisze się od nowa.
    const known = previous?.shards.includes(year) && writtenShards.get(key) === json;
    if (known) continue;
    try {
      await AsyncStorage.setItem(key, json);
      writtenShards.set(key, json);
    } catch {
      // Awaryjnie: bez track/hrHist w ogóle
      const bare = bucket.map(({ track: _t, hrHist: _h, ...rest }) => rest);
      const bareJson = JSON.stringify(bare);
      await AsyncStorage.setItem(key, bareJson);
      writtenShards.set(key, bareJson);
    }
  }

  const index: RunsIndex = { version: RUNS_STORE_VERSION, shards: years };
  await AsyncStorage.setItem(KEYS.runsIndex, JSON.stringify(index));

  // Sprzątanie dopiero po zapisie indeksu: przerwanie w środku nie gubi danych.
  const stale = (previous?.shards ?? [])
    .filter((year) => !byYear.has(year))
    .map((year) => RUNS_SHARD_PREFIX + year);
  for (const key of stale) writtenShards.delete(key);
  await AsyncStorage.multiRemove([...stale, KEYS.runs]);
}

/** Dokąd sync dojdzie przy kolejnym uruchomieniu, gdy poprzedni skończył się niepełny. */
export interface PendingSync {
  /** 0 = cała historia */
  days: number;
  /** ISO czasu ostatniej próby */
  at: string;
}

export async function loadPendingSync(): Promise<PendingSync | null> {
  const value = await readJson<PendingSync>(KEYS.pendingSync);
  if (!value || typeof value.days !== "number" || typeof value.at !== "string") return null;
  return value;
}

export async function savePendingSync(value: PendingSync) {
  await AsyncStorage.setItem(KEYS.pendingSync, JSON.stringify(value));
}

export async function clearPendingSync() {
  await AsyncStorage.removeItem(KEYS.pendingSync);
}

export async function loadIgnoredActivityIds(): Promise<string[]> {
  return (await readJson<string[]>(KEYS.ignoredActivities)) ?? [];
}

export async function saveIgnoredActivityIds(ids: string[]) {
  const unique = [...new Set(ids)].slice(0, 5000);
  await AsyncStorage.setItem(KEYS.ignoredActivities, JSON.stringify(unique));
}

export async function clearLocalLastSync() {
  await AsyncStorage.removeItem(KEYS.lastSync);
}

export async function saveLocalVo2(vo2: Array<{ date: string; value: number }>) {
  await AsyncStorage.setItem(KEYS.vo2, JSON.stringify(vo2));
}

export async function saveLocalLastSync(iso: string) {
  await AsyncStorage.setItem(KEYS.lastSync, iso);
}

export async function saveLocalAutoSync(enabled: boolean) {
  await AsyncStorage.setItem(KEYS.autoSync, enabled ? "1" : "0");
}

export async function saveLocalRaces(races: RaceEvent[]) {
  await AsyncStorage.setItem(KEYS.races, JSON.stringify(races));
}

export async function saveLocalFeedback(feedback: Record<string, RunFeedback>) {
  await AsyncStorage.setItem(KEYS.feedback, JSON.stringify(feedback));
}

export async function saveOnboardingDone(done: boolean) {
  await AsyncStorage.setItem(KEYS.onboardingDone, done ? "1" : "0");
}

export async function buildLocalBackup(): Promise<LocalBackup> {
  const state = await loadLocalState();
  return {
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    profile: state.profile ?? {
      age: 35,
      sex: "male",
      maxHr: 185,
      restHr: 55,
      goal: "fitness",
      daysPerWeek: 4,
    },
    runs: state.runs,
    vo2: state.vo2,
    races: state.races,
    feedback: state.feedback,
    lastSync: state.lastSync,
    autoSync: state.autoSync,
    onboardingDone: state.onboardingDone,
  };
}

export async function applyLocalBackup(input: unknown): Promise<void> {
  // Plik z zewnątrz: najpierw walidacja, dopiero potem zapis do pamięci.
  const backup = validateBackup(input);
  await Promise.all([
    saveLocalProfile(backup.profile),
    saveLocalRuns(backup.runs),
    saveLocalVo2(backup.vo2 ?? []),
    saveLocalRaces(backup.races ?? []),
    saveLocalFeedback(backup.feedback ?? {}),
    saveLocalAutoSync(backup.autoSync !== false),
    backup.lastSync ? saveLocalLastSync(backup.lastSync) : clearLocalLastSync(),
    saveOnboardingDone(backup.onboardingDone === true),
  ]);
}
