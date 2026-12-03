import { describe, expect, it } from "vitest";
import type { Profile } from "../types";
import {
  applyBodyToProfile,
  bodyMassIndex,
  buildEnergyBudget,
  heightFromBmi,
  mifflinStJeor,
  parseDailySummary,
  parseFitnessAge,
  parseFitnessAgeInfo,
  parseWeightRange,
} from "./model";

const profile: Profile = {
  age: 35,
  sex: "male",
  maxHr: 185,
  restHr: 55,
  goal: "10k",
  daysPerWeek: 4,
};

describe("energy budget", () => {
  it("uses Mifflin–St Jeor", () => {
    expect(mifflinStJeor("male", 80, 180, 30)).toBe(1780);
    expect(mifflinStJeor("female", 60, 165, 30)).toBe(1320);
  });

  it("shows a rest-day budget and adds the workout on top", () => {
    const rest = buildEnergyBudget({
      sex: "male",
      age: 30,
      heightCm: 180,
      weightKg: 80,
    });
    expect(rest?.bmrSource).toBe("mifflin");
    expect(rest?.eatWithoutWorkout).toBe(Math.round(1780 * 1.2));
    expect(rest?.eatToday).toBe(rest?.eatWithoutWorkout);
    expect(rest?.hasWorkout).toBe(false);

    const trained = buildEnergyBudget({
      sex: "male",
      age: 30,
      heightCm: 180,
      weightKg: 80,
      bmrKcal: 1700,
      activeKcal: 600,
      workoutKcal: 400,
      workoutCount: 1,
    });
    expect(trained?.bmrSource).toBe("garmin");
    expect(trained?.eatWithoutWorkout).toBe(1900);
    expect(trained?.eatToday).toBe(2300);
    expect(trained?.hasWorkout).toBe(true);
  });

  it("keeps steps in the rest-day budget when there is no workout", () => {
    const day = buildEnergyBudget({
      sex: "female",
      age: 30,
      heightCm: 165,
      weightKg: 60,
      bmrKcal: 1400,
      activeKcal: 250,
    });
    expect(day?.hasWorkout).toBe(false);
    expect(day?.eatWithoutWorkout).toBe(1650);
    expect(day?.eatToday).toBe(1650);
  });

  it("returns null without body size and without a Garmin BMR", () => {
    expect(buildEnergyBudget({ sex: "male" })).toBeNull();
  });
});

describe("body mass index", () => {
  it("rounds to one decimal and uses the WHO band of that number", () => {
    expect(bodyMassIndex(80, 180)).toEqual({ value: 24.7, band: "prawidłowa" });
    expect(bodyMassIndex(18.4, 100)?.band).toBe("niedowaga");
    expect(bodyMassIndex(18.5, 100)?.band).toBe("prawidłowa");
    expect(bodyMassIndex(24.9, 100)?.band).toBe("prawidłowa");
    expect(bodyMassIndex(25, 100)?.band).toBe("nadwaga");
    expect(bodyMassIndex(29.9, 100)?.band).toBe("nadwaga");
    expect(bodyMassIndex(30, 100)?.band).toBe("otyłość I stopnia");
    expect(bodyMassIndex(34.9, 100)?.band).toBe("otyłość I stopnia");
    expect(bodyMassIndex(35, 100)?.band).toBe("otyłość II stopnia");
    expect(bodyMassIndex(39.9, 100)?.band).toBe("otyłość II stopnia");
    expect(bodyMassIndex(40, 100)).toEqual({ value: 40, band: "otyłość III stopnia" });
  });

  it("bands the shown number, so 24.96 displays as 25.0 and is nadwaga", () => {
    expect(bodyMassIndex(24.96, 100)).toEqual({ value: 25, band: "nadwaga" });
  });

  it("stays empty until both height and weight exist", () => {
    expect(bodyMassIndex(undefined, 180)).toBeNull();
    expect(bodyMassIndex(80, undefined)).toBeNull();
    expect(bodyMassIndex(0, 180)).toBeNull();
  });
});


describe("garmin parsers", () => {
  it("reads the latest weigh-in from weight/range (grams, BMI, body composition)", () => {
    const reading = parseWeightRange({
      dailyWeightSummaries: [
        { summaryDate: "2026-05-20", latestWeight: { calendarDate: "2026-05-20", weight: 81000, bmi: 25 } },
        {
          summaryDate: "2026-06-01",
          latestWeight: {
            calendarDate: "2026-06-01",
            weight: 75250,
            bmi: 23.2,
            bodyFat: 14.2,
            muscleMass: 35000,
          },
        },
      ],
    });
    expect(reading.weightKg).toBe(75.3);
    expect(reading.weightDate).toBe("2026-06-01");
    expect(reading.bmi).toBe(23.2);
    expect(reading.bodyFatPct).toBe(14.2);
    expect(reading.muscleKg).toBe(35);
  });

  it("gives an empty reading for no weigh-ins, 204 bodies and junk", () => {
    expect(parseWeightRange(null)).toEqual({});
    expect(parseWeightRange({ dailyWeightSummaries: [] })).toEqual({});
    expect(parseWeightRange({ dailyWeightSummaries: [{ summaryDate: "2026-06-01", latestWeight: { weight: 5 } }] })).toEqual({});
  });

  it("rebuilds height from weight and BMI", () => {
    expect(heightFromBmi(75.3, 23.2)).toBe(180);
    expect(heightFromBmi(undefined, 23.2)).toBeUndefined();
    expect(heightFromBmi(75, 0)).toBeUndefined();
    expect(heightFromBmi(200, 10)).toBeUndefined();
  });

  it("maps the nested v2 daily summary used for the food budget", () => {
    const day = parseDailySummary(
      {
        data: [
          {
            calendarDate: "2026-06-01",
            calories: { burnedResting: 1750, burnedActive: 640, burnedTotal: 2390, consumedValue: 1800 },
            heartRate: { restingValue: 48, minValue: 44, maxValue: 171 },
            stress: { avgLevel: 28, maxLevel: 80 },
            bodyBattery: { maxValue: 92, minValue: 24 },
            movement: {
              steps: { value: 11200, goal: 10000, distanceInMeters: 8800 },
              floorsAscended: { value: 12 },
            },
            intensityMinutes: { moderate: 30, vigorous: 18, goal: 150 },
            pulseOx: { avgValue: 96, minValue: 91 },
            respiration: { avgValue: 14 },
          },
        ],
      },
      "2026-06-01",
    );
    expect(day.bmrKcal).toBe(1750);
    expect(day.activeKcal).toBe(640);
    expect(day.totalKcal).toBe(2390);
    expect(day.steps).toBe(11200);
    expect(day.stepGoal).toBe(10000);
    expect(day.restingHr).toBe(48);
    expect(day.bodyBatteryHigh).toBe(92);
    expect(day.moderateMin).toBe(30);
    expect(day.floors).toBe(12);
    expect(day.spo2).toBe(96);
  });

  it("keeps an unknown day empty instead of inventing numbers", () => {
    const day = parseDailySummary(null, "2026-06-01");
    expect(day.date).toBe("2026-06-01");
    expect(day.bmrKcal).toBeUndefined();
    expect(day.workouts).toEqual([]);
  });

  it("reads Garmin fitness age and chronological age, ignoring a payload that has none", () => {
    const payload = {
      chronologicalAge: 40,
      fitnessAge: 36.80077974458017,
      achievableFitnessAge: 34.50438558682689,
      lastUpdated: "2025-05-25T00:00:00.0",
    };
    expect(parseFitnessAge(payload)).toBe(36.8);
    expect(parseFitnessAgeInfo(payload)).toEqual({ fitnessAge: 36.8, age: 40 });
    expect(parseFitnessAge({ invalidReason: "USER_UNDER_AGE" })).toBeUndefined();
    expect(
      parseFitnessAge([
        { fitnessAge: 41.2, lastUpdated: "2025-01-01T00:00:00.0" },
        { fitnessAge: 36.8, lastUpdated: "2025-05-25T00:00:00.0" },
      ]),
    ).toBe(36.8);
  });
});

describe("applyBodyToProfile", () => {
  it("fills age and weight from Garmin but keeps the manual height and the goal", () => {
    const next = applyBodyToProfile(
      { ...profile, heightCm: 185 },
      { age: 36, heightCm: 182, weightKg: 79.8 },
    );
    expect(next.age).toBe(36);
    expect(next.weightKg).toBe(79.8);
    expect(next.heightCm).toBe(185);
    expect(next.goal).toBe("10k");
  });
});
