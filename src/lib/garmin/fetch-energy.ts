import { toIsoLocal } from "../analytics/load";
import {
  parseDailySummary,
  parseFitnessAge,
  parseLatestWeight,
  parseUserSettings,
  type BodyMetrics,
  type EnergySnapshot,
} from "../energy/model";
import {
  fetchDailySummaries,
  fetchFitnessAge,
  fetchLatestWeight,
  fetchUserSettings,
  listRunningActivities,
} from "./personal-api";

export async function fetchGarminEnergy(token: string, now = new Date()): Promise<EnergySnapshot> {
  const date = toIsoLocal(now);
  const [settings, weight, summary, workouts, fitnessAge] = await Promise.all([
    fetchUserSettings(token).catch(() => null),
    fetchLatestWeight(token, date).catch(() => null),
    fetchDailySummaries(token, date, date).catch(() => null),
    listRunningActivities(token, date, date)
      .then((listed) => listed.items)
      .catch(() => []),
    fetchFitnessAge(token, date).catch(() => null),
  ]);

  const fromProfile = parseUserSettings(settings, now);
  const fromScale = parseLatestWeight(weight);
  const years = parseFitnessAge(fitnessAge);
  const body: BodyMetrics = {
    ...fromProfile,
    ...(fromScale.weightKg !== undefined ? { weightKg: fromScale.weightKg } : {}),
    weightDate: fromScale.weightDate,
    bodyFatPct: fromScale.bodyFatPct,
    muscleKg: fromScale.muscleKg,
    ...(years !== undefined ? { fitnessAge: years } : {}),
  };
  const day = parseDailySummary(summary, date);
  const today = workouts.filter((item) => toIsoLocal(item.startTime) === date);
  day.workouts = today.map((item) => ({
    name: item.name ?? "Trening",
    kcal: item.calories,
  }));
  return { fetchedAt: now.toISOString(), body, day };
}
