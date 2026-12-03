import { describe, expect, it } from "vitest";
import type { EnergySnapshot } from "../energy/model";
import { fetchGarminEnergy, type EnergyApi } from "./fetch-energy";
import { GarminHttpError } from "./personal-api";

const NOW = new Date("2026-06-01T12:00:00");

const weightBody = {
  dailyWeightSummaries: [
    { summaryDate: "2026-05-30", latestWeight: { calendarDate: "2026-05-30", weight: 75000, bmi: 23.1, bodyFat: 15 } },
  ],
};
const summaryBody = {
  data: [
    {
      calendarDate: "2026-06-01",
      calories: { burnedResting: 1700, burnedActive: 500 },
      movement: { steps: { value: 9000, goal: 10000 } },
    },
  ],
};
const fitnessBody = { chronologicalAge: 40, fitnessAge: 36.8, lastUpdated: "2026-05-25T00:00:00.0" };

function api(overrides: Partial<EnergyApi> = {}): EnergyApi {
  return {
    weightRange: async () => weightBody,
    dailySummaries: async () => summaryBody,
    fitnessAge: async () => fitnessBody,
    activities: async () => [],
    ...overrides,
  };
}

describe("fetchGarminEnergy", () => {
  it("fills age, weight, height and the day from the documented endpoints", async () => {
    const snapshot = await fetchGarminEnergy("t", NOW, null, api());
    expect(snapshot.body.age).toBe(40);
    expect(snapshot.body.fitnessAge).toBe(36.8);
    expect(snapshot.body.weightKg).toBe(75);
    expect(snapshot.body.heightCm).toBe(180);
    expect(snapshot.day.bmrKcal).toBe(1700);
    expect(snapshot.day.steps).toBe(9000);
    expect(snapshot.issues).toBeUndefined();
  });

  it("asks weight/range for a 90-day window ending today", async () => {
    const calls: string[] = [];
    await fetchGarminEnergy(
      "t",
      NOW,
      null,
      api({
        weightRange: async (_token, start, end) => {
          calls.push(`${start}..${end}`);
          return weightBody;
        },
      }),
    );
    expect(calls).toEqual(["2026-03-03..2026-06-01"]);
  });

  it("reports a failed resource and keeps the previous value instead of blanking it", async () => {
    const previous: EnergySnapshot = {
      fetchedAt: "2026-06-01T08:00:00.000Z",
      body: { age: 40, weightKg: 74, heightCm: 180, bodyFatPct: 14 },
      day: { date: "2026-06-01", bmrKcal: 1650, workouts: [{ name: "Bieg", kcal: 400 }] },
    };
    const snapshot = await fetchGarminEnergy(
      "t",
      NOW,
      previous,
      api({
        weightRange: async () => {
          throw new GarminHttpError(500, "Garmin 500");
        },
        activities: async () => {
          throw new Error("sieć");
        },
      }),
    );
    expect(snapshot.body.weightKg).toBe(74);
    expect(snapshot.body.bodyFatPct).toBe(14);
    expect(snapshot.day.workouts).toEqual([{ name: "Bieg", kcal: 400 }]);
    expect(snapshot.day.bmrKcal).toBe(1700);
    expect(snapshot.issues?.some((text) => text.startsWith("Waga:"))).toBe(true);
    expect(snapshot.issues?.some((text) => text.startsWith("Treningi dnia:"))).toBe(true);
  });

  it("does not reuse yesterday's day when today's summary fails", async () => {
    const previous: EnergySnapshot = {
      fetchedAt: "2026-05-31T20:00:00.000Z",
      body: {},
      day: { date: "2026-05-31", bmrKcal: 1600, workouts: [] },
    };
    const snapshot = await fetchGarminEnergy(
      "t",
      NOW,
      previous,
      api({
        dailySummaries: async () => {
          throw new Error("nie ma");
        },
      }),
    );
    expect(snapshot.day.date).toBe("2026-06-01");
    expect(snapshot.day.bmrKcal).toBeUndefined();
  });

  it("throws when every main source fails so nothing good gets overwritten", async () => {
    const boom = async () => {
      throw new GarminHttpError(401, "Token wygasł");
    };
    await expect(
      fetchGarminEnergy("t", NOW, null, api({ weightRange: boom, dailySummaries: boom, fitnessAge: boom })),
    ).rejects.toThrow("Token wygasł");
  });

  it("treats an empty weight range (204) as no news, not as a failure", async () => {
    const snapshot = await fetchGarminEnergy("t", NOW, null, api({ weightRange: async () => null }));
    expect(snapshot.body.weightKg).toBeUndefined();
    expect(snapshot.body.age).toBe(40);
    expect(snapshot.issues).toBeUndefined();
  });
});
