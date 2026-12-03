import { toIsoLocal } from "../analytics/load";
import {
  heightFromBmi,
  parseDailySummary,
  parseFitnessAgeInfo,
  parseWeightRange,
  type BodyMetrics,
  type DailyEnergy,
  type EnergySnapshot,
} from "../energy/model";
import {
  GarminHttpError,
  fetchDailySummaries,
  fetchFitnessAge,
  fetchWeightRange,
  listRunningActivities,
  type GarminActivityItem,
} from "./personal-api";

/** Ile dni wstecz szukamy ostatniego ważenia. */
export const WEIGHT_LOOKBACK_DAYS = 90;

export interface EnergyApi {
  weightRange(token: string, start: string, end: string): Promise<unknown>;
  dailySummaries(token: string, start: string, end: string): Promise<unknown>;
  fitnessAge(token: string, date: string): Promise<unknown>;
  activities(token: string, start: string, end: string): Promise<GarminActivityItem[]>;
}

const liveApi: EnergyApi = {
  weightRange: fetchWeightRange,
  dailySummaries: fetchDailySummaries,
  fitnessAge: fetchFitnessAge,
  activities: async (token, start, end) => (await listRunningActivities(token, start, end)).items,
};

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function attempt<T>(work: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

function issue(label: string, error: unknown): string {
  const message = error instanceof Error && error.message ? error.message : "nieznany błąd";
  return `${label}: ${message}`;
}

/**
 * Pobiera ciało i dzień z Garmina. Nic nie jest połykane po cichu:
 * - zasób, który się nie pobrał, ląduje w `issues` i zostaje przy poprzedniej wartości,
 * - gdy nie pobrało się nic z trzech głównych źródeł (waga, dzień, wiek), rzuca błąd,
 *   żeby ekran pokazał go zamiast zapisać pusty stan nad dobrymi danymi.
 */
export async function fetchGarminEnergy(
  token: string,
  now = new Date(),
  previous: EnergySnapshot | null = null,
  api: EnergyApi = liveApi,
): Promise<EnergySnapshot> {
  const date = toIsoLocal(now);
  const weightFrom = toIsoLocal(new Date(now.getTime() - WEIGHT_LOOKBACK_DAYS * 86_400_000));

  const [weight, summary, fitness, workouts] = await Promise.all([
    attempt(() => api.weightRange(token, weightFrom, date)),
    attempt(() => api.dailySummaries(token, date, date)),
    attempt(() => api.fitnessAge(token, date)),
    attempt(() => api.activities(token, date, date)),
  ]);

  if (!weight.ok && !summary.ok && !fitness.ok) {
    const first = weight.error;
    if (first instanceof GarminHttpError) throw first;
    throw new Error(issue("Garmin", first));
  }

  const issues: string[] = [];
  if (!weight.ok) issues.push(issue("Waga", weight.error));
  if (!summary.ok) issues.push(issue("Dzień z zegarka", summary.error));
  if (!fitness.ok) issues.push(issue("Wiek", fitness.error));
  if (!workouts.ok) issues.push(issue("Treningi dnia", workouts.error));

  const before = previous?.body ?? {};
  const scale = weight.ok ? parseWeightRange(weight.value) : {};
  const years = fitness.ok ? parseFitnessAgeInfo(fitness.value) : {};
  const gotWeight = scale.weightKg !== undefined;
  const body: BodyMetrics = {
    age: years.age ?? before.age,
    fitnessAge: years.fitnessAge ?? before.fitnessAge,
    weightKg: gotWeight ? scale.weightKg : before.weightKg,
    weightDate: gotWeight ? scale.weightDate : before.weightDate,
    bmi: gotWeight ? scale.bmi : before.bmi,
    bodyFatPct: gotWeight ? scale.bodyFatPct : before.bodyFatPct,
    muscleKg: gotWeight ? scale.muscleKg : before.muscleKg,
    heightCm: heightFromBmi(scale.weightKg, scale.bmi) ?? before.heightCm,
  };

  const sameDay = previous?.day.date === date ? previous.day : undefined;
  let day: DailyEnergy = summary.ok
    ? parseDailySummary(summary.value, date)
    : (sameDay ?? parseDailySummary(null, date));
  if (workouts.ok) {
    day = {
      ...day,
      workouts: workouts.value
        .filter((item) => toIsoLocal(item.startTime) === date)
        .map((item) => ({ name: item.name ?? "Trening", kcal: item.calories })),
    };
  } else if (sameDay) {
    day = { ...day, workouts: sameDay.workouts };
  }

  return { fetchedAt: now.toISOString(), body, day, issues: issues.length ? issues : undefined };
}
