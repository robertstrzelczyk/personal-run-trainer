import type {
  Goal,
  Profile,
  RaceDistance,
  RaceEvent,
  RunFeedback,
  RunSource,
  RunSummary,
  Sex,
} from "./types";

export const BACKUP_VERSION = 1;

/** Plik większy niż to nawet nie jest parsowany (kopia z kilkoma tysiącami biegów to kilka MB). */
export const MAX_BACKUP_BYTES = 40 * 1024 * 1024;

const MAX_RUNS = 100_000;
const MAX_RACES = 500;
const MAX_VO2 = 20_000;
const MAX_FEEDBACK = 100_000;
const MAX_TRACK_POINTS = 500;
const MAX_TEXT = 2000;

const SEXES: Sex[] = ["male", "female"];
const GOALS: Goal[] = ["fitness", "5k", "10k", "half", "marathon"];
const RACE_DISTANCES: RaceDistance[] = ["5k", "10k", "half", "marathon"];
const SOURCES: RunSource[] = ["fit", "garmin", "demo"];
const SPORTS = ["running", "walking", "cycling"] as const;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface ValidBackup {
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

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function fail(what: string): never {
  throw new BackupError(`Nieprawidłowa kopia: ${what}.`);
}

function finite(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    fail(what);
  }
  return value;
}

function optionalFinite(
  record: Record<string, unknown>,
  key: string,
  what: string,
  min: number,
  max: number,
): number | undefined {
  return record[key] === undefined || record[key] === null
    ? undefined
    : finite(record[key], what, min, max);
}

function text(value: unknown, what: string, max = MAX_TEXT): string {
  if (typeof value !== "string" || value.length > max) fail(what);
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) fail(what);
  return value as T;
}

function day(value: unknown, what: string): string {
  const s = text(value, what, 10);
  if (!ISO_DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) fail(what);
  return s;
}

function instant(value: unknown, what: string): string {
  const s = text(value, what, 40);
  if (Number.isNaN(Date.parse(s))) fail(what);
  return s;
}

function safeKey(key: string, what: string): string {
  if (!key || key.length > 128 || FORBIDDEN_KEYS.has(key)) fail(what);
  return key;
}

function profileOf(value: unknown): Profile {
  if (!isRecord(value)) fail("brak profilu");
  const profile: Profile = {
    age: Math.round(finite(value.age, "wiek w profilu", 10, 100)),
    sex: oneOf(value.sex, SEXES, "płeć w profilu"),
    maxHr: Math.round(finite(value.maxHr, "tętno maksymalne", 100, 230)),
    restHr: Math.round(finite(value.restHr, "tętno spoczynkowe", 30, 100)),
    goal: oneOf(value.goal, GOALS, "cel w profilu"),
    daysPerWeek: Math.round(finite(value.daysPerWeek, "dni biegowe", 1, 7)),
  };
  if (value.deloadUntil !== undefined && value.deloadUntil !== null) {
    profile.deloadUntil = day(value.deloadUntil, "data deloadu");
  }
  const height = optionalFinite(value, "heightCm", "wzrost", 100, 250);
  if (height !== undefined) profile.heightCm = Math.round(height);
  const weight = optionalFinite(value, "weightKg", "waga", 25, 300);
  if (weight !== undefined) profile.weightKg = weight;
  const lat = optionalFinite(value, "lastLat", "szerokość geograficzna", -90, 90);
  const lon = optionalFinite(value, "lastLon", "długość geograficzna", -180, 180);
  if (lat !== undefined && lon !== undefined) {
    profile.lastLat = lat;
    profile.lastLon = lon;
  }
  return profile;
}

function runOf(value: unknown, index: number): RunSummary {
  const at = `aktywność ${index + 1}`;
  if (!isRecord(value)) fail(at);
  // Obiekt budowany z samych znanych pól: nieznane klucze z pliku nie trafiają do pamięci.
  const run = {} as RunSummary;
  run.id = safeKey(text(value.id, `${at}: id`, 128), `${at}: id`);
  run.source = oneOf(value.source, SOURCES, `${at}: źródło`);
  run.startTime = instant(value.startTime, `${at}: data startu`);
  run.distanceM = finite(value.distanceM, `${at}: dystans`, 0, 2_000_000);
  run.durationS = finite(value.durationS, `${at}: czas`, 0, 1_000_000);
  run.avgSpeed = finite(value.avgSpeed, `${at}: prędkość`, 0, 100);
  if (value.sport !== undefined) run.sport = oneOf(value.sport, SPORTS, `${at}: sport`);
  if (value.name !== undefined) run.name = text(value.name, `${at}: nazwa`, 300);
  for (const key of ["avgHr", "maxHr", "avgCadence", "ascentM", "decouplingPct"] as const) {
    if (value[key] !== undefined) run[key] = finite(value[key], `${at}: ${key}`, -100_000, 100_000);
  }
  if (value.track !== undefined) {
    if (!Array.isArray(value.track) || value.track.length > MAX_TRACK_POINTS) fail(`${at}: trasa`);
    run.track = value.track.map((point) => {
      if (!isRecord(point)) fail(`${at}: punkt trasy`);
      return {
        lat: finite(point.lat, `${at}: szerokość`, -90, 90),
        lon: finite(point.lon, `${at}: długość`, -180, 180),
      };
    });
  }
  if (value.hrHist !== undefined) {
    if (!isRecord(value.hrHist)) fail(`${at}: histogram tętna`);
    const hist: Record<string, number> = {};
    for (const [bpm, seconds] of Object.entries(value.hrHist)) {
      hist[safeKey(bpm, `${at}: histogram tętna`)] = finite(seconds, `${at}: histogram tętna`, 0, 1_000_000);
    }
    run.hrHist = hist;
  }
  if (value.best !== undefined) {
    if (!isRecord(value.best)) fail(`${at}: rekordy`);
    const best: Record<string, number> = {};
    for (const [meters, seconds] of Object.entries(value.best)) {
      best[safeKey(meters, `${at}: rekordy`)] = finite(seconds, `${at}: rekordy`, 0, 1_000_000);
    }
    run.best = best;
  }
  return run;
}

function raceOf(value: unknown, index: number): RaceEvent {
  const at = `start ${index + 1}`;
  if (!isRecord(value)) fail(at);
  const race: RaceEvent = {
    id: safeKey(text(value.id, `${at}: id`, 128), `${at}: id`),
    name: text(value.name, `${at}: nazwa`, 300),
    date: day(value.date, `${at}: data`),
    distance: oneOf(value.distance, RACE_DISTANCES, `${at}: dystans`),
    prepareForIt: value.prepareForIt === true,
  };
  const target = optionalFinite(value, "targetTimeS", `${at}: cel czasowy`, 60, 1_000_000);
  if (target !== undefined) race.targetTimeS = target;
  if (typeof value.notes === "string") race.notes = text(value.notes, `${at}: notatka`);
  return race;
}

function feedbackOf(value: unknown): Record<string, RunFeedback> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) fail("oceny aktywności");
  const entries = Object.entries(value);
  if (entries.length > MAX_FEEDBACK) fail("za dużo ocen aktywności");
  const out: Record<string, RunFeedback> = {};
  for (const [id, raw] of entries) {
    safeKey(id, "klucz oceny");
    if (!isRecord(raw)) fail("ocena aktywności");
    const item: RunFeedback = {};
    if (raw.rpe !== undefined) {
      item.rpe = Math.round(finite(raw.rpe, "RPE", 1, 5)) as RunFeedback["rpe"];
    }
    if (raw.note !== undefined) item.note = text(raw.note, "notatka do aktywności");
    out[id] = item;
  }
  return out;
}

/**
 * Sprawdza plik kopii zanim cokolwiek trafi do pamięci telefonu: typy, zakresy, rozmiary
 * i klucze, które mogłyby zepsuć obiekty (`__proto__`). Zwraca oczyszczoną kopię albo rzuca
 * `BackupError` z konkretnym powodem.
 */
export function validateBackup(input: unknown): ValidBackup {
  if (!isRecord(input)) fail("to nie jest plik kopii");
  const version = input.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) fail("wersja");
  if (version > BACKUP_VERSION) {
    throw new BackupError("Ta kopia pochodzi z nowszej wersji aplikacji. Zaktualizuj aplikację.");
  }
  if (!Array.isArray(input.runs)) fail("brak listy aktywności");
  if (input.runs.length > MAX_RUNS) fail("za dużo aktywności");
  const races = input.races === undefined || input.races === null ? [] : input.races;
  if (!Array.isArray(races) || races.length > MAX_RACES) fail("lista startów");
  const vo2Raw = input.vo2 === undefined || input.vo2 === null ? [] : input.vo2;
  if (!Array.isArray(vo2Raw) || vo2Raw.length > MAX_VO2) fail("lista VO2");

  const seen = new Set<string>();
  const runs = input.runs.map((item, index) => {
    const run = runOf(item, index);
    if (seen.has(run.id)) fail(`aktywność ${index + 1}: powtórzone id`);
    seen.add(run.id);
    return run;
  });

  return {
    version,
    exportedAt: typeof input.exportedAt === "string" ? input.exportedAt.slice(0, 40) : "",
    profile: profileOf(input.profile),
    runs,
    vo2: vo2Raw.map((item, index) => {
      if (!isRecord(item)) fail(`VO2 ${index + 1}`);
      return {
        date: day(item.date, `VO2 ${index + 1}: data`),
        value: finite(item.value, `VO2 ${index + 1}: wartość`, 10, 100),
      };
    }),
    races: races.map(raceOf),
    feedback: feedbackOf(input.feedback),
    lastSync:
      input.lastSync === undefined || input.lastSync === null
        ? null
        : instant(input.lastSync, "data synchronizacji"),
    autoSync: input.autoSync !== false,
    onboardingDone: input.onboardingDone === true,
  };
}
