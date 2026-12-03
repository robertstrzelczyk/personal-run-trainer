import type { Profile, Sex } from "../types";

/** Dzień bez treningu: BMR × ten współczynnik (lekka aktywność życia, bez jednostki). */
export const REST_DAY_FACTOR = 1.2;

/**
 * Co Personal API naprawdę oddaje o ciele: wiek (z `fitnessage`), wagę z BMI i składem ciała
 * (z `weight/range`). Płci, wzrostu i daty urodzenia nie ma — wzrost odtwarzamy z wagi i BMI,
 * płeć bierzemy z ustawień.
 */
export interface BodyMetrics {
  age?: number;
  /** Odtworzony z wagi i BMI Garmina (`heightFromBmi`), nie zmierzony. */
  heightCm?: number;
  weightKg?: number;
  weightDate?: string;
  bmi?: number;
  bodyFatPct?: number;
  muscleKg?: number;
  /** Wiek sprawnościowy z Garmina (`fitnessAge`), nie szacunek. */
  fitnessAge?: number;
}

export interface DayWorkout {
  name: string;
  kcal?: number;
}

export interface DailyEnergy {
  date: string;
  bmrKcal?: number;
  activeKcal?: number;
  totalKcal?: number;
  consumedKcal?: number;
  steps?: number;
  stepGoal?: number;
  distanceM?: number;
  restingHr?: number;
  minHr?: number;
  maxHr?: number;
  stressAvg?: number;
  stressMax?: number;
  bodyBatteryHigh?: number;
  bodyBatteryLow?: number;
  bodyBatteryCharged?: number;
  bodyBatteryDrained?: number;
  moderateMin?: number;
  vigorousMin?: number;
  intensityGoal?: number;
  floors?: number;
  spo2?: number;
  spo2Low?: number;
  respiration?: number;
  workouts: DayWorkout[];
}

export interface EnergySnapshot {
  fetchedAt: string;
  body: BodyMetrics;
  day: DailyEnergy;
  /** Zasoby, których Garmin nie oddał przy ostatnim pobraniu (komunikaty po polsku). */
  issues?: string[];
}

export interface EnergyBudget {
  bmr: number;
  bmrSource: "garmin" | "mifflin";
  activeKcal: number;
  workoutKcal: number;
  eatWithoutWorkout: number;
  eatToday: number;
  hasWorkout: boolean;
}

export type BmiBand =
  | "niedowaga"
  | "prawidłowa"
  | "nadwaga"
  | "otyłość I stopnia"
  | "otyłość II stopnia"
  | "otyłość III stopnia";

export interface BmiResult {
  /** Jedno miejsce po przecinku, zgodne z wyświetlaną liczbą. */
  value: number;
  band: BmiBand;
}

/**
 * BMI = kg / m². Próg WHO liczymy od liczby po zaokrągleniu,
 * żeby „25,0” nie dostało etykiety przedziału poniżej 25.
 * Bez obu pomiarów zwraca null — nie zgadujemy.
 */
export function bodyMassIndex(weightKg?: number, heightCm?: number): BmiResult | null {
  if (weightKg === undefined || heightCm === undefined) return null;
  if (!(weightKg > 0) || !(heightCm > 0)) return null;
  const raw = weightKg / (heightCm / 100) ** 2;
  if (!isFinite(raw) || raw < 10 || raw > 80) return null;
  const value = Number(raw.toFixed(1));
  return { value, band: bmiBand(value) };
}

function bmiBand(bmi: number): BmiBand {
  if (bmi < 18.5) return "niedowaga";
  if (bmi < 25) return "prawidłowa";
  if (bmi < 30) return "nadwaga";
  if (bmi < 35) return "otyłość I stopnia";
  if (bmi < 40) return "otyłość II stopnia";
  return "otyłość III stopnia";
}

/** Mifflin–St Jeor, kcal/dobę. */
export function mifflinStJeor(sex: Sex, weightKg: number, heightCm: number, age: number): number {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  return Math.round(sex === "male" ? base + 5 : base - 161);
}

function kcal(value: number | undefined, lo: number, hi: number): number | undefined {
  if (value === undefined || !isFinite(value) || value < lo || value > hi) return undefined;
  return Math.round(value);
}

/**
 * Budżet jedzenia na utrzymanie wagi.
 * Bez treningu: BMR × 1,2, a gdy zegarek podało ruch poza treningiem — BMR + ten ruch.
 * Z treningiem: budżet bez treningu + kcal treningu (albo aktywne kcal, jeśli już je zawierają).
 */
export function buildEnergyBudget(input: {
  sex: Sex;
  age?: number;
  heightCm?: number;
  weightKg?: number;
  bmrKcal?: number;
  activeKcal?: number;
  workoutKcal?: number;
  workoutCount?: number;
}): EnergyBudget | null {
  const garminBmr = kcal(input.bmrKcal, 800, 4500);
  const canEstimate =
    input.age !== undefined &&
    input.heightCm !== undefined &&
    input.weightKg !== undefined &&
    input.age >= 10;
  const estimated = canEstimate
    ? mifflinStJeor(input.sex, input.weightKg!, input.heightCm!, input.age!)
    : undefined;
  const bmr = garminBmr ?? (estimated !== undefined ? kcal(estimated, 800, 4500) : undefined);
  if (!bmr) return null;

  const active = Math.max(0, Math.round(input.activeKcal ?? 0));
  const workout = Math.max(0, Math.round(input.workoutKcal ?? 0));
  const hasWorkout = (input.workoutCount ?? 0) > 0 || workout > 0;
  const restDay = Math.round(bmr * REST_DAY_FACTOR);
  const moveOutside = Math.max(0, active - workout);

  let eatWithoutWorkout: number;
  let eatToday: number;
  if (workout > 0) {
    eatWithoutWorkout = active > 0 ? bmr + moveOutside : restDay;
    eatToday = active > 0 ? bmr + Math.max(active, workout) : restDay + workout;
  } else if (active > 0 && !hasWorkout) {
    eatWithoutWorkout = bmr + active;
    eatToday = eatWithoutWorkout;
  } else if (hasWorkout) {
    eatWithoutWorkout = restDay;
    eatToday = Math.max(restDay, bmr + active);
  } else {
    eatWithoutWorkout = restDay;
    eatToday = restDay;
  }

  return {
    bmr,
    bmrSource: garminBmr !== undefined ? "garmin" : "mifflin",
    activeKcal: active,
    workoutKcal: workout,
    eatWithoutWorkout,
    eatToday,
    hasWorkout,
  };
}

/**
 * Wiek i waga z Garmina trafiają do profilu. Wzrost zostaje ręczny: odtworzony z BMI
 * jest tylko szacunkiem, więc nie nadpisuje tego, co wpisał użytkownik.
 */
export function applyBodyToProfile(profile: Profile, body: BodyMetrics): Profile {
  return {
    ...profile,
    ...(body.age !== undefined ? { age: body.age } : {}),
    ...(body.weightKg !== undefined ? { weightKg: body.weightKg } : {}),
  };
}

function num(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return isFinite(n) ? n : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function section(row: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = row[key];
  return isRecord(value) ? value : {};
}

function asKg(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n <= 0) return undefined;
  // Garmin podaje wagę w gramach.
  const kg = n > 500 ? n / 1000 : n;
  if (kg < 30 || kg > 250) return undefined;
  return Math.round(kg * 10) / 10;
}

function asMuscleKg(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n <= 0) return undefined;
  const kg = n > 500 ? n / 1000 : n;
  if (kg < 10 || kg > 120) return undefined;
  return Math.round(kg * 10) / 10;
}

function asDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match?.[1];
}

export interface FitnessAgeInfo {
  /** Wiek sprawnościowy z Garmina. */
  fitnessAge?: number;
  /** Wiek w latach (`chronologicalAge`) — jedyne miejsce w Personal API, które go podaje. */
  age?: number;
}

/**
 * Odpowiedź `GET /fitnessage-service/fitnessage/v2/{date}`.
 * Garmin opisuje ją jako listę, a w praktyce zwraca jeden obiekt.
 * Bierzemy najnowszy rekord, który ma `fitnessAge`. Brak pola albo
 * `invalidReason` bez liczby zostaje puste — nie liczymy wieku sami.
 */
export function parseFitnessAgeInfo(data: unknown): FitnessAgeInfo {
  const records = Array.isArray(data) ? data.filter(isRecord) : isRecord(data) ? [data] : [];
  const sorted = records
    .map((row) => ({
      row,
      updated: typeof row.lastUpdated === "string" ? row.lastUpdated : "",
    }))
    .sort((a, b) => a.updated.localeCompare(b.updated));
  const withFitness = sorted.filter((entry) => fitnessAgeYears(entry.row.fitnessAge) !== undefined);
  const best = withFitness.at(-1) ?? sorted.at(-1);
  if (!best) return {};
  return {
    fitnessAge: fitnessAgeYears(best.row.fitnessAge),
    age: chronologicalYears(best.row.chronologicalAge),
  };
}

export function parseFitnessAge(data: unknown): number | undefined {
  return parseFitnessAgeInfo(data).fitnessAge;
}

function fitnessAgeYears(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n < 10 || n > 100) return undefined;
  return Math.round(n * 10) / 10;
}

function chronologicalYears(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n < 10 || n > 100) return undefined;
  return Math.floor(n);
}

export interface WeightReading {
  weightKg?: number;
  weightDate?: string;
  bodyFatPct?: number;
  muscleKg?: number;
  /** BMI policzone przez Garmin — z niego da się odtworzyć wzrost. */
  bmi?: number;
}

function weightFromEntry(entry: Record<string, unknown>): WeightReading {
  const fat = num(entry.bodyFat);
  const bmi = num(entry.bmi);
  return {
    weightKg: asKg(entry.weight),
    weightDate: asDate(entry.calendarDate) ?? asDate(entry.date),
    bodyFatPct: fat !== undefined && fat > 3 && fat < 60 ? Math.round(fat * 10) / 10 : undefined,
    muscleKg: asMuscleKg(entry.muscleMass),
    bmi: bmi !== undefined && bmi >= 10 && bmi <= 80 ? bmi : undefined,
  };
}

/**
 * Odpowiedź `GET /weight-service/weight/range/{start}/{end}?includeAll=true`:
 * `dailyWeightSummaries[]` z `latestWeight` (waga w gramach) i `allWeightMetrics[]`.
 * Bierzemy ostatni dzień, w którym jest jakikolwiek pomiar wagi.
 */
export function parseWeightRange(data: unknown): WeightReading {
  const root = isRecord(data) ? data : {};
  const days = Array.isArray(root.dailyWeightSummaries)
    ? root.dailyWeightSummaries.filter(isRecord)
    : [];
  const ordered = [...days].sort((a, b) =>
    String(a.summaryDate ?? "").localeCompare(String(b.summaryDate ?? "")),
  );
  for (let i = ordered.length - 1; i >= 0; i--) {
    const day = ordered[i];
    const all = Array.isArray(day.allWeightMetrics) ? day.allWeightMetrics.filter(isRecord) : [];
    const candidates = [day.latestWeight, all.at(-1)].filter(isRecord);
    for (const candidate of candidates) {
      const reading = weightFromEntry(candidate);
      if (reading.weightKg !== undefined) {
        return { ...reading, weightDate: reading.weightDate ?? asDate(day.summaryDate) };
      }
    }
  }
  return {};
}

/**
 * Personal API nie podaje wzrostu. Garmin liczy BMI ze swojego wzrostu, więc
 * z wagi i BMI da się go odtworzyć (błąd rzędu 1 cm przy BMI z jednym miejscem po przecinku).
 */
export function heightFromBmi(weightKg?: number, bmi?: number): number | undefined {
  if (weightKg === undefined || bmi === undefined) return undefined;
  if (!(weightKg > 0) || !(bmi > 0)) return undefined;
  const cm = Math.round(Math.sqrt(weightKg / bmi) * 100);
  return cm >= 120 && cm <= 230 ? cm : undefined;
}

/** `{ data: [...] }` (Personal API v2), goła lista albo pojedynczy obiekt. */
function recordsOf(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isRecord);
  if (!isRecord(data)) return [];
  for (const key of ["data", "dailySummaries", "summaries", "items"]) {
    if (Array.isArray(data[key])) return (data[key] as unknown[]).filter(isRecord);
  }
  return [data];
}

/**
 * Podsumowanie dnia z `GET /usersummary-service/v2/dailysummaries`.
 * Wartości są zagnieżdżone w sekcjach: `calories`, `heartRate`, `stress`, `bodyBattery`,
 * `movement`, `intensityMinutes`, `pulseOx`, `respiration`.
 */
export function parseDailySummary(data: unknown, date: string): DailyEnergy {
  const rows = recordsOf(data);
  const row =
    rows.find((item) => asDate(item.calendarDate) === date) ?? rows[rows.length - 1] ?? {};
  const calories = section(row, "calories");
  const heart = section(row, "heartRate");
  const stress = section(row, "stress");
  const battery = section(row, "bodyBattery");
  const movement = section(row, "movement");
  const steps = section(movement, "steps");
  const floors = section(movement, "floorsAscended");
  const intensity = section(row, "intensityMinutes");
  const pulseOx = section(row, "pulseOx");
  const breathing = section(row, "respiration");
  const moderate = num(intensity.moderate);
  const vigorous = num(intensity.vigorous);
  return {
    date: asDate(row.calendarDate) ?? date,
    bmrKcal: kcal(num(calories.burnedResting), 800, 4500),
    activeKcal: kcal(num(calories.burnedActive), 0, 8000),
    totalKcal: kcal(num(calories.burnedTotal), 0, 12000),
    consumedKcal: kcal(num(calories.consumedValue), 0, 12000),
    steps: positiveInt(steps.value, 200000),
    stepGoal: positiveInt(steps.goal, 100000),
    distanceM: positiveInt(steps.distanceInMeters, 200000),
    restingHr: kcal(num(heart.restingValue), 30, 120),
    minHr: kcal(num(heart.minValue), 30, 220),
    maxHr: kcal(num(heart.maxValue), 40, 230),
    stressAvg: kcal(num(stress.avgLevel), 1, 100),
    stressMax: kcal(num(stress.maxLevel), 1, 100),
    bodyBatteryHigh: kcal(num(battery.maxValue), 1, 100),
    bodyBatteryLow: kcal(num(battery.minValue), 1, 100),
    bodyBatteryCharged: kcal(num(battery.chargedValue), 0, 100),
    bodyBatteryDrained: kcal(num(battery.drainedValue), 0, 100),
    moderateMin: moderate !== undefined && moderate >= 0 ? Math.round(moderate) : undefined,
    vigorousMin: vigorous !== undefined && vigorous >= 0 ? Math.round(vigorous) : undefined,
    intensityGoal: positiveInt(intensity.goal, 500),
    floors: positiveInt(floors.value, 500),
    spo2: kcal(num(pulseOx.avgValue), 70, 100),
    spo2Low: kcal(num(pulseOx.minValue), 70, 100),
    respiration: kcal(num(breathing.avgValue), 5, 40),
    workouts: [],
  };
}

function positiveInt(value: unknown, max: number): number | undefined {
  const n = num(value);
  if (n === undefined || n < 0 || n > max) return undefined;
  return Math.round(n);
}
