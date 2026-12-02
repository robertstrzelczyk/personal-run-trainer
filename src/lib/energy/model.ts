import type { Profile, Sex } from "../types";

/** Dzień bez treningu: BMR × ten współczynnik (lekka aktywność życia, bez jednostki). */
export const REST_DAY_FACTOR = 1.2;

export interface BodyMetrics {
  birthDate?: string;
  age?: number;
  sex?: Sex;
  heightCm?: number;
  weightKg?: number;
  weightDate?: string;
  bodyFatPct?: number;
  muscleKg?: number;
  vo2MaxRunning?: number;
  vo2MaxCycling?: number;
  lactateThresholdHr?: number;
  /** m/s */
  lactateThresholdSpeedMps?: number;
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
  sleepS?: number;
  workouts: DayWorkout[];
}

export interface EnergySnapshot {
  fetchedAt: string;
  body: BodyMetrics;
  day: DailyEnergy;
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

export function ageFromBirthDate(iso: string, now = new Date()): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  let age = now.getFullYear() - year;
  const nowMonth = now.getMonth() + 1;
  if (nowMonth < month || (nowMonth === month && now.getDate() < day)) age -= 1;
  if (age < 10 || age > 100) return undefined;
  return age;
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

export function applyBodyToProfile(profile: Profile, body: BodyMetrics): Profile {
  return {
    ...profile,
    ...(body.age !== undefined ? { age: body.age } : {}),
    ...(body.sex !== undefined ? { sex: body.sex } : {}),
    ...(body.birthDate !== undefined ? { birthDate: body.birthDate } : {}),
    ...(body.heightCm !== undefined ? { heightCm: body.heightCm } : {}),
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

function asKg(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n <= 0) return undefined;
  const kg = n > 500 ? n / 1000 : n;
  if (kg < 30 || kg > 250) return undefined;
  return Math.round(kg * 10) / 10;
}

function asCm(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n <= 0) return undefined;
  const cm = n < 3 ? n * 100 : n;
  if (cm < 120 || cm > 230) return undefined;
  return Math.round(cm);
}

function asSex(value: unknown): Sex | undefined {
  const s = String(value ?? "").toLowerCase();
  if (s.startsWith("f")) return "female";
  if (s.startsWith("m")) return "male";
  return undefined;
}

function asDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match?.[1];
}

function vo2(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n < 15 || n > 90) return undefined;
  return Math.round(n * 10) / 10;
}

export function parseUserSettings(data: unknown, now = new Date()): BodyMetrics {
  const root = isRecord(data) ? data : {};
  const user = isRecord(root.userData) ? root.userData : root;
  const birthDate = asDate(user.birthDate);
  const age = birthDate ? ageFromBirthDate(birthDate, now) : undefined;
  const speed = num(user.lactateThresholdSpeed);
  return {
    birthDate,
    age,
    sex: asSex(user.gender ?? user.sex),
    heightCm: asCm(user.height),
    weightKg: asKg(user.weight),
    vo2MaxRunning: vo2(user.vo2MaxRunning),
    vo2MaxCycling: vo2(user.vo2MaxCycling),
    lactateThresholdHr: kcal(num(user.lactateThresholdHeartRate), 80, 220),
    lactateThresholdSpeedMps:
      speed !== undefined && speed > 1 && speed < 8 ? Math.round(speed * 100) / 100 : undefined,
  };
}

/**
 * Odpowiedź `GET /fitnessage-service/fitnessage/v2/{date}`.
 * Garmin opisuje ją jako listę, a w praktyce zwraca jeden obiekt.
 * Bierzemy najnowszy rekord, który ma `fitnessAge`. Brak pola albo
 * `invalidReason` bez liczby zostaje puste — nie liczymy wieku sami.
 */
export function parseFitnessAge(data: unknown): number | undefined {
  const records = Array.isArray(data) ? data.filter(isRecord) : isRecord(data) ? [data] : [];
  const ranked = records
    .map((row) => ({
      age: fitnessAgeYears(row.fitnessAge),
      updated: typeof row.lastUpdated === "string" ? row.lastUpdated : "",
    }))
    .filter((row): row is { age: number; updated: string } => row.age !== undefined)
    .sort((a, b) => a.updated.localeCompare(b.updated));
  return ranked.at(-1)?.age;
}

function fitnessAgeYears(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n < 10 || n > 100) return undefined;
  return Math.round(n * 10) / 10;
}

export function parseLatestWeight(data: unknown): Pick<
  BodyMetrics,
  "weightKg" | "weightDate" | "bodyFatPct" | "muscleKg"
> {
  const root = isRecord(data) ? data : {};
  const dateWeight = Array.isArray(root.dateWeightList) ? root.dateWeightList[0] : undefined;
  const row = isRecord(dateWeight) ? dateWeight : root;
  const fat = num(row.bodyFat ?? row.bodyFatPercentage);
  return {
    weightKg: asKg(row.weight ?? row.weightInGrams),
    weightDate: asDate(row.calendarDate ?? row.date ?? row.sampleDate),
    bodyFatPct: fat !== undefined && fat > 3 && fat < 60 ? Math.round(fat * 10) / 10 : undefined,
    muscleKg: asKg(row.muscleMass ?? row.muscleMassInGrams),
  };
}

function recordsOf(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isRecord);
  if (!isRecord(data)) return [];
  for (const key of ["dailySummaries", "summaries", "items"]) {
    if (Array.isArray(data[key])) return (data[key] as unknown[]).filter(isRecord);
  }
  return [data];
}

export function parseDailySummary(data: unknown, date: string): DailyEnergy {
  const rows = recordsOf(data);
  const row =
    rows.find((item) => asDate(item.calendarDate ?? item.date) === date) ??
    rows[rows.length - 1] ??
    {};
  const moderate = num(row.moderateIntensityMinutes);
  const vigorous = num(row.vigorousIntensityMinutes);
  return {
    date: asDate(row.calendarDate ?? row.date) ?? date,
    bmrKcal: kcal(num(row.bmrKilocalories), 800, 4500),
    activeKcal: kcal(num(row.activeKilocalories), 0, 8000),
    totalKcal: kcal(num(row.totalKilocalories), 0, 12000),
    consumedKcal: kcal(num(row.consumedKilocalories), 0, 12000),
    steps: positiveInt(row.totalSteps, 200000),
    stepGoal: positiveInt(row.dailyStepGoal, 100000),
    distanceM: positiveInt(row.totalDistanceMeters, 200000),
    restingHr: kcal(num(row.restingHeartRate), 30, 120),
    minHr: kcal(num(row.minHeartRate), 30, 220),
    maxHr: kcal(num(row.maxHeartRate), 40, 230),
    stressAvg: kcal(num(row.averageStressLevel), 1, 100),
    stressMax: kcal(num(row.maxStressLevel), 1, 100),
    bodyBatteryHigh: kcal(num(row.bodyBatteryHighestValue), 1, 100),
    bodyBatteryLow: kcal(num(row.bodyBatteryLowestValue), 1, 100),
    bodyBatteryCharged: kcal(num(row.bodyBatteryChargedValue), 0, 100),
    bodyBatteryDrained: kcal(num(row.bodyBatteryDrainedValue), 0, 100),
    moderateMin: moderate !== undefined && moderate >= 0 ? Math.round(moderate) : undefined,
    vigorousMin: vigorous !== undefined && vigorous >= 0 ? Math.round(vigorous) : undefined,
    intensityGoal: positiveInt(row.intensityMinutesGoal, 500),
    floors: positiveInt(row.floorsAscended, 500),
    spo2: kcal(num(row.averageSpo2), 70, 100),
    spo2Low: kcal(num(row.lowestSpo2), 70, 100),
    respiration: kcal(num(row.avgWakingRespirationValue), 5, 40),
    sleepS: positiveInt(row.sleepingSeconds, 24 * 3600),
    workouts: [],
  };
}

function positiveInt(value: unknown, max: number): number | undefined {
  const n = num(value);
  if (n === undefined || n < 0 || n > max) return undefined;
  return Math.round(n);
}
